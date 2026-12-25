// DJ pour Aurral : construit une session en blocs de 5 titres qui vont ensemble.
// Un bloc = un thème, un titre d'ancrage connu, puis surtout des découvertes.
// La session devient une playlist créée SANS téléchargement : Aurral lit les titres
// absents de la bibliothèque en aperçu (complet si yt-dlp est actif).
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const DAY = 86_400_000;
const FULL_PLAY_MS = 90_000; // au-delà, le titre compte comme écouté
const SKIP_MS = 30_000; // en dessous, il compte comme passé
const BLOCK_SIZE = 5;
const SESSION_BLOCKS = 12;
const CACHE_DAYS = 14;
const BUILD_BUDGET_MS = 85_000; // Aurral coupe une action à 2 minutes

// ---------- Petits outils ----------

// Clé de comparaison : sans accents, ponctuation, parenthèses ni « - 2014 Remaster »
export const norm = (text) =>
  String(text ?? "")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/ - .*(remaster|version|mix|edit|mono|stereo).*$/, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
const songKey = (artist, title) => `${norm(artist)}|${norm(title)}`;
// Un même artiste peut porter deux noms (ヨルシカ / Yorushika) : une seule clé
const artistKey = (taste, name) => taste.aliases.get(norm(name)) ?? norm(name);
const nonLatin = (text) => /[^\p{Script=Latin}\p{N}\p{P}\p{S}\s]/u.test(text);

// Versions sans intérêt dans une session
const JUNK =
  /karaoke|originally performed|music box|orgel|tribute|lullaby|8-?bit|\bcover\b|\blive\b|instrumental|\bdemo\b|session|sped up|slowed|nightcore|commentary|skit|interlude/i;
const CHRISTMAS = /christmas|xmas|santa claus|no[eë]l|jingle|new year'?s eve/i;
// Usines à reprises et compilations sans vrai artiste
const JUNK_ARTIST =
  /\bcovers?\b|karaoke|tribute|^just (kids|disney|superheroes)|geek music|gaming world|anime zing|various artists|\bplaylist\b|\bhits\b|all-?stars? band|lullaby|music box|8-?bit/i;

function pickWeighted(items, weightOf, random) {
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

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(temporary, JSON.stringify(value));
  await rename(temporary, file);
}

// ---------- Deezer (public, sans compte) ----------

