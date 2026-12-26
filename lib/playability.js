// Le titre entier est-il disponible ? Une recherche, sa lecture, la mémoire des réponses et le diagnostic.
import path from "node:path";
import {
  CHECK_CAREFUL_MS,
  CHECK_GAP_MS,
  CHECK_MAX,
  CHECK_PARALLEL,
  DAY,
  DIAGNOSIS_BUDGET_MS,
  FULL_DAYS,
  INSTANT_MS,
  NONE_DAYS,
  NONE_STOP,
  PLAYABLE_KEPT,
  REFUSED_STOP,
  REFUSED_WAIT_MS,
  SLOW_MS,
  SLOW_WAIT_MS,
  STALL_STOP,
  YOUTUBE_PAUSE_MS,
} from "./config.js";
import { readObject, update } from "./state.js";
import { songKey } from "./text.js";

/** @import { Playable } from "./types.js" */

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Aurral ne donne pas la raison d'un 404 : sa durée la trahit.
 * @returns {"full" | "none" | "slow" | "refused" | "unknown"}
 */
export function readAnswer({ status, ms, timedOut = false }) {
  if (timedOut) return "slow";
  if (status === 204) return "full";
  if (status !== 404) return "unknown";
  if (ms < INSTANT_MS) return "refused";
  return ms > SLOW_MS ? "slow" : "none";
}

/** Une recherche. `ask(song)` renvoie `{ status, ms, timedOut }`. */
export async function lookup(ask, song) {
  const answer = await ask(song);
  return { verdict: readAnswer(answer), ms: answer.ms };
}

/** Ce que la mémoire dit d'un titre, ou null s'il faut chercher. */
export function remembered(entry, now) {
  if (!entry) return null;
  const days = entry.v === "full" ? FULL_DAYS : NONE_DAYS[Math.min(entry.n, NONE_DAYS.length) - 1];
  return now - entry.at < days * DAY ? entry.v : null;
}

/**
 * Vérifie les titres d'une session : mémoire d'abord, puis Aurral, au rythme qu'il supporte.
 * `check(song)` ne lève jamais d'erreur et renvoie `library`, `full`, `none` ou `unknown`.
 * @param {object} options
 * @param {(song: any) => Promise<{ status: number, ms: number, timedOut?: boolean }>} options.ask
 * @param {Record<string, Playable>} [options.memory]
 * @param {(song: any) => boolean} [options.isLibrary]
 * @param {boolean} [options.playing] Le lecteur joue : lui laisser une des deux places
 * @param {number} [options.deadline]
 * @param {() => number} [options.now]
 * @param {(ms: number) => Promise<any>} [options.sleep]
 */
