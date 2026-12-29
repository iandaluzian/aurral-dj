// Des écoutes aux préférences : lecture de l'export Spotify, goûts, artistes de départ.
import { readdir } from "node:fs/promises";
import path from "node:path";
import { BACK_DAYS, DAY, ECHO_DAYS, FULL_PLAY_MS, REST_WEIGHT, SKIP_MS } from "./config.js";
import { readJson } from "./state.js";
import { JUNK_ARTIST, nonLatin, norm, songKey } from "./text.js";

// Un même artiste peut porter deux noms (ヨルシカ / Yorushika) : une seule clé
export const artistKey = (taste, name) => taste.aliases.get(norm(name)) ?? norm(name);

export function pickWeighted(items, weightOf, random) {
  const weights = items.map((item) => Math.max(0, weightOf(item)));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  if (!total) return null;
  let left = random() * total;
  for (let i = 0; i < items.length; i += 1) {
    left -= weights[i];
    if (left <= 0) return items[i];
  }
  return items.at(-1);
}

// Accepte l'export d'un an et l'export étendu de Spotify
export function readSpotifyRows(rows) {
  return rows.flatMap((row) => {
    if (!row) return [];
    const artist = row.artistName ?? row.master_metadata_album_artist_name;
    const title = row.trackName ?? row.master_metadata_track_name;
    const at = Date.parse(row.ts ?? `${String(row.endTime).replace(" ", "T")}Z`);
    if (row.incognito_mode) return []; // session privée
    if (!artist || !title || artist === "Unknown Artist" || !Number.isFinite(at)) return [];
    return [{ artist, title, at, ms: row.msPlayed ?? row.ms_played ?? 0 }];
  });
}

const HISTORY = /(StreamingHistory_music_|Streaming_History_Audio_|YourLibrary)[^/]*\.json$/i;
// « ._Streaming_History_Audio_….json » : ce que macOS ajoute sur un disque réseau ou une clé, pas un historique
const isHistory = (name) => HISTORY.test(name) && !path.basename(name).startsWith("._");
const ABSENT = ["ENOENT", "EACCES", "ENOTDIR"];
export const spotifyFiles = async (folder) => {
  if (!folder) return [];
  try {
    // Récursif : on peut déposer le dossier de Spotify tel quel
    return (await readdir(folder, { recursive: true })).filter(isHistory);
  } catch (error) {
    if (ABSENT.includes(error.code)) return [];
    throw error;
  }
};

