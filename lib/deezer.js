// Client Deezer (public, sans compte) : rythme, cache et appels.
import {
  BALLAD_LISTS,
  BALLAD_SEARCHES,
  CACHE_DAYS,
  DAY,
  DEEZER_CALLS,
  DEEZER_DOWN_FAILURES,
  DEEZER_DOWN_MS,
  DEEZER_WINDOW_MS,
  LIST_SONGS_KEPT,
  LISTS_READ,
  LISTS_SEEN,
  LISTS_WANTED,
  THEME_ARTISTS,
  THEME_LISTS,
} from "./config.js";
import {
  CHRISTMAS,
  composedBy,
  composerId,
  deezerName,
  looseName,
  nonLatin,
  norm,
  SHORT_SONG_SECONDS,
  songKey,
  usable,
} from "./text.js";

// Réponses définitives : playlist privée (200) ou supprimée (800). Réessayer ne donnerait rien
const NOTHING = [200, 800];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Playlists publiques à lire : de taille normale, une par compte.
 * @param {any[]} found
 */
export function eligibleLists(found) {
  const owners = new Set();
  return found
    .filter((list) => {
      const owner = list.user?.id;
      if (list.nb_tracks < 15 || list.nb_tracks > 300 || owners.has(owner)) return false;
      if (owner !== undefined) owners.add(owner);
      return true;
    })
    .slice(0, LISTS_SEEN);
}

