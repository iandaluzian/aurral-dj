// Le lecteur de l'auditeur : couper la lecture aléatoire, passer au bloc suivant. Rien d'autre.
import { playerState, sendPlayer } from "./aurral.js";
import { markJump } from "./listening.js";
import { loadState } from "./state.js";
import { songKey } from "./text.js";

const SHUFFLE_WAIT_MS = 300; // le lecteur remet la file dans l'ordre
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Combien de titres passer pour arriver au bloc suivant ?
 * @param {{ blocks: { tracks: { artist: string, title: string }[] }[] } | null} session
 * @param {{ artist: string, title: string } | null | undefined} track
 * @returns {number | "absent" | "last"}
 */
export function stepsToNext(session, track) {
  if (!track) return "absent";
  const key = songKey(track.artist, track.title);
  for (const [index, { tracks }] of (session?.blocks ?? []).entries()) {
    const at = tracks.findIndex((song) => songKey(song.artist, song.title) === key);
    if (at >= 0) return index === session.blocks.length - 1 ? "last" : tracks.length - at;
  }
  return "absent";
}

/**
 * Une lecture aléatoire laissée active mélangerait aussi la prochaine session. Sans lecteur, rien à faire.
 * @returns {Promise<boolean>} le lecteur joue-t-il en ce moment ?
 */
export async function shuffleOff(input) {
  try {
    const state = await playerState(input);
    if (state?.isShuffleEnabled) await sendPlayer(input, { type: "set_shuffle", enabled: false });
    return state?.status === "playing";
  } catch (error) {
    console.warn(error.message);
    return false;
  }
}

export async function nextBlock(input, { sleep = pause } = {}) {
  const [{ session }, player] = await Promise.all([loadState(input), playerState(input)]);
  const steps = stepsToNext(session, player?.track);
  if (steps === "absent") throw new Error("Start your DJ playlist first.");
  // « next » après le dernier titre reviendrait au premier
  if (steps === "last") return { message: "That was the last block. Start a new session." };
  if (player.isShuffleEnabled) {
    await sendPlayer(input, { type: "set_shuffle", enabled: false });
    await sleep(SHUFFLE_WAIT_MS);
  }
  for (let i = 0; i < steps; i += 1) {
    // À chaque commande : un lecteur lent laisse entendre plus de 2 s des titres traversés
    await markJump(input);
    await sendPlayer(input, { type: "next" });
  }
  const key = songKey(player.track.artist, player.track.title);
  const now = session.blocks.findIndex(({ tracks }) => tracks.some((song) => songKey(song.artist, song.title) === key));
  return { message: `Now playing: ${session.blocks[now + 1].title}.`, refresh: "page" };
}
