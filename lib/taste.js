// Des écoutes aux préférences : lecture de l'export Spotify, goûts, artistes de départ.
import { readdir } from "node:fs/promises";
import path from "node:path";
import { DAY, FULL_PLAY_MS, SKIP_MS } from "./config.js";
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
    const artist = row.artistName ?? row.master_metadata_album_artist_name;
    const title = row.trackName ?? row.master_metadata_track_name;
    const at = Date.parse(row.ts ?? `${String(row.endTime).replace(" ", "T")}Z`);
    if (row.incognito_mode) return []; // session privée
    if (!artist || !title || artist === "Unknown Artist" || !Number.isFinite(at)) return [];
    return [{ artist, title, at, ms: row.msPlayed ?? row.ms_played ?? 0 }];
  });
}

const HISTORY = /(StreamingHistory_music_|Streaming_History_Audio_|YourLibrary)[^/]*\.json$/i;
export const spotifyFiles = async (folder) => {
  if (!folder) return [];
  try {
    // Récursif : on peut déposer le dossier de Spotify tel quel
    return (await readdir(folder, { recursive: true })).filter((name) => HISTORY.test(name));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
};

export async function loadSpotify(folder) {
  const names = await spotifyFiles(folder);
  const short = names.filter((name) => /StreamingHistory_music_.*\.json$/i.test(name));
  const extended = names.filter((name) => /Streaming_History_Audio_.*\.json$/i.test(name));
  // L'export étendu contient déjà l'année du petit : ne pas compter deux fois
  const files = extended.length ? extended : short;
  const plays = [];
  const seen = new Set(); // le même fichier déposé deux fois ne compte qu'une fois
  for (const name of files) {
    for (const play of readSpotifyRows(await readJson(path.join(folder, name), []))) {
      const key = `${play.at}|${play.ms}|${play.artist}|${play.title}`;
      if (seen.has(key)) continue;
      seen.add(key);
      plays.push(play);
    }
  }
  const library = names.find((name) => /YourLibrary\.json$/i.test(name));
  const liked = library
    ? ((await readJson(path.join(folder, library), {})).tracks ?? []).map((row) => ({
        artist: row.artist,
        title: row.track,
      }))
    : [];
  return { plays, liked: liked.filter((row) => row.artist && row.title) };
}

export function buildTaste({ plays, liked = [], now = Date.now() }) {
  const artists = new Map();
  const songs = new Map();
  const years = new Map(); // année -> écoutes complètes
  const artistOf = (name) => {
    const key = norm(name);
    if (!artists.has(key))
      artists.set(key, { key, name, score: 0, recent: 0, full: 0, skips: 0, plays: 0, liked: 0, songs: new Map() });
    return artists.get(key);
  };
  const songOf = (artist, title) => {
    const key = songKey(artist, title);
    if (!songs.has(key))
      songs.set(key, { key, artist, title, full: 0, heat: 0, recent: 0, last: 0, liked: false, years: new Map() });
    const song = songs.get(key);
    artistOf(artist).songs.set(key, song);
    return song;
  };
  for (const { artist, title, at, ms } of plays) {
    const entry = artistOf(artist);
    const song = songOf(artist, title);
    entry.plays += 1;
    if (ms < SKIP_MS) entry.skips += 1;
    if (ms < FULL_PLAY_MS) continue;
    entry.full += 1;
    song.full += 1;
    song.last = Math.max(song.last, at);
    // Chaque écoute s'estompe seule : un seul retour en 2026 ne ravive pas 2014
    song.heat += 0.5 ** ((now - at) / DAY / 120);
    const year = new Date(at).getUTCFullYear();
    song.years.set(year, (song.years.get(year) ?? 0) + 1);
    years.set(year, (years.get(year) ?? 0) + 1);
    if (now - at < 30 * DAY) song.recent += 1;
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

// Tire les artistes de départ : goûts récents, goûts de fond et favoris délaissés
export function chooseSeeds(taste, { count, blocked, random, now }) {
  const pool = [...taste.artists.values()].filter(
    (entry) => !blocked.has(entry.key) && !JUNK_ARTIST.test(entry.name) && (entry.full >= 3 || entry.liked >= 3),
  );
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
  const thisYear = new Date(now).getUTCFullYear();
  const pastYears = [...taste.years]
    .filter(([year, plays]) => year <= thisYear - 2 && plays >= 300)
    .map(([year]) => year);
  const seeds = [];
  const taken = new Set();
  for (let i = 0; seeds.length < count && i < count * 3; i += 1) {
    let [kind, weight] = kinds[i % kinds.length];
    let year = null;
    if (kind === "throwback") {
      if (!pastYears.length) continue;
      [year] = pastYears.splice(Math.floor(random() * pastYears.length), 1);
      weight = (entry) => {
        const plays = playsIn(entry, year);
        return plays >= 5 ? plays : 0;
      };
    }
    const entry = pickWeighted(
      pool.filter((item) => !taken.has(item.key)),
      weight,
      random,
    );
    if (!entry) continue;
    taken.add(entry.key);
    seeds.push({ kind, entry, year });
  }
  return seeds;
}