/** Une playlist parle-t-elle de cet artiste sans être à lui, ni à une usine à reprises ? */
export function aboutArtist(tracks, seedId, seedName = "") {
  const counts = new Map();
  // Les œuvres d'un compositeur sont aux noms de leurs interprètes
  for (const { artistId, title } of tracks) {
    const id = composedBy(title, seedName) ? seedId : artistId;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const own = counts.get(seedId) ?? 0;
  counts.delete(seedId);
  return (
    own >= 1 &&
    own <= tracks.length * 0.5 &&
    counts.size + 1 >= 6 &&
    Math.max(0, ...counts.values()) <= tracks.length * 0.34
  );
}

/** Année la plus ancienne entre la sortie (souvent une réédition) et le code ISRC. */
export function yearOf({ release_date: release, isrc }) {
  const released = Number(String(release ?? "").slice(0, 4)) || null;
  const digits = /^[A-Z]{2}[A-Z0-9]{3}(\d{2})/i.exec(isrc ?? "")?.[1];
  const recorded = digits ? Number(digits) + (Number(digits) >= 28 ? 1900 : 2000) : null;
  return released && recorded ? Math.min(released, recorded) : (released ?? recorded);
}

/** Une fiche (titre, artiste), ou une liste sans ligne vide ; toute autre réponse vaut une panne. */
function readable(response, route, body) {
  if (body?.error || !response.ok) return body ?? {};
  if (/^\/(track|artist)\/\d+$/.test(route) ? body?.id : Array.isArray(body?.data))
    return body.data ? { ...body, data: body.data.filter((row) => row && typeof row === "object") } : body;
  throw new SyntaxError(`réponse illisible : ${route}`);
}

/** Volume moyen du titre, en dB : il tient lieu d'énergie. Null s'il est absent ou absurde. */
export const gainOf = ({ gain }) => (typeof gain === "number" && gain !== 0 && gain <= -4 ? gain : null);

// Une seule cadence pour tout le plugin : une session et la préparation de la suivante la partagent
/** @type {number[]} */
const starts = [];
let line = Promise.resolve();
// Un appel dont personne n'attend plus la réponse rend sa place : il retarderait la session suivante
function slot(unwanted = () => false) {
  line = line.then(async () => {
    if (unwanted()) return;
    const oldest = starts.length >= DEEZER_CALLS ? starts[starts.length - DEEZER_CALLS] : 0;
    const wait = oldest + DEEZER_WINDOW_MS - Date.now();
    if (wait > 0) await pause(wait);
    if (unwanted()) return;
    starts.push(Date.now());
    if (starts.length > DEEZER_CALLS) starts.shift();
  });
  return line;
}

/**
 * Playlists à lire pour une demande libre. Deezer donne d'abord 20 playlists d'inconnus qui portent ce nom
 * exact, puis celles de ses rédacteurs : ce sont elles qui connaissent le genre. `chosen` : combien, en tête.
 */
export function themeLists(found, text) {
  // Mots entiers : « dub » n'est pas « Dubstep », mais « kpop » est « K-Pop »
  const wordsOf = (value) =>
    String(value ?? "")
      .split(/[\s-]+/)
      .map(norm)
      .filter(Boolean);
  const words = wordsOf(text);
  const names = (title) => {
    const own = wordsOf(title);
    const joined = own.flatMap((_, i) => own.slice(i).map((_word, n) => own.slice(i, i + n + 1).join("")));
    return words.every((word) => own.includes(word)) || joined.includes(words.join(""));
  };
  const fits = found.filter(
    ({ title, nb_tracks: size }) => size >= 15 && size <= 400 && (CHRISTMAS.test(text) || !CHRISTMAS.test(title ?? "")),
  );
  const official = ({ user, title }) => /deezer.*editor/i.test(user?.name ?? "") && names(title);
  // « Essentials » et « Hits » avant les nouveautés et les variantes
  const basic = ({ title }) => (/essentials|classics|hits/i.test(title) ? 1 : 0);
  const editors = fits
    .filter(official)
    .sort((a, b) => basic(b) - basic(a))
    .slice(0, THEME_LISTS);
  const people = new Map();
  for (const list of fits.filter((item) => !/deezer.*editor/i.test(item.user?.name ?? "")))
    if (!people.has(list.user?.id ?? list.id)) people.set(list.user?.id ?? list.id, list);
  return { lists: [...editors, ...[...people.values()].slice(0, THEME_LISTS)], chosen: editors.length };
}

/**
 * @param {any} [options] `christmas` : garder les chansons de Noël, si la demande en parle.
 * `cancelled()` : vrai quand il ne faut plus rien demander
 */
export function createDeezer({
  fetchImpl = fetch,
  cache = {},
  now = Date.now,
  christmas = false,
  cancelled = () => false,
} = {}) {
  const loading = new Map();
  const slow = { read: null, counts: new Map() }; // les ballades du cache, prêtes à consulter
  let lastError = null;
  let answered = false;
  let failures = 0;
  let calls = 0;
  let failedInRow = 0;
  let lost = 0; // appels abandonnés : leur réponse vide ne veut pas dire « rien trouvé »
  let lastAnswer = 0;
  const down = () => answered && failedInRow >= DEEZER_DOWN_FAILURES && Date.now() - lastAnswer > DEEZER_DOWN_MS;
  async function call(route, params = {}) {
    const url = new URL(`https://api.deezer.com${route}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (cancelled() || down()) return [];
      await slot(cancelled);
      if (cancelled()) return [];
      // Deezer injoignable : arrêter tout de suite
      if (!answered && failures >= 4) throw new Error(`Couldn't reach Deezer: ${lastError}`);
      if (down()) return [];
      calls += 1;
      let lastTimedOut = false;
      try {
        const response = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
        const body = readable(response, route, await response.json());
        if (response.ok && (!body.error || NOTHING.includes(body.error.code))) {
          answered = true;
          failedInRow = 0;
          lastAnswer = Date.now();
          return body.error ? [] : (body.data ?? body);
        }
        lastError = body.error?.message ?? `HTTP ${response.status}`;
        if (body.error?.code === 4) await pause(2000); // trop d'appels
      } catch (error) {
        lastError =
          error.name === "TimeoutError"
            ? "no answer in 8 seconds"
            : error instanceof SyntaxError
              ? "it sent something unreadable"
              : error.message;
        lastTimedOut = error.name === "TimeoutError";
      }
      // Un silence de 8 s en dit autant que deux refus
      failures += lastTimedOut ? 2 : 1;
      failedInRow += 1;
      await pause(700);
    }
    lost += 1;
    return [];
  }
  async function cached(key, load, days = CACHE_DAYS) {
    const hit = cache[key];
    if (hit && now() - hit.at < days * DAY) return hit.value;
    // Demandé deux fois en même temps : un seul appel
    if (!loading.has(key)) {
      const before = lost;
      loading.set(
        key,
        load()
          .then((value) => {
            // Interrompu, ou un appel perdu : la réponse est peut-être partielle, elle ne se garde pas 14 jours
            const whole = !cancelled() && !down() && lost === before;
            if (whole && (Array.isArray(value) ? value.length : value)) cache[key] = { at: now(), value };
            return value;
          })
          .finally(() => loading.delete(key)),
      );
    }
    return loading.get(key);
  }
  const slim = (track) => ({
    id: track.id,
    title: track.title,
    artist: track.artist?.name,
    artistId: track.artist?.id,
    album: track.album?.title,
    seconds: track.duration,
    rank: track.rank ?? 0,
    ...(track.isrc && { isrc: track.isrc }), // présent dans les playlists et les recherches
  });
  // Un identifiant négatif est un fichier envoyé par un particulier : ni fiche, ni vrai nom
  const kept = (songs, minimum) => songs.filter((song) => song.id > 0 && usable(song, { minimum, christmas }));

  return {
    cache,
    calls: () => calls,
    lost: () => lost,
    // Pourquoi Deezer manque, s'il n'a jamais répondu ou ne répond plus : message clair plutôt qu'une session vide
    failure: () => (answered && failedInRow < 2 ? null : lastError),
    // Retrouve l'artiste Deezer, même si l'historique l'écrit en japonais
    artist: (asked, sampleTitle) => {
      const id = composerId(asked);
      if (id)
        return cached(`composer:${id}`, async () => {
          const found = await call(`/artist/${id}`);
          // `sure` : bien un artiste, même peu suivi
          return found.id && { id, name: found.name, fans: found.nb_fan, sure: true };
        });
      const name = deezerName(asked);
      return cached(`artist:${norm(name)}`, async () => {
        const found = await call("/search/artist", { q: name, limit: 6 });
        const same = found.filter((item) => norm(item.name) === norm(name));
        const exact = same.length ? same : found.filter((item) => looseName(item.name) === looseName(name));
        let best = exact.sort((a, b) => b.nb_fan - a.nb_fan)[0] ?? null;
        // Noms non latins : la fiche romanisée, bien plus suivie, vient juste après
        if (nonLatin(name)) {
          const romanised = found.slice(0, 2).find((item) => !nonLatin(item.name));
          if (romanised && romanised.nb_fan >= 2 * (best?.nb_fan ?? 0)) best = romanised;
        }
        // Homonymes et petits comptes : un titre écouté doit confirmer l'artiste
        if (sampleTitle && best && !nonLatin(name) && (exact.length > 1 || best.nb_fan < 2000)) {
          const songs = await call("/search", { q: `${name} ${sampleTitle}`, limit: 8 });
          const confirmed = songs.find((song) => looseName(song.artist?.name) === looseName(name));
          if (confirmed) best = { id: confirmed.artist.id, name: confirmed.artist.name, nb_fan: best.nb_fan };
          else if (exact.length > 1) best = null;
        }
        return best && { id: best.id, name: best.name, fans: best.nb_fan };
      });
    },
    related: (id) =>
      cached(`related:${id}`, async () =>
        (await call(`/artist/${id}/related`, { limit: 25 })).map(({ id: relatedId, name, nb_fan }) => ({
          id: relatedId,
          name,
          fans: nb_fan,
        })),
      ),
    // Le cache garde la réponse entière : les filtres peuvent changer d'une version à l'autre.
    // Son nom n'est plus `top:`, que la 0.3.1 relit sans filtrer
    async top(id) {
      const songs = await cached(`songs:${id}`, async () => (await call(`/artist/${id}/top`, { limit: 50 })).map(slim));
      const long = kept(songs);
      return long.length < 5 ? kept(songs, SHORT_SONG_SECONDS) : long;
    },
    /** Titres connus d'un artiste avec leur code ISRC, que `top` ne donne pas : un seul appel pour lire leur énergie.
     * Le filtre `artist:` seul ne marche plus chez Deezer : on cherche le nom, puis on trie. */
    async known({ id, name }) {
      const songs = await cached(`known:${id}`, async () => (await call("/search", { q: name, limit: 25 })).map(slim));
      return kept(songs.filter((song) => song.artistId === id));
    },
    // Change à chaque appel : jamais mis en cache
    // Deux tirages par artiste (`turn`), gardés un jour : la session préparée d'avance retrouve les siens
    radio: async (id, turn = 0) =>
      kept(
        await cached(
          `radio:${id}:${turn}`,
          async () => (await call(`/artist/${id}/radio`, { limit: 40 })).map(slim),
          1,
        ),
      ),
    /**
     * Ce que les playlists publiques mettent à côté d'un artiste. `keep(numéro)` sert à l'évaluation,
     * qui cache une partie des playlists au plugin pour pouvoir le juger.
     * @returns {Promise<{ lists: number, songs: any[], artists: Record<string, number> }>}
     */
    async lists(seed, { keep = (_number) => true } = {}) {
      const found = await cached(`beside:${seed.id}`, async () => {
        const eligible = eligibleLists(await call("/search/playlist", { q: seed.name, limit: 50 })).filter((_, i) =>
          keep(i),
        );
        const about = [];
        let empty = !eligible.length;
        for (let i = 0; i < eligible.length && about.length < LISTS_WANTED; i += LISTS_READ) {
          const contents = await Promise.all(
            eligible
              .slice(i, i + LISTS_READ)
              .map(async (list) =>
                (await call(`/playlist/${list.id}/tracks`, { limit: 100 })).map(slim).filter((song) => song.artistId),
              ),
          );
          empty ||= contents.some((tracks) => !tracks.length);
          about.push(...contents.filter((tracks) => aboutArtist(tracks, seed.id, seed.name)));
        }
        const songs = new Map();
        const artists = {};
        for (const [number, tracks] of about.entries()) {
          for (const id of new Set(tracks.map((song) => song.artistId))) artists[id] = (artists[id] ?? 0) + 1;
          const seen = new Set();
          for (const song of tracks) {
            const key = songKey(song.artist, song.title);
            if (seen.has(key) || !usable(song, { minimum: SHORT_SONG_SECONDS, christmas: true })) continue;
            seen.add(key);
            const entry = songs.get(key) ?? { ...song, n: 0, in: [] };
            entry.n += 1;
            entry.in.push(number); // lesquelles : deux titres vont ensemble s'ils partagent une playlist
            songs.set(key, entry);
          }
        }
        // Rien trouvé après une réponse vide : ne pas le retenir, c'est peut-être une panne
        return (
          (about.length || !empty) && {
            lists: about.length,
            songs: [...songs.values()].sort((a, b) => b.n - a.n || b.rank - a.rank).slice(0, LIST_SONGS_KEPT),
            artists,
          }
        );
      });
      return found ? { ...found, songs: kept(found.songs) } : { lists: 0, songs: [], artists: {} };
    },
    /** Un titre précis, ou null s'il n'existe pas sous ce nom. */
    async find(artist, title) {
      const quote = (text) => `"${text.replaceAll('"', "")}"`;
      const found = await cached(`song:${songKey(artist, title)}`, async () => {
        const songs = await call("/search", { q: `artist:${quote(artist)} track:${quote(title)}`, limit: 5 });
        return songs.map(slim).find((song) => songKey(song.artist, song.title) === songKey(artist, title));
      });
      return found && kept([found]).length ? found : null;
    },
    /** Énergie, année et tempo d'un titre (`bpm` vaut 0 quand Deezer ne le connaît pas). */
    async track(id) {
      const found = await cached(`card:${id}`, async () => {
        const body = await call(`/track/${id}`);
        return (
          body.id && { gain: gainOf(body), year: yearOf(body), bpm: Number(body.bpm) || 0, isrc: body.isrc ?? null }
        );
      });
      return found || { gain: null, year: null, bpm: 0, isrc: null };
    },
    /**
     * Les ballades de rock que ReccoBeats prend pour des titres rapides (« Black Hole Sun », « Crazy »), et combien
     * d'inconnus les rangent dans une playlist de ballades. Une seule liste se trompe trop souvent.
     */
    ballads: () =>
      cached("ballads", async () => {
        const found = await Promise.all(BALLAD_SEARCHES.map((q) => call("/search/playlist", { q, limit: 50 })));
        const owners = new Map();
        for (const lists of found) {
          const named = lists.filter(({ title }) => /bal+ad|slow/i.test(title ?? ""));
          for (const list of eligibleLists(named).slice(0, BALLAD_LISTS)) owners.set(list.user?.id ?? list.id, list.id);
        }
        const counts = new Map();
        const contents = [...owners.values()].map((id) => call(`/playlist/${id}/tracks`, { limit: 100 }));
        for (const tracks of await Promise.all(contents))
          for (const key of new Set(tracks.map((track) => songKey(track.artist?.name, track.title))))
            counts.set(key, (counts.get(key) ?? 0) + 1);
        return [...counts].filter(([, n]) => n > 1);
      }),
    /** Combien de playlists de ballades ? Lu en cache : jamais attendu pendant qu'une session se construit. */
    balladLists(song) {
      const read = cache.ballads?.value;
      if (slow.read !== read) {
        const pairs = (Array.isArray(read) ? read : []).filter(Array.isArray);
        Object.assign(slow, { read, counts: new Map(/** @type {any} */ (pairs)) });
      }
      return slow.counts.get(songKey(song.artist, song.title)) ?? 0;
    },
    // Demande libre (« bossa nova ») : les titres de playlists publiques, et dans lesquelles (`lists`)
    async theme(text) {
      const { lists, chosen } = themeLists(await call("/search/playlist", { q: text, limit: 50 }), text);
      const contents = await Promise.all(lists.map((list) => call(`/playlist/${list.id}/tracks`, { limit: 100 })));
      const songs = new Map();
      for (const [number, tracks] of contents.entries()) {
        for (const track of kept(tracks.map(slim))) {
          const key = songKey(track.artist, track.title);
          const entry = songs.get(key) ?? { ...track, lists: [] };
          if (!entry.lists.includes(number)) entry.lists.push(number);
          songs.set(key, entry);
        }
      }
      const all = [...songs.values()].sort((a, b) => b.lists.length - a.lists.length || b.rank - a.rank);
      // Les titres des rédacteurs, sinon aussi ceux vus chez plusieurs inconnus, sinon tous : ce qu'un seul
      // inconnu range sous ce nom ne dit rien du genre
      const enough = (songs) => new Set(songs.map((song) => song.artistId)).size >= THEME_ARTISTS;
      const picked = all.filter((song) => song.lists.some((number) => number < chosen));
      if (enough(picked)) return picked;
      const shared = all.filter((song) => song.lists.length > 1 || picked.includes(song));
      return enough(shared) ? shared : all;
    },
  };
}