export function createChecker({
  ask,
  memory = {},
  isLibrary = () => false,
  playing = false,
  deadline = Number.POSITIVE_INFINITY,
  now = Date.now,
  sleep = pause,
}) {
  const stats = { lookups: 0, none: 0, slow: 0, refused: 0 };
  /** @type {Record<string, Playable>} */
  const learned = {};
  /** @type {Map<string, Promise<"library" | "full" | "none" | "unknown">>} */
  const asked = new Map();
  /** @type {(() => void)[]} */
  const waiting = [];
  let free = playing ? 1 : CHECK_PARALLEL;
  let nextStart = now();
  let gap = CHECK_GAP_MS;
  let refusedInARow = 0;
  /** @type {string[]} */
  let missing = []; // introuvables depuis le dernier titre entier
  let stalled = 0; // titres lents depuis la dernière vraie réponse
  /** @type {"refused" | "none" | "slow" | null} */
  let stopped = null;

  const over = () => stopped !== null || stats.lookups >= CHECK_MAX || Math.max(now(), nextStart) >= deadline;

  // Attend son tour ; false s'il ne faut plus chercher
  async function turn() {
    while (!over()) {
      const wait = nextStart - now();
      if (wait <= 0) {
        nextStart = now() + gap;
        stats.lookups += 1;
        return true;
      }
      await sleep(wait);
    }
    return false;
  }

  function learn(key, v) {
    const before = learned[key] ?? memory[key];
    learned[key] = { v, at: now(), n: before?.v === v ? before.n + 1 : 1 };
  }

  async function search(song, key) {
    while (await turn()) {
      const { verdict } = await lookup(ask, song);
      if (verdict !== "refused") refusedInARow = 0;
      if (verdict === "full" || verdict === "none") stalled = 0;
      if (verdict === "full") {
        missing = [];
        learn(key, "full");
        return "full";
      }
      if (verdict === "none") {
        stats.none += 1;
        learn(key, "none");
        missing.push(key);
        // Un refus de YouTube a la même réponse qu'un titre introuvable : tant d'échecs
        // de suite n'accusent plus les titres, donc on les oublie
        if (missing.length >= NONE_STOP) {
          stopped ??= "none";
          for (const name of missing) delete learned[name];
          return "unknown";
        }
        return "none";
      }
      if (verdict === "unknown") return "unknown";
      gap = CHECK_CAREFUL_MS;
      if (verdict === "refused") {
        stats.refused += 1;
        refusedInARow += 1;
        if (refusedInARow >= REFUSED_STOP) stopped ??= "refused";
        nextStart = Math.max(nextStart, now() + REFUSED_WAIT_MS);
        continue;
      }
      // Pas de nouvel essai : il occuperait la seconde place d'Aurral
      stats.slow += 1;
      stalled += 1;
      if (stalled >= STALL_STOP) stopped ??= "slow";
      nextStart = Math.max(nextStart, now() + SLOW_WAIT_MS);
      return "unknown";
    }
    return "unknown";
  }

  async function queued(song, key) {
    if (free > 0) free -= 1;
    else await new Promise((resolve) => waiting.push(() => resolve(null)));
    try {
      return await search(song, key);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  }

  return {
    /** @returns {Promise<"library" | "full" | "none" | "unknown">} */
    check(song) {
      if (isLibrary(song)) return Promise.resolve("library");
      const key = songKey(song.artist, song.title);
      let answer = asked.get(key);
      if (!answer) {
        const known = remembered(memory[key], now());
        answer = known ? Promise.resolve(known) : queued(song, key).catch(() => "unknown");
        asked.set(key, answer);
      }
      return answer;
    },
    /** Un titre déjà connu comme introuvable : inutile de le proposer. */
    refuses(song) {
      const key = songKey(song.artist, song.title);
      return remembered(learned[key] ?? memory[key], now()) === "none";
    },
    stats,
    /** Réponses à garder pour les prochaines sessions. */
    learned,
    /** Pourquoi les recherches se sont arrêtées : `refused`, `none`, `slow` ou null. */
    stopped: () => stopped,
  };
}

const memoryFile = (input) => path.join(input.dataFolder, "playable.json");

/** @returns {Promise<Record<string, Playable>>} */
export const loadPlayable = (input) => readObject(memoryFile(input), {});

/** Ajoute des réponses à la mémoire commune et oublie les plus anciennes. */
export async function savePlayable(input, learned) {
  if (!Object.keys(learned).length) return;
  await update(memoryFile(input), {}, (memory) => {
    const entries = Object.entries({ ...memory, ...learned });
    if (entries.length > PLAYABLE_KEPT) entries.sort(([, a], [, b]) => b.at - a.at).length = PLAYABLE_KEPT;
    return Object.fromEntries(entries);
  });
}

/** Oublie une réponse notée à cet instant. */
export const forgetPlayable = (input, key, at) =>
  update(memoryFile(input), {}, (memory) => {
    if (memory[key]?.at !== at) return false;
    delete memory[key];
  });

/**
 * Pourquoi les titres entiers manquent : YouTube refuse ou ne répond pas (`blocked`),
 * Aurral est en pause (`paused`), ou yt-dlp est coupé (`off`).
 */
export function whyStopped(stopped, memory, now = Date.now()) {
  if (stopped !== "refused") return "blocked";
  const lately = Object.values(memory).some((entry) => entry.v === "full" && now - entry.at < YOUTUBE_PAUSE_MS);
  return lately ? "paused" : "off";
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[sorted.length >> 1] : null;
};

/**
 * Diagnostic : cherche des titres fixes au rythme normal, sans rien retenir.
 * Un titre lent est cherché une seconde fois à la fin.
 */
export async function diagnose({ ask, songs, now = Date.now, sleep = pause }) {
  const deadline = now() + DIAGNOSIS_BUDGET_MS;
  const verdicts = new Map();
  const times = { full: [], none: [], slow: [], refused: [], unknown: [] };
  let refusedInARow = 0;
  let answered = 0;
  let refusedAfter = null;
  let slowThenFull = 0;
  let nextStart = now();

  // Un départ toutes les CHECK_GAP_MS au plus, toutes files confondues
  const turn = async () => {
    const wait = nextStart - now();
    nextStart = Math.max(nextStart, now()) + CHECK_GAP_MS;
    if (wait > 0) await sleep(wait);
  };
  const stopped = () => refusedInARow >= REFUSED_STOP || now() >= deadline;

  async function search(song) {
    while (!stopped()) {
      await turn();
      if (stopped()) return null;
      const { verdict, ms } = await lookup(ask, song);
      times[verdict].push(ms);
      if (verdict !== "refused") {
        refusedInARow = 0;
        answered += 1;
        return verdict;
      }
      refusedInARow += 1;
      refusedAfter ??= answered;
      if (stopped()) return verdict;
      await sleep(REFUSED_WAIT_MS);
    }
    return null;
  }

  async function searchAll(list, done) {
    const waiting = [...list];
    await Promise.all(
      Array.from({ length: CHECK_PARALLEL }, async () => {
        while (waiting.length && !stopped()) {
          const song = waiting.shift();
          const verdict = await search(song);
          if (verdict) done(song, verdict);
          if (verdict === "slow") await sleep(SLOW_WAIT_MS);
        }
      }),
    );
  }

  await searchAll(songs, (song, verdict) => verdicts.set(song, verdict));
  const slow = songs.filter((song) => verdicts.get(song) === "slow");
  await searchAll(slow, (_, verdict) => {
    if (verdict === "full") slowThenFull += 1;
  });

  const count = (verdict) => [...verdicts.values()].filter((value) => value === verdict).length;
  return {
    songs: songs.length,
    full: count("full"),
    none: count("none"),
    slow: count("slow"),
    slowThenFull,
    refused: count("refused"),
    unknown: count("unknown"),
    notReached: songs.length - verdicts.size,
    refusedAfter,
    medianMs: median([...times.full, ...times.none, ...times.slow]),
    slowestRefusalMs: times.refused.length ? Math.max(...times.refused) : null,
    fastestNoMatchMs: times.none.length ? Math.min(...times.none) : null,
  };
}
