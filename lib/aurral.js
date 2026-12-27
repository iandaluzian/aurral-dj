// Seul fichier qui appelle Aurral, avec le jeton de l'auditeur (jamais journalisé).
import {
  AFTER_TIMEOUT_MS,
  CHECK_TIMEOUT_MS,
  CREATE_TIMEOUT_MS,
  LIBRARY_ARTISTS,
  PLAYLIST_WAIT_MS,
  PLAYS_PAGE,
  PLAYS_PAGES,
  READ_TIMEOUT_MS,
} from "./config.js";
import { norm, songKey } from "./text.js";

export const PLAYLIST_NAME = "DJ";

/**
 * @param {any} input
 * @param {string} route
 * @param {RequestInit & { timeout?: number }} [options]
 */
async function aurral({ userApi }, route, { timeout = READ_TIMEOUT_MS, ...options } = {}) {
  const response = await fetch(`${userApi.url}${route}`, {
    ...options,
    headers: { "X-Api-Key": userApi.key, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeout),
  }).catch((error) => {
    throw error.name === "TimeoutError" ? new Error(`Aurral didn't answer in ${timeout / 1000} s. Try again.`) : error;
  });
  if (!response.ok && response.status !== 404)
    throw new Error(`Aurral answered ${response.status} on ${route.split("?")[0]}`);
  return { status: response.status, body: await response.json().catch(() => null) };
}

/** État du lecteur, ou null si aucun n'est ouvert. */
export const playerState = async (input) => (await aurral(input, "/player/state")).body?.state ?? null;