export function createDeezer({ fetchImpl = fetch, cache = {}, now = Date.now } = {}) {
  let gate = Promise.resolve();
  let lastError = null;
  let answered = false;
  let failures = 0;
  // Deezer accepte 50 appels par 5 s : on reste à environ 8 par seconde
  const slot = () => {
    const mine = gate;
    gate = gate.then(() => new Promise((resolve) => setTimeout(resolve, 120)));
    return mine;
  };
  async function call(route, params = {}) {
    const url = new URL(`https://api.deezer.com${route}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await slot();
      // Deezer injoignable : arrêter tout de suite
      if (!answered && failures >= 4) throw new Error(`Couldn't reach Deezer: ${lastError}`);
      try {
        const response = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
        const body = await response.json();
        if (response.ok && !body.error) {
          answered = true;
          return body.data ?? body;
        }
        lastError = body.error?.message ?? `HTTP ${response.status}`;
      } catch (error) {
        lastError = error.message;
      }
      failures += 1;
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
    return [];
  }
  async function cached(key, load) {
    const hit = cache[key];
    if (hit && now() - hit.at < CACHE_DAYS * DAY) return hit.value;
    const value = await load();
    if (Array.isArray(value) ? value.length : value) cache[key] = { at: now(), value };
    return value;
  }
  const slim = (track) => ({
    id: track.id,
    title: track.title,
    artist: track.artist?.name,
    artistId: track.artist?.id,
    album: track.album?.title,
    seconds: track.duration,
    rank: track.rank ?? 0,
  });
  const december = new Date(now()).getMonth() === 11;
  const usable = (track) =>
    track.artist && (december || !CHRISTMAS.test(track.title)) && track.seconds >= 100 && track.seconds <= 600 && !JUNK.test(track.title) && !JUNK_ARTIST.test(track.artist);

  return {
    cache,
    // true si aucun appel n'a abouti : message clair plutôt qu'une session vide
    failure: () => (answered ? null : lastError),
    // Retrouve l'artiste Deezer, même si l'historique l'écrit en japonais
    artist: (name, sampleTitle) =>
      cached(`artist:${norm(name)}`, async () => {
        const found = await call("/search/artist", { q: name, limit: 6 });
        const exact = found.filter((item) => norm(item.name) === norm(name));
        let best = exact.sort((a, b) => b.nb_fan - a.nb_fan)[0] ?? null;
        // Noms non latins : la fiche romanisée, bien plus suivie, vient juste après
        if (nonLatin(name)) {
          const romanised = found.slice(0, 2).find((item) => !nonLatin(item.name));
          if (romanised && romanised.nb_fan >= 2 * (best?.nb_fan ?? 0)) best = romanised;
        }
        // Homonymes et petits comptes : un titre écouté doit confirmer l'artiste
        if (sampleTitle && best && !nonLatin(name) && (exact.length > 1 || best.nb_fan < 2000)) {
          const songs = await call("/search", { q: `${name} ${sampleTitle}`, limit: 8 });
          const confirmed = songs.find((song) => norm(song.artist?.name) === norm(name));
          if (confirmed) best = { id: confirmed.artist.id, name: confirmed.artist.name, nb_fan: best.nb_fan };
          else if (exact.length > 1) best = null;
        }
        return best && { id: best.id, name: best.name, fans: best.nb_fan };
      }),
    related: (id) =>
      cached(`related:${id}`, async () =>
        (await call(`/artist/${id}/related`, { limit: 25 })).map(({ id: relatedId, name, nb_fan }) => ({
          id: relatedId,
          name,
          fans: nb_fan,
        })),
      ),
    top: (id) =>
      cached(`top:${id}`, async () => (await call(`/artist/${id}/top`, { limit: 50 })).map(slim).filter(usable)),
    // Change à chaque appel : jamais mis en cache
    radio: async (id) => (await call(`/artist/${id}/radio`, { limit: 40 })).map(slim).filter(usable),
    // Demande libre (« bossa nova ») : les titres communs à plusieurs playlists publiques
    async theme(text) {
      const lists = (await call("/search/playlist", { q: text, limit: 25 }))
        .filter((list) => list.nb_tracks >= 15 && list.nb_tracks <= 400)
        .slice(0, 8);
      const songs = new Map();
      for (const tracks of await Promise.all(lists.map((list) => call(`/playlist/${list.id}/tracks`, { limit: 100 })))) {
        for (const track of tracks.map(slim).filter(usable)) {
          const key = songKey(track.artist, track.title);
          const entry = songs.get(key) ?? { ...track, lists: 0 };
          entry.lists += 1;
          songs.set(key, entry);
        }
      }
      return [...songs.values()].sort((a, b) => b.lists - a.lists || b.rank - a.rank);
    },
  };
}

// ---------- Goûts ----------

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
const spotifyFiles = async (folder) => {
  try {
    // Récursif : on peut déposer le dossier de Spotify tel quel
    return (await readdir(folder, { recursive: true })).filter((name) => HISTORY.test(name));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
};

async function loadSpotify(folder) {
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
    ? ((await readJson(path.join(folder, library), {})).tracks ?? []).map((row) => ({ artist: row.artist, title: row.track }))
    : [];
  return { plays, liked: liked.filter((row) => row.artist && row.title) };
}

export function buildTaste({ plays, liked = [], now = Date.now() }) {
  const artists = new Map();
  const songs = new Map();
  const years = new Map(); // année -> écoutes complètes
  const artistOf = (name) => {
    const key = norm(name);
    if (!artists.has(key)) artists.set(key, { key, name, score: 0, recent: 0, full: 0, skips: 0, plays: 0, liked: 0, songs: new Map() });
    return artists.get(key);
  };
  const songOf = (artist, title) => {
    const key = songKey(artist, title);
    if (!songs.has(key)) songs.set(key, { key, artist, title, full: 0, heat: 0, recent: 0, last: 0, liked: false, years: new Map() });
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

// ---------- Construction des blocs ----------

const knows = (taste, name) => {
  const entry = taste.artists.get(artistKey(taste, name));
  return Boolean(entry && (entry.full > 0 || entry.liked > 0));
};
const playsIn = (entry, year) => [...entry.songs.values()].reduce((sum, song) => sum + (song.years.get(year) ?? 0), 0);
const sampleTitle = (entry) => [...entry.songs.values()].sort((a, b) => b.full - a.full)[0]?.title;

// Deezer romanise souvent les noms japonais : relie les deux écritures
async function linkNames(deezer, taste) {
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
function chooseSeeds(taste, { count, blocked, random, now }) {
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
    ["throwback", null],
    ["new", current],
    ["forgotten", forgotten],
    ["taste", current],
  ];
  const thisYear = new Date(now).getUTCFullYear();
  const pastYears = [...taste.years].filter(([year, plays]) => year <= thisYear - 2 && plays >= 300).map(([year]) => year);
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
    const entry = pickWeighted(pool.filter((item) => !taken.has(item.key)), weight, random);
    if (!entry) continue;
    taken.add(entry.key);
    seeds.push({ kind, entry, year });
  }
  return seeds;
}

function blockText(kind, seed, mates, fresh, year) {
  const also = mates.length ? `, next to ${mates.slice(0, 2).join(" and ")}` : "";
  const news = fresh ? ` ${fresh} new to you.` : "";
  if (kind === "recent") return { title: `Your ${seed} streak`, detail: `Because you've been playing ${seed} lately${also}.${news}` };
  if (kind === "throwback") return { title: `Back to ${year}`, detail: `You were playing ${seed} in ${year}${also}.${news}` };
  if (kind === "forgotten") return { title: `Back to ${seed}`, detail: `You haven't played ${seed} in a while.${news}` };
  if (kind === "new") return { title: `Beyond ${seed}`, detail: `Mostly artists you haven't tried, close to ${seed}.${news}` };
  if (kind === "request") return { title: `Around ${seed}`, detail: `You asked for ${seed}${also}.${news}` };
  return { title: `Around ${seed}`, detail: `One of your favourites${also}.${news}` };
}

export async function buildBlock({ deezer, taste, seed, kind, year = null, discovery, used, blocked, avoid, random }) {
  if (used.artists.has(artistKey(taste, seed.name))) return null;
  const related = await deezer.related(seed.id);
  // Voisins que tu écoutes déjà : ils définissent la « famille » du bloc
  const mates = related
    .filter((item) => artistKey(taste, item.name) !== artistKey(taste, seed.name) && knows(taste, item.name) && !blocked.has(artistKey(taste, item.name)))
    .slice(0, 2);
  const [top, ...pools] = await Promise.all([
    deezer.top(seed.id),
    deezer.radio(seed.id),
    deezer.radio(seed.id),
    ...(mates.length ? mates : related.slice(0, 1)).map((item) => deezer.radio(item.id)),
  ]);

  // Affinité : proche de l'artiste de départ ET confirmé par les radios voisines
  const support = new Map();
  const add = (name, value) => support.set(artistKey(taste, name), (support.get(artistKey(taste, name)) ?? 0) + value);
  related.forEach((item, index) => add(item.name, 2 - index / related.length));
  const songs = new Map();
  for (const pool of pools) {
    for (const name of new Set(pool.map((song) => song.artist))) add(name, 0.8);
    for (const song of pool) songs.set(songKey(song.artist, song.title), song);
  }

  // Retour en arrière : des titres écoutés cette année-là par des artistes proches
  const thatYear = (song) => taste.songs.get(songKey(taste.artists.get(artistKey(taste, song.artist))?.name ?? song.artist, song.title))?.years.get(year) ?? 0;
  if (year) {
    const peers = related
      .map((item) => ({ item, entry: taste.artists.get(artistKey(taste, item.name)) }))
      .filter(({ entry }) => entry && playsIn(entry, year) >= 2)
      .slice(0, 5);
    for (const tracks of await Promise.all(peers.map(({ item }) => deezer.top(item.id))))
      for (const song of tracks) if (thatYear(song)) songs.set(songKey(song.artist, song.title), song);
  }

  const allowed = (song) => {
    const artist = artistKey(taste, song.artist);
    const key = songKey(song.artist, song.title);
    return !used.artists.has(artist) && !blocked.has(artist) && !used.songs.has(key) && !avoid.has(key);
  };

  // Ancrage : un titre connu de l'artiste, mais pas celui qui tourne en boucle
  const own = top.filter((song) => song.artistId === seed.id && allowed(song));
  const anchor = pickWeighted(
    own.slice(0, 15),
    (song) => {
      const played = taste.songs.get(songKey(song.artist, song.title));
      if (year && thatYear(song)) return 10 + thatYear(song);
      const base = played ? 2 + Math.sqrt(played.full) + (played.liked ? 2 : 0) : 0.6;
      return base / (1 + (played?.recent ?? 0) / 3);
    },
    random,
  );
  if (!anchor) return null;

  const ranked = [...songs.values()]
    .filter((song) => song.artistId !== seed.id && allowed(song) && (support.get(artistKey(taste, song.artist)) ?? 0) >= 1.2)
    .map((song) => ({
      song,
      fresh: !knows(taste, song.artist),
      score: support.get(artistKey(taste, song.artist)) + random() * 1.2 + Math.min(0.4, song.rank / 1_000_000),
    }))
    .sort((a, b) => b.score - a.score);

  const wantFresh = Math.ceil((BLOCK_SIZE - 1) * (kind === "new" ? 1 : year ? 0.25 : discovery));
  const picks = [];
  const artists = new Set([artistKey(taste, anchor.artist)]);
  const take = (accept, limit) => {
    for (const item of ranked) {
      if (limit <= 0 || picks.length >= BLOCK_SIZE - 1) return;
      const artist = artistKey(taste, item.song.artist);
      if (artists.has(artist) || !accept(item)) continue;
      artists.add(artist);
      picks.push(item);
      limit -= 1;
    }
  };
  if (year) take((item) => thatYear(item.song) > 0, BLOCK_SIZE - 1 - wantFresh);
  take((item) => item.fresh, wantFresh);
  take((item) => !item.fresh, BLOCK_SIZE - 1 - picks.length);
  take(() => true, BLOCK_SIZE - 1 - picks.length);
  if (picks.length < 3) return null;

  // Ordre : ancrage, découvertes au milieu, un nom connu pour finir
  const familiar = picks.filter((item) => !item.fresh);
  const closing = familiar.shift();
  const order = [...familiar.slice(0, 1), ...picks.filter((item) => item.fresh), ...familiar.slice(1)];
  const ordered = [anchor, ...order.map((item) => item.song), ...(closing ? [closing.song] : [])];
  const fresh = picks.filter((item) => item.fresh).length;
  // Seulement les voisins réellement présents dans le bloc
  const present = mates.map((item) => item.name).filter((name) => artists.has(artistKey(taste, name)));
  return { seed: { id: seed.id, name: seed.name }, kind, ...blockText(kind, seed.name, present, fresh, year), tracks: ordered, fresh };
}

function themeBlocks(songs, text, { count, taste, blocked, avoid, random }) {
  const pool = songs
    .filter((song) => !blocked.has(artistKey(taste, song.artist)) && !avoid.has(songKey(song.artist, song.title)))
    .slice(0, count * BLOCK_SIZE * 6)
    .map((song) => ({ song, order: song.lists + random() }))
    .sort((a, b) => b.order - a.order);
  const blocks = [];
  const artists = new Set(); // un seul titre par artiste sur toute la session
  while (blocks.length < count) {
    const tracks = [];
    for (let i = 0; i < pool.length && tracks.length < BLOCK_SIZE; ) {
      const { song } = pool[i];
      if (artists.has(artistKey(taste, song.artist))) i += 1;
      else {
        artists.add(artistKey(taste, song.artist));
        tracks.push(song);
        pool.splice(i, 1);
      }
    }
    if (tracks.length < 3) break;
    const fresh = tracks.filter((song) => !knows(taste, song.artist)).length;
    blocks.push({
      seed: null,
      kind: "theme",
      title: `${text[0].toUpperCase()}${text.slice(1)}, part ${blocks.length + 1}`,
      detail: `You asked for “${text}”.${fresh ? ` ${fresh} new to you.` : ""}`,
      tracks,
      fresh,
    });
  }
  return blocks;
}

export async function buildSession({ deezer, taste, request = "", seedId = null, discovery = 0.6, blocked = new Set(), avoid = new Set(), blocks = SESSION_BLOCKS, random = Math.random, now = Date.now(), deadline = Date.now() + BUILD_BUDGET_MS }) {
  await linkNames(deezer, taste);
  blocked = new Set([...blocked].map((key) => taste.aliases.get(key) ?? key));
  const used = { artists: new Set(), songs: new Set() };
  const session = [];
  const keep = (block) => {
    if (!block) return;
    session.push(block);
    for (const song of block.tracks) {
      used.artists.add(artistKey(taste, song.artist));
      used.songs.add(songKey(song.artist, song.title));
    }
  };
  const block = (seed, kind, year) => buildBlock({ deezer, taste, seed, kind, year, discovery, used, blocked, avoid, random });

  // Demande : un artiste précis, sinon un genre ou une ambiance
  const asked = seedId ?? (request ? await deezer.artist(request) : null);
  if (asked && (seedId || (knows(taste, asked.name) || asked.fans >= 20_000))) {
    keep(await block(asked, "request"));
    for (const next of await deezer.related(asked.id)) {
      if (session.length >= Math.min(blocks, 6) || Date.now() > deadline) break;
      keep(await block(next, knows(taste, next.name) ? "taste" : "new"));
    }
    return session;
  }
  if (request) return themeBlocks(await deezer.theme(request), request, { count: Math.min(blocks, 8), taste, blocked, avoid, random });

  const seeds = chooseSeeds(taste, { count: blocks * 2, blocked, random, now });
  for (const { kind, entry, year } of seeds) {
    if (session.length >= blocks || Date.now() > deadline) break;
    const seed = await deezer.artist(entry.name, sampleTitle(entry));
    if (seed) keep(await block(seed, kind, year));
  }
  return session;
}

// ---------- Lien avec Aurral ----------

const userFile = (input, name) => path.join(input.dataFolder, "users", String(input.user.id), name);
const spotifyFolder = (input) => path.join(input.dataFolder, "spotify", input.user.username);
const emptyState = () => ({ blocked: [], recent: [], playlistId: null, session: null, discovery: "balanced" });
const loadState = async (input) => ({ ...emptyState(), ...(await readJson(userFile(input, "state.json"), {})) });
const saveState = (input, state) => writeJson(userFile(input, "state.json"), state);

async function aurral({ userApi }, route, options = {}) {
  const response = await fetch(`${userApi.url}${route}`, {
    ...options,
    headers: { "X-Api-Key": userApi.key, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok && response.status !== 404) throw new Error(`Aurral answered ${response.status} on ${route.split("?")[0]}`);
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function loadTaste(input) {
  const spotify = await loadSpotify(spotifyFolder(input));
  const { body } = await aurral(input, "/play-events?limit=500");
  const own = (body?.events ?? []).flatMap((event) => {
    const at = Number(event.playedAt) || Date.parse(event.playedAt);
    // Aurral n'enregistre que les vraies écoutes
    return event.artist && event.title && Number.isFinite(at) ? [{ artist: event.artist, title: event.title, at, ms: FULL_PLAY_MS }] : [];
  });
  return buildTaste({ plays: [...spotify.plays, ...own], liked: spotify.liked });
}

// La création passe par une file d'attente : attendre que la playlist existe
async function waitForPlaylist(input, playlistId) {
  for (let i = 0; i < 40; i += 1) {
    const { status } = await aurral(input, `/playlists/jobs/${playlistId}?limit=1`);
    if (status === 200) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

const SHARE = { familiar: 0.25, balanced: 0.6, adventurous: 0.9 };

async function runSession(input, { request = "", seedId = null, discovery }) {
  const state = await loadState(input);
  state.discovery = SHARE[discovery] ? discovery : state.discovery;
  const cacheFile = path.join(input.dataFolder, "deezer-cache.json");
  const deezer = createDeezer({ cache: await readJson(cacheFile, {}).catch(() => ({})) });
  const taste = await loadTaste(input);
  if (!request && !seedId && !taste.artists.size)
    throw new Error("DJ doesn't know your taste yet. Type an artist or a genre, or add your Spotify export.");
  const blocks = await buildSession({
    deezer,
    taste,
    request,
    seedId,
    discovery: SHARE[state.discovery],
    blocked: new Set(state.blocked.map((item) => norm(item.name))),
    avoid: new Set(state.recent),
  });
  await writeJson(cacheFile, Object.fromEntries(Object.entries(deezer.cache).filter(([, item]) => Date.now() - item.at < CACHE_DAYS * DAY)));
  if (!blocks.length) {
    const failure = deezer.failure();
    throw new Error(failure ? `Couldn't reach Deezer: ${failure}` : "Not enough matching songs. Try another artist or genre.");
  }

  const tracks = blocks.flatMap((block) =>
    block.tracks.map((song) => ({
      artistName: song.artist,
      trackName: song.title,
      albumName: song.album,
      durationMs: song.seconds * 1000,
      reason: block.title,
    })),
  );
  const { body, status } = await aurral(input, "/playlists/static-playlists", {
    method: "POST",
    body: JSON.stringify({
      name: "DJ",
      description: blocks.map((block) => block.title).join(" · ").slice(0, 280),
      tracks,
      downloadMissing: false, // jamais de téléchargement
    }),
  });
  if (!body?.playlistId) throw new Error(`Aurral couldn't create the playlist (${status})`);
  await waitForPlaylist(input, body.playlistId);

  const previous = state.playlistId;
  state.playlistId = body.playlistId;
  state.session = {
    at: Date.now(),
    request,
    blocks: blocks.map(({ seed, title, detail, tracks: songs }) => ({
      seed,
      title,
      detail,
      tracks: songs.map((song) => ({ artist: song.artist, title: song.title })),
    })),
  };
  // Environ 5 sessions sans répétition
  state.recent = [...tracks.map((track) => songKey(track.artistName, track.trackName)), ...state.recent].slice(0, 300);
  await saveState(input, state);
  // Remplace la session précédente ; sans deleteTracks, aucun fichier n'est supprimé
  if (previous) await aurral(input, `/playlists/static-playlists/${previous}`, { method: "DELETE" }).catch((error) => console.warn(error.message));
  return {
    message: `${blocks.length} blocks, ${tracks.length} songs. Press play.`,
    destination: { type: "playlist", playlistId: body.playlistId },
    refresh: "playlists",
  };
}

export default {
  async test() {
    const deezer = createDeezer();
    const artist = await deezer.artist("Daft Punk");
    if (!artist) throw new Error(`Couldn't reach Deezer: ${deezer.failure() ?? "no result"}`);
    return { message: "Connected to Deezer" };
  },

  async page(input) {
    if (input.page !== "home") return null;
    const state = await loadState(input);
    const sections = [
      {
        type: "form",
        id: "start",
        title: "New session",
        actionId: "start",
        submitLabel: "Start",
        fields: [
          { key: "request", label: "Artist, genre or mood", type: "text", placeholder: "Leave empty for a surprise", maxLength: 80 },
          {
            key: "discovery",
            label: "New music",
            type: "select",
            options: [
              { value: "familiar", label: "A little" },
              { value: "balanced", label: "About half" },
              { value: "adventurous", label: "Nearly all" },
            ],
          },
        ],
        values: { discovery: state.discovery },
      },
    ];
    const files = (await spotifyFiles(spotifyFolder(input))).length;
    sections.push({
      type: "text",
      id: "taste",
      title: "Your Spotify history",
      body: files
        ? `${files} ${files === 1 ? "file" : "files"} found. DJ uses them with your plays in Aurral.`
        : `Not added, so DJ only knows your plays in Aurral. Put your Spotify files in /config/plugin-data/aurral-dj/spotify/${input.user.username} (see the README).`,
    });
    if (state.session) {
      sections.push({
        type: "links",
        id: "session",
        title: "Current session",
        items: state.session.blocks.map((block, index) => ({
          id: `block-${index}`,
          title: block.title,
          detail: `${block.detail} ${block.tracks.map((song) => song.artist).join(", ")}`.slice(0, 300),
          destination: { type: "playlist", playlistId: state.playlistId },
          ...(block.seed && {
            actions: [
              { id: "more", label: "More like this", payload: { id: block.seed.id, name: block.seed.name } },
              { id: "never", label: "Never this artist", payload: { name: block.seed.name } },
            ],
          }),
        })),
      });
    }
    if (state.blocked.length) {
      sections.push({
        type: "links",
        id: "blocked",
        title: "Artists you turned off",
        items: state.blocked.slice(0, 50).map((item) => ({
          id: norm(item.name),
          title: item.name,
          actions: [{ id: "allow", label: "Allow again", payload: { name: item.name } }],
        })),
      });
    }
    return {
      header: {
        title: "DJ",
        detail: "Short blocks of songs that fit together. Nothing is downloaded.",
        ...(state.playlistId && { destination: { type: "playlist", playlistId: state.playlistId } }),
      },
      sections,
    };
  },

  actions: {
    start: (input) =>
      runSession(input, {
        request: String(input.values?.request ?? "").trim(),
        discovery: input.values?.discovery,
      }),
    more: (input) =>
      runSession(input, {
        request: String(input.payload.name),
        seedId: { id: Number(input.payload.id), name: String(input.payload.name) },
      }),
    async never(input) {
      const state = await loadState(input);
      const name = String(input.payload.name);
      if (!state.blocked.some((item) => norm(item.name) === norm(name))) state.blocked.unshift({ name });
      await saveState(input, state);
      return { message: `DJ won't play ${name} from the next session on.`, refresh: "page" };
    },
    async allow(input) {
      const state = await loadState(input);
      const name = String(input.payload.name);
      state.blocked = state.blocked.filter((item) => norm(item.name) !== norm(name));
      await saveState(input, state);
      return { message: `${name} can play again.`, refresh: "page" };
    },
  },
};