export async function loadSpotify(folder) {
  const names = await spotifyFiles(folder);
  const short = names.filter((name) => /StreamingHistory_music_.*\.json$/i.test(name));
  const extended = names.filter((name) => /Streaming_History_Audio_.*\.json$/i.test(name));
  // L'export étendu contient déjà l'année du petit : ne pas compter deux fois
  const files = extended.length ? extended : short;
  // Un fichier abîmé ou illisible est passé, jamais bloquant. Le message d'origine peut citer
  // un morceau du fichier : il n'est ni affiché ni journalisé
  let unread = 0;
  const read = async (name, rowsOf) => {
    try {
      const rows = rowsOf(await readJson(path.join(folder, name), null));
      if (Array.isArray(rows)) return rows;
    } catch {
      // Même suite qu'un contenu inattendu
    }
    unread += 1;
    return [];
  };
  const plays = [];
  const seen = new Set(); // le même fichier déposé deux fois ne compte qu'une fois
  for (const name of files) {
    for (const play of readSpotifyRows(await read(name, (rows) => rows))) {
      const key = `${play.at}|${play.ms}|${play.artist}|${play.title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      plays.push(play);
    }
  }
  const library = names.find((name) => /YourLibrary\.json$/i.test(name));
  const tracks = library ? await read(library, (found) => found.tracks ?? []) : [];
  const liked = tracks.map((row) => ({ artist: row?.artist, title: row?.track }));
  return { plays, liked: liked.filter((row) => row.artist && row.title), unread };
}

export function buildTaste({ plays, liked = [], now = Date.now() }) {
  const artists = new Map();
  const songs = new Map();
  const years = new Map(); // année -> écoutes complètes
  // Nettoyer un nom coûte cher : une fois par nom, sinon 13 ans d'historique bloquent
  // tout le plugin plusieurs secondes sur un petit serveur
  const keys = new Map();
  const artistOf = (name) => {
    let key = keys.get(name);
    if (key === undefined) {
      key = norm(name);
      keys.set(name, key);
    }
    if (!artists.has(key))
      artists.set(key, { key, name, score: 0, recent: 0, full: 0, skips: 0, plays: 0, liked: 0, songs: new Map() });
    return artists.get(key);
  };
  const songOf = (artist, title) => {
    const owner = artistOf(artist);
    const key = `${owner.key}|${norm(title)}`; // comme songKey
    if (!songs.has(key))
      songs.set(key, { key, artist, title, full: 0, heat: 0, recent: 0, last: 0, liked: false, years: new Map() });
    const song = songs.get(key);
    owner.songs.set(key, song);
    return song;
  };
  const pairs = new Map();
  for (const { artist, title, at, ms, weight = 1 } of plays) {
    const name = `${artist}\n${title}`;
    if (!pairs.has(name)) pairs.set(name, [artistOf(artist), songOf(artist, title)]);
    const [entry, song] = pairs.get(name);
    entry.plays += 1;
    if (ms < SKIP_MS) entry.skips += 1;
    if (ms < FULL_PLAY_MS) continue;
    entry.full += weight;
    song.full += weight;
    song.last = Math.max(song.last, at);
    // Chaque écoute s'estompe seule : un seul retour en 2026 ne ravive pas 2014
    song.heat += weight * 0.5 ** ((now - at) / DAY / 120);
    const year = new Date(at).getUTCFullYear();
    song.years.set(year, (song.years.get(year) ?? 0) + weight);
    years.set(year, (years.get(year) ?? 0) + weight);
    if (now - at < 30 * DAY) song.recent += weight;
  }
  for (const { artist, title } of liked) {
    artistOf(artist).liked += 1;
    songOf(artist, title).liked = true;
  }
  for (const entry of artists.values()) {
    for (const song of entry.songs.values()) {
      // Racine carrée : 270 écoutes en boucle ne valent pas 270 fois une écoute
      entry.score += Math.sqrt(song.heat) + (song.liked ? 0.2 : 0);
      entry.recent += Math.sqrt(song.recent);
    }
    // Un artiste presque toujours passé pèse moins
    entry.score *= 1 - 0.6 * (entry.plays >= 10 ? entry.skips / entry.plays : 0);
  }
  return { artists, songs, years, aliases: new Map() };
}

export const knows = (taste, name) => {
  const entry = taste.artists.get(artistKey(taste, name));
  return Boolean(entry && (entry.full > 0 || entry.liked > 0));
};
export const playsIn = (entry, year) =>
  [...entry.songs.values()].reduce((sum, song) => sum + (song.years.get(year) ?? 0), 0);
export const sampleTitle = (entry) => [...entry.songs.values()].sort((a, b) => b.full - a.full)[0]?.title;

// Deezer romanise souvent les noms japonais : relie les deux écritures
export async function linkNames(deezer, taste) {
  const foreign = [...taste.artists.values()]
    .filter((entry) => nonLatin(entry.name) && (entry.full >= 3 || entry.liked >= 3))
    .sort((a, b) => b.score - a.score)
    .slice(0, 40);
  await Promise.all(
    foreign.map(async (entry) => {
      const found = await deezer.artist(entry.name);
      const key = found && norm(found.name);
      if (!key || key === entry.key || taste.aliases.has(key)) return;
      const twin = taste.artists.get(key);
      if (twin) {
        // Écouté sous les deux noms : une seule fiche
        for (const field of ["score", "recent", "full", "skips", "plays", "liked"]) entry[field] += twin[field];
        for (const [id, song] of twin.songs) entry.songs.set(id, song);
        taste.artists.delete(key);
      }
      taste.aliases.set(key, entry.key);
    }),
  );
}

/**
 * La découverte à rejouer maintenant, ou null : un titre proposé par DJ, écouté, et jamais choisi par
 * l'auditeur lui-même. L'attente s'allonge à chaque écoute ; celle qui attend depuis le plus longtemps passe d'abord.
 * @param {object} options
 * @param {{ artist: string, title: string, at: number }[]} options.echoes écoutes de titres proposés par DJ
 * @param {Set<string>} options.chosen titres que l'auditeur a joués ou likés de lui-même
 * @param {Record<string, number>} options.served quand DJ a proposé chaque titre pour la dernière fois
 * @param {Set<string>} [options.away] titres écartés
 * @param {Set<string>} [options.blocked] artistes refusés
 * @param {Map<string, string>} [options.aliases] autres noms d'un artiste, remplis par `linkNames`
 * @param {number} [options.now]
 */
export function findToReplay({
  echoes,
  chosen,
  served,
  away = new Set(),
  blocked = new Set(),
  aliases = new Map(),
  now = Date.now(),
}) {
  const finds = new Map();
  // Dans l'ordre : réécouté le soir même, un titre n'est revenu qu'une fois. Sans ça, une découverte écoutée
  // 4 fois en 2 jours, donc aimée, ne revenait jamais
  for (const { artist, title, at } of echoes.toSorted((a, b) => a.at - b.at)) {
    const key = songKey(artist, title);
    // DJ propose « Yorushika », l'historique dit « ヨルシカ » : un favori n'est pas une découverte
    const alias = aliases.get(norm(artist)) ?? norm(artist);
    if (chosen.has(key) || chosen.has(`${alias}|${norm(title)}`) || away.has(key)) continue;
    if (blocked.has(norm(artist)) || blocked.has(alias)) continue;
    const find = finds.get(key) ?? { artist, title, plays: 0, heard: 0, last: served[key] ?? 0 };
    if (!find.plays || at - find.heard >= ECHO_DAYS * DAY) {
      find.plays += 1;
      find.heard = at;
    }
    find.last = Math.max(find.last, at);
    finds.set(key, find);
  }
  const due = ({ plays, last }) => last + (BACK_DAYS[plays - 1] ?? Number.POSITIVE_INFINITY) * DAY;
  const [first] = [...finds.values()].filter((find) => due(find) <= now).sort((a, b) => due(a) - due(b));
  return first ? { artist: first.artist, title: first.title } : null;
}

/** Années passées assez écoutées pour y revenir. */
export const pastYears = (taste, now) =>
  [...taste.years]
    .filter(([year, plays]) => year <= new Date(now).getUTCFullYear() - 2 && plays >= 300)
    .map(([year]) => year);

/** Des artistes très écoutés cette année-là. */
export function seedsOfYear(taste, { year, count, blocked, random }) {
  const pool = [...taste.artists.values()].filter((entry) => !blocked.has(entry.key) && !JUNK_ARTIST.test(entry.name));
  const seeds = [];
  while (seeds.length < count) {
    const entry = pickWeighted(
      pool.filter((item) => !seeds.some((seed) => seed.entry === item)),
      (item) => (playsIn(item, year) >= 5 ? Math.sqrt(playsIn(item, year)) : 0),
      random,
    );
    if (!entry) break;
    seeds.push({ kind: "year", entry, year });
  }
  return seeds;
}

/** Un artiste du moment et une année passée, pour démarrer d'un geste. */
export function chooseStarts(taste, { blocked, rested = new Set(), random, now }) {
  const pool = [...taste.artists.values()].filter((entry) => !blocked.has(entry.key) && !JUNK_ARTIST.test(entry.name));
  const artist = pickWeighted(pool, (item) => item.recent * (rested.has(item.key) ? REST_WEIGHT : 1), random);
  const years = pastYears(taste, now);
  return { artist, year: years.length ? years[Math.floor(random() * years.length)] : null };
}

// Tire les artistes de départ : goûts récents, goûts de fond et favoris délaissés
export function chooseSeeds(taste, { count, blocked, rested = new Set(), random, now }) {
  const heard = (least) =>
    [...taste.artists.values()].filter(
      (entry) =>
        !blocked.has(entry.key) && !JUNK_ARTIST.test(entry.name) && (entry.full >= least || entry.liked >= least),
    );
  // Peu d'écoutes encore : une seule suffit, même d'un titre proposé par DJ (0,6), sinon un nouvel auditeur n'aurait aucune session
  const regulars = heard(3);
  const pool = regulars.length >= count ? regulars : heard(0.5);
  const forgotten = (entry) => {
    const last = Math.max(0, ...[...entry.songs.values()].map((song) => song.last));
    return entry.full >= 5 && now - last > 180 * DAY ? Math.sqrt(entry.full) : 0;
  };
  // Les goûts à peine tièdes sont trop nombreux : ils noieraient les vrais favoris
  const current = (entry) => (entry.score >= 0.5 ? entry.score ** 0.75 : 0);
  const kinds = [
    ["recent", (entry) => entry.recent],
    ["taste", current],
    ["new", current],
    ["throwback", null],
    ["forgotten", forgotten],
  ];
  const years = pastYears(taste, now);
  const seeds = [];
  const taken = new Set();
  for (let i = 0; seeds.length < count && i < count * 3; i += 1) {
    let [kind, weight] = kinds[i % kinds.length];
    let year = null;
    if (kind === "throwback") {
      if (!years.length) continue;
      [year] = years.splice(Math.floor(random() * years.length), 1);
      weight = (entry) => {
        const plays = playsIn(entry, year);
        return plays >= 5 ? plays : 0;
      };
    }
    const entry = pickWeighted(
      pool.filter((item) => !taken.has(item.key)),
      // Moins souvent, sans l'interdire : une petite bibliothèque doit suffire
      (item) => /** @type {Function} */ (weight)(item) * (rested.has(item.key) ? REST_WEIGHT : 1),
      random,
    );
    if (!entry) continue;
    taken.add(entry.key);
    seeds.push({ kind, entry, year });
  }
  return seeds;
}
