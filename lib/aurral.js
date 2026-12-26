// Seul fichier qui appelle Aurral, avec le jeton de l'auditeur (jamais journalisé).
import { CHECK_TIMEOUT_MS, LIBRARY_ARTISTS, PLAYLIST_WAIT_MS } from "./config.js";
import { norm, songKey } from "./text.js";

async function aurral({ userApi }, route, options = {}) {
  const response = await fetch(`${userApi.url}${route}`, {
    ...options,
    headers: { "X-Api-Key": userApi.key, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(15_000),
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
  });
  if (response.ok) return;
  await response.body?.cancel();
  if (response.status === 403)
    throw new Error("DJ isn't allowed to control the player. Turn it on in Settings > Plugins > DJ.");
  throw new Error("Aurral's player didn't answer. Open it, press play and try again.");
}

export async function playEvents(input) {
  const { body } = await aurral(input, "/play-events?limit=500");
  return body?.events ?? [];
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
    body: JSON.stringify({ name, description, tracks, downloadMissing: false }),
  });
  if (!body?.playlistId) throw new Error(`Aurral couldn't create the playlist (${status})`);
  return body.playlistId;
}

// La création passe par une file d'attente : attendre que la playlist existe
export async function waitForPlaylist(input, playlistId) {
  const limit = Date.now() + PLAYLIST_WAIT_MS;
  while (Date.now() < limit) {
    const { status } = await aurral(input, `/playlists/jobs/${playlistId}?limit=1`);
    if (status === 200) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

// Sans deleteTracks, aucun fichier n'est supprimé
export const deletePlaylist = (input, playlistId) =>
  aurral(input, `/playlists/static-playlists/${playlistId}`, { method: "DELETE" }).catch((error) =>
    console.warn(error.message),
  );

/**
 * Demande à Aurral si le titre entier est disponible. Même titre, même album et même durée
 * que ce que le lecteur enverra : c'est la condition pour retrouver la même réponse.
 */
export async function askPreview({ userApi }, { artist, title, album, seconds }) {
  const query = new URLSearchParams({ artistName: artist, trackName: title, prepare: "buffer" });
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
