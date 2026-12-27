// Des événements du lecteur à : écouté en entier, extrait, ou passé. Aucun appel réseau.
import {
  AWAY_DAYS,
  BLOCKED_RUN,
  DAY,
  MEASURED_SONGS,
  PLAYS_KEPT,
  SKIP_DAYS,
  TIRED_SKIPS,
  VERSION,
  YOUTUBE_PAUSE_MS,
} from "./config.js";
import { forgetPlayable, savePlayable } from "./playability.js";
import { loadState, readObject, update, userFile } from "./state.js";
import { songKey } from "./text.js";

const JUMP_MS = 5000; // après « Next block », les titres traversés ne sont pas des passages
const RESTART_MS = 35_000; // aucun chargement ne dure autant : le titre est reparti du début
const SEEK_S = 2; // écart de position qu'Aurral considère comme un déplacement

/** @returns {import("./types.js").Listening} */
export const emptyListening = () => ({
  v: 1,
  current: null,
  jumpAt: null,
  shuffle: false,
  status: null,
  plays: [],
  skips: {},
});

/**
 * Classe l'écoute qui se termine. `followed` : le lecteur est passé au titre suivant de la session,
 * ou revenu au premier après le dernier. `next` : au titre suivant seulement, sinon l'auditeur a
 * choisi un autre titre, ce qui ne dit rien de celui qu'il quitte.
 * @returns {"full" | "clip" | "skip" | null}
 */
export function classify(current, { now, followed, next = followed, jumpAt = null }) {
  const seconds = current.heard / 1000;
  if (seconds < 2) return null;
  // `jumpAt` peut dépasser `now` de peu : la commande suivante est notée avant que l'événement soit traité
  if (jumpAt !== null && now - jumpAt <= JUMP_MS) return null;
  // Un titre de la bibliothèque est un fichier : jamais un extrait
  if (current.preview && current.expected >= 45) {
    const lasted = !current.seeked && seconds >= 28 && seconds <= 33 && followed;
    if (current.short || lasted) return "clip";
  }
  if (seconds >= 35) return "full";
  return next ? "skip" : null;
}

// Temps écouté : compté seulement quand le lecteur joue
function listen(current, event, now) {
  const elapsed = current.playing ? now - current.at : 0;
  let heard = elapsed;
  if (event) {
    const moved = (event.position - current.position) * 1000;
    // Lecture en boucle : la position repart de 0, où elle était déjà au premier événement
    const restarted = event.position < 1 && elapsed >= RESTART_MS;
    if (restarted || moved < -1000 || moved > elapsed + SEEK_S * 1000) current.seeked = true;
    // La position avance moins vite que l'horloge : le titre se chargeait encore
    else heard = Math.max(0, Math.min(elapsed, moved));
    current.position = event.position;
    current.playing = event.status === "playing";
  }
  current.heard += heard;
  current.at = now;
}

function finish(listening, { now, followed, next }) {
  const { current } = listening;
  if (!current) return;
  listen(current, null, now);
  const result = classify(current, { now, followed, next, jumpAt: listening.jumpAt });
  if (result)
    listening.plays = [...listening.plays, { k: current.k, at: now, r: result, v: VERSION }].slice(-PLAYS_KEPT);
  if (result === "skip") listening.skips[current.k] = now;
  listening.current = null;
}

/**
 * Applique un événement `playback.changed`. `keys` : titres de la session en cours, dans l'ordre.
 * Renvoie false si rien n'est à enregistrer.
 */
export function applyEvent(listening, event, { keys, now }) {
  const track = event.track ?? null;
  const key = track ? songKey(track.artist, track.title) : null;
  const inSession = key !== null && keys.has(key);
  const shuffle = track ? Boolean(event.isShuffleEnabled) : listening.shuffle;
  const changed = listening.shuffle !== shuffle || listening.status !== event.status;
  listening.shuffle = shuffle;
  listening.status = event.status;

  const { current } = listening;
  const active = event.status === "playing" || event.status === "paused";
  if (current && (current.k !== key || !active || !inSession)) {
    const order = [...keys];
    const at = order.indexOf(current.k);
    const next = at >= 0 && key !== null && order[at + 1] === key;
    const looped = at > 0 && at === order.length - 1 && order[0] === key;
    finish(listening, { now, followed: next || looped, next });
  }
  if (!inSession || !active) return Boolean(current) || changed;

  if (listening.current) {
    listen(listening.current, event, now);
    // La durée du premier événement est fausse : celle du titre précédent ou la durée attendue
    if (now - listening.current.start >= 2000 && event.duration > 0 && event.duration <= 31)
      listening.current.short = true;
  } else {
    listening.current = {
      k: key,
      start: now,
      at: now,
      heard: 0,
      position: event.position,
      playing: event.status === "playing",
      expected: (track.durationMs ?? 0) / 1000,
      preview: track.isPreview !== false,
      short: false,
      seeked: false,
    };
  }
  for (const [name, at] of Object.entries(listening.skips))
    if (now - at > SKIP_DAYS * DAY) delete listening.skips[name];
  return true;
}

const file = (input) => userFile(input, "listening.json");

/** @returns {Promise<import("./types.js").Listening>} */
export const loadListening = async (input) => ({ ...emptyListening(), ...(await readObject(file(input), {})) });