/** Une commande au lecteur actif. */
export async function sendPlayer({ userApi }, command) {
  const response = await fetch(`${userApi.url}/player/commands`, {
    method: "POST",
    headers: { "X-Api-Key": userApi.key, "Content-Type": "application/json" },
    body: JSON.stringify({ command }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (response?.ok) return;
  await response?.body?.cancel();
  if (response?.status === 403)
    throw new Error("DJ isn't allowed to control the player. Turn it on in Settings > Plugins > DJ.");
  throw new Error("Aurral's player didn't answer. Open it, press play and try again.");
}

/** Les écoutes d'Aurral, la plus récente d'abord. Il en donne 100 à la fois au plus. */
export async function playEvents(input) {
  const page = async (number, options = {}) =>
    (await aurral(input, `/play-events?limit=${PLAYS_PAGE}&offset=${number * PLAYS_PAGE}`, options)).body?.events ?? [];
  const events = await page(0, { timeout: 15_000 });
  for (let first = 1; events.length === first * PLAYS_PAGE && first < PLAYS_PAGES; first += 4) {
    const more = await Promise.all([0, 1, 2, 3].map((index) => page(first + index).catch(() => [])));
    // Une page perdue : les écoutes déjà lues, les plus récentes, suffisent
    events.push(...more.flat());
    if (more.some((list) => list.length < PLAYS_PAGE)) break;
  }
  // Un titre joué entre deux pages décale la suite : la même écoute peut revenir
  return [...new Map(events.map((event, index) => [event.id ?? `n${index}`, event])).values()];
}

/** Titres marqués « Exclude from taste profile » dans Aurral. Une version qui ne connaît pas cette route : aucun. */
export async function excludedSongs(input) {
  try {
    const { body } = await aurral(input, "/play-events/taste-exclusions");
    return new Set(
      (Array.isArray(body) ? body : []).flatMap((key) => {
        if (!String(key).startsWith("track:")) return [];
        const [artist, title] = JSON.parse(key.slice("track:".length));
        return artist && title ? [songKey(artist, title)] : [];
      }),
    );
  } catch (error) {
    console.warn(error.message);
    return new Set();
  }
}

/**
 * Titres de la bibliothèque : la liste des artistes une fois, puis les titres de quelques-uns.
 * Une erreur donne une bibliothèque vide : la session se fait quand même.
 */
export async function openLibrary(input, { limit = LIBRARY_ARTISTS } = {}) {
  const ids = new Map();
  const songs = new Set();
  let left = limit;
  try {
    const { body } = await aurral(input, "/library/artists");
    for (const artist of Array.isArray(body) ? body : []) ids.set(norm(artist.artistName), artist.id);
  } catch (error) {
    console.warn(error.message);
  }
  return {
    /** Lit les titres d'au plus `count` de ces artistes, dans l'ordre donné. */
    async load(names, count = limit) {
      const wanted = [];
      for (const name of names) {
        const key = norm(name);
        if (wanted.length >= Math.min(count, left)) break;
        if (!ids.has(key)) continue;
        wanted.push({ name, id: ids.get(key) });
        ids.delete(key);
      }
      left -= wanted.length;
      await Promise.all(
        wanted.map(async ({ name, id }) => {
          try {
            // Cette route ne fait que lire
            const { body } = await aurral(input, "/library/tracks/queue", {
              method: "POST",
              body: JSON.stringify({ artistId: id, limit: 100 }),
            });
            for (const track of body?.tracks ?? []) songs.add(songKey(name, track.title));
          } catch (error) {
            console.warn(error.message);
          }
        }),
      );
    },
    has: (song) => songs.has(songKey(song.artist, song.title)),
  };
}

// Seule fonction qui crée une playlist : jamais de téléchargement
export async function createPlaylist(input, { name, description, tracks }) {
  const { body, status } = await aurral(input, "/playlists/static-playlists", {
    method: "POST",
    timeout: CREATE_TIMEOUT_MS,
    body: JSON.stringify({ name, description, tracks, downloadMissing: false }),
  });
  if (!body?.playlistId) throw new Error(`Aurral couldn't create the playlist (${status})`);
  return body.playlistId;
}

// La création passe par une file d'attente : attendre que la playlist existe. Une erreur ici ne dit rien
// de la playlist, déjà acceptée : la session serait perdue pour l'auditeur, et la playlist oubliée
export async function waitForPlaylist(input, playlistId) {
  const limit = Date.now() + PLAYLIST_WAIT_MS;
  while (Date.now() < limit) {
    const answer = await aurral(input, `/playlists/jobs/${playlistId}?limit=1`, { timeout: AFTER_TIMEOUT_MS }).catch(
      (error) => {
        console.warn(error.message);
        return null;
      },
    );
    if (answer?.status === 200) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/**
 * Supprime la session précédente, sauf si l'auditeur l'a gardée : renommée ou partagée.
 * Dans le doute, elle reste. Sans deleteTracks, aucun fichier n'est supprimé.
 */
export async function deletePlaylist(input, playlistId) {
  const limit = { timeout: AFTER_TIMEOUT_MS / 2 };
  try {
    const { body } = await aurral(input, "/playlists/status", limit);
    const playlist = body?.staticPlaylists?.find((item) => item.id === playlistId);
    if (!playlist || playlist.name !== PLAYLIST_NAME || playlist.memberUserIds?.length) return;
    await aurral(input, `/playlists/static-playlists/${playlistId}`, { method: "DELETE", ...limit });
  } catch (error) {
    console.warn(error.message);
  }
}

/**
 * Demande à Aurral si le titre entier est disponible. Même titre, même album et même durée
 * que ce que le lecteur enverra : c'est la condition pour retrouver la même réponse.
 */
export async function askPreview({ userApi }, { artist, title, album, seconds }, prepare = "resolve") {
  const query = new URLSearchParams({ artistName: artist, trackName: title, prepare });
  if (album) query.set("albumName", album);
  if (seconds) query.set("durationMs", String(seconds * 1000));
  const began = performance.now();
  try {
    const response = await fetch(`${userApi.url}/previews?${query}`, {
      headers: { "X-Api-Key": userApi.key },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return { status: response.status, ms: performance.now() - began };
  } catch (error) {
    return { status: 0, ms: performance.now() - began, timedOut: error.name === "TimeoutError" };
  }
}
