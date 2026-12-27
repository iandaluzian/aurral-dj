// Les sessions passées, et un bloc gardé comme playlist normale. Rien n'est jamais téléchargé.
import { createPlaylist, waitForPlaylist } from "./aurral.js";
import { HISTORY_KEPT } from "./config.js";
import { loadState, readObject, update, userFile } from "./state.js";

/** @import { Session } from "./types.js" */

const file = (input) => userFile(input, "history.json");
const isSession = (session) => Number.isFinite(session?.at) && Array.isArray(session.blocks);

/** Les sessions, la plus récente d'abord. @returns {Promise<Session[]>} */
export async function loadHistory(input) {
  const { sessions } = await readObject(file(input), {});
  const { session } = await loadState(input);
  const known = Array.isArray(sessions) ? sessions.filter(isSession) : [];
  // Session faite avant cette version : elle n'est que dans state.json
  return session && !known.some(({ at }) => at === session.at) ? [session, ...known].slice(0, HISTORY_KEPT) : known;
}

/** Ajoute des sessions, la plus récente d'abord. */
export const keepSessions = (input, added) =>
  update(file(input), {}, ({ sessions }) => {
    const all = [...added.filter(isSession), ...(Array.isArray(sessions) ? sessions.filter(isSession) : [])];
    return { v: 1, sessions: [...new Map(all.map((item) => [item.at, item])).values()].slice(0, HISTORY_KEPT) };
  });

/** Crée une playlist avec ce bloc. Toujours une nouvelle : ajouter à une playlist lancerait des téléchargements. */
export async function saveBlock(input, { at, block: index }) {
  const session = (await loadHistory(input)).find((item) => item.at === Number(at));
  const block = session?.blocks[Number(index)];
  if (!block) throw new Error("That block is too old. Reload the page.");
  const playlistId = await createPlaylist(input, {
    name: block.title.slice(0, 100),
    description: `Saved from DJ, ${new Date(session.at).toISOString().slice(0, 10)}. ${block.detail}`.slice(0, 280),
    tracks: block.tracks.map((song) => ({
      artistName: song.artist,
      trackName: song.title,
      ...(song.album && { albumName: song.album }),
      ...(song.ms && { durationMs: song.ms }),
    })),
  });
  await waitForPlaylist(input, playlistId);
  await keepSessions(input, [
    { ...session, blocks: session.blocks.map((item) => (item === block ? { ...item, saved: true } : item)) },
  ]);
  return { title: block.title, playlistId };
}