/** Reçoit un événement d'Aurral et met à jour le fichier de l'auditeur. */
export async function recordPlayback(input, now = Date.now()) {
  if (!input.user?.id) return;
  const { session } = await loadState(input);
  const keys = new Set(
    (session?.blocks ?? []).flatMap((block) => block.tracks.map((song) => songKey(song.artist, song.title))),
  );
  /** @type {string | null} */
  let clip = null;
  /** @type {{ k: string, at: number } | null} */
  let excused = null;
  await update(file(input), {}, (value) => {
    const listening = { ...emptyListening(), ...value };
    const last = listening.plays.at(-1);
    const changed = applyEvent(listening, input, { keys, now });
    const play = listening.plays.at(-1);
    if (play && play !== last) {
      const from = session?.blocks.find((block) => block.tracks.some((s) => songKey(s.artist, s.title) === play.k));
      if (from?.kind) play.b = from.kind;
    }
    // Deux extraits de suite : c'est YouTube qui refuse tout, pas ce titre qui manque
    const before = listening.plays.slice(0, -1).findLast((item) => item.r !== "skip");
    if (play && play !== last && play.r === "clip") {
      if (before?.r === "clip") excused = before;
      else clip = play.k;
    }
    return changed && listening;
  });
  // Pas disponible en entier : ne pas le reprendre tout de suite
  if (clip) await savePlayable(input, { [clip]: { v: "none", at: now, n: 1 } });
  if (excused) await forgetPlayable(input, excused.k, excused.at);
}

/** Note l'appui sur « Next block » : les titres traversés ne comptent pas comme passés. */
export const markJump = (input, now = Date.now()) =>
  update(file(input), {}, (value) => ({ ...emptyListening(), ...value, jumpAt: now }));

/**
 * Titres à laisser de côté : passés, ou d'un bloc marqué « Bad mix », depuis moins de 60 jours.
 * `liked` : un titre bien connu, qu'un seul passage n'écarte pas.
 * @param {any} listening
 * @param {any[]} [misfits]
 * @param {{ now?: number, liked?: (key: string) => boolean }} [options]
 * @returns {Set<string>}
 */
export function awaySongs(listening, misfits = [], { now = Date.now(), liked = (_key) => false } = {}) {
  const recent = (at) => now - at < AWAY_DAYS * DAY;
  const skips = (key) =>
    listening.plays.filter((play) => play.k === key && play.r === "skip" && recent(play.at)).length;
  return new Set([
    ...Object.entries(listening.skips)
      .filter(([key, at]) => recent(at) && (!liked(key) || skips(key) > 1))
      .map(([key]) => key),
    ...misfits
      .filter(({ at }) => recent(at))
      .flatMap(({ songs }) => songs.map((song) => songKey(song.artist, song.title))),
  ]);
}

/**
 * Artistes (forme `norm`) dont plusieurs titres ont été passés et aucun écouté en entier.
 * @returns {Set<string>}
 */
export function tiredArtists(listening, now = Date.now()) {
  const artistOf = (key) => key.slice(0, key.indexOf("|"));
  const skipped = new Map();
  for (const [key, at] of Object.entries(listening.skips))
    if (now - at < SKIP_DAYS * DAY) skipped.set(artistOf(key), (skipped.get(artistOf(key)) ?? 0) + 1);
  const finished = new Set(listening.plays.filter((play) => play.r === "full").map((play) => artistOf(play.k)));
  return new Set([...skipped].filter(([name, n]) => n >= TIRED_SKIPS && !finished.has(name)).map(([name]) => name));
}

/** Les derniers titres sont-ils tous passés en extrait, il y a peu ? YouTube refuse sans doute tout. */
export function clipsNow(listening, now = Date.now()) {
  const last = listening.plays.filter((play) => play.r !== "skip").slice(-BLOCKED_RUN);
  return (
    last.length === BLOCKED_RUN &&
    last.every((play) => play.r === "clip") &&
    now - (last.at(-1)?.at ?? 0) < YOUTUBE_PAUSE_MS
  );
}

/** Derniers titres classés pour la version installée. */
export function fullRate(listening, version = VERSION) {
  const songs = listening.plays.filter((play) => play.v === version && play.r !== "skip").slice(-MEASURED_SONGS);
  // Extraits d'une longue série : un blocage de YouTube, à distinguer des titres introuvables
  let blocked = 0;
  let run = 0;
  for (const play of [...songs, null]) {
    if (play?.r === "clip") run += 1;
    else {
      if (run >= BLOCKED_RUN) blocked += run;
      run = 0;
    }
  }
  return { songs: songs.length, full: songs.filter((play) => play.r === "full").length, blocked };
}

/**
 * Pour comparer deux versions : par sorte de bloc, titres écoutés en entier, passés et en extrait.
 * @returns {Record<string, [number, number, number]>}
 */
export function kindRates(listening, version = VERSION) {
  const rates = {};
  for (const play of listening.plays.filter((item) => item.v === version && item.b)) {
    rates[play.b] ??= [0, 0, 0];
    rates[play.b][["full", "skip", "clip"].indexOf(play.r)] += 1;
  }
  return rates;
}

export const saveCheck = (input, check) =>
  update(file(input), {}, (value) => ({ ...emptyListening(), ...value, check }));
