import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  CHECK_GAP_MS,
  CHECK_MAX,
  CHECK_PARALLEL,
  DAY,
  DIAGNOSIS_BUDGET_MS,
  DIAGNOSIS_SONGS,
  NONE_STOP,
  PLAYABLE_KEPT,
} from "../../lib/config.js";
import { createChecker, diagnose, loadPlayable, readAnswer, savePlayable, whyStopped } from "../../lib/playability.js";
import { songKey } from "../../lib/text.js";

test("la durée d'un 404 donne sa raison", () => {
  assert.equal(readAnswer({ status: 204, ms: 900 }), "full");
  assert.equal(readAnswer({ status: 404, ms: 49 }), "refused");
  assert.equal(readAnswer({ status: 404, ms: 50 }), "none");
  assert.equal(readAnswer({ status: 404, ms: 5500 }), "none");
  assert.equal(readAnswer({ status: 404, ms: 5501 }), "slow");
  assert.equal(readAnswer({ status: 0, ms: 9000, timedOut: true }), "slow");
  assert.equal(readAnswer({ status: 500, ms: 10 }), "unknown");
});

// Horloge simulée : le temps saute au prochain réveil quand tout le monde attend
/** @returns {{ now: () => number, sleep: (ms: number) => Promise<any>, run: (work: Promise<any>) => Promise<any> }} */
function fakeClock() {
  let time = 0;
  /** @type {{ at: number, resolve: (value?: unknown) => void }[]} */
  const timers = [];
  const sleep = (ms) => new Promise((resolve) => timers.push({ at: time + ms, resolve }));
  const run = async (work) => {
    let done = false;
    const result = work.finally(() => {
      done = true;
    });
    while (!done) {
      await new Promise((resolve) => setImmediate(resolve));
      if (done || !timers.length) continue;
      timers.sort((a, b) => a.at - b.at);
      const next = timers.shift();
      time = Math.max(time, next.at);
      next.resolve();
    }
    return result;
  };
  return { now: () => time, sleep, run };
}
const songs = Array.from({ length: 24 }, (_, i) => ({ artist: "A", title: `titre ${i}` }));

async function check(answer) {
  const clock = fakeClock();
  let active = 0;
  let most = 0;
  /** @type {number[]} */
  const starts = [];
  /** @type {Map<unknown, number>} */
  const seen = new Map();
  const ask = async (song) => {
    active += 1;
    most = Math.max(most, active);
    starts.push(clock.now());
    const tries = (seen.get(song) ?? 0) + 1;
    seen.set(song, tries);
    const { status, ms, timedOut } = answer(songs.indexOf(song), tries, starts.length);
    await clock.sleep(ms);
    active -= 1;
    return { status, ms, timedOut };
  };
  const result = await clock.run(diagnose({ ask, songs, now: clock.now, sleep: clock.sleep }));
  return { result, most, starts, elapsed: clock.now() };
}

test("24 titres fixes, 2 par artiste de l'évaluation", () => {
  assert.equal(DIAGNOSIS_SONGS.length, 24);
  assert.equal(new Set(DIAGNOSIS_SONGS.map(([artist]) => artist)).size, 12);
  assert.ok(DIAGNOSIS_SONGS.every(([, , album, seconds]) => album && seconds >= 120));
});

test("tout répond : jamais plus de 2 à la fois, une pause entre deux départs", async () => {
  const { result, most, starts } = await check((i) => ({ status: i % 4 ? 204 : 404, ms: 4000 }));
  assert.equal(result.full, 18);
  assert.equal(result.none, 6);
  assert.equal(result.medianMs, 4000);
  assert.equal(result.refusedAfter, null);
  assert.equal(most, CHECK_PARALLEL);
  assert.ok(starts.slice(1).every((at, i) => at - starts[i] >= CHECK_GAP_MS));
});

test("les titres lents sont cherchés une seconde fois", async () => {
  const { result } = await check((i, tries) =>
    i < 4 && (tries === 1 || i === 0) ? { status: 404, ms: 6000 } : { status: 204, ms: 500 },
  );
  assert.equal(result.slow, 4);
  assert.equal(result.slowThenFull, 3);
  assert.equal(result.full, 20);
});

test("refus dès le premier titre : arrêt après 3 refus", async () => {
  const { result, starts } = await check(() => ({ status: 404, ms: 4 }));
  assert.equal(starts.length, 3);
  assert.equal(result.refusedAfter, 0);
  assert.equal(result.slowestRefusalMs, 4);
  assert.equal(result.full, 0);
  assert.equal(result.refused + result.notReached, 24);
});

test("pause de YouTube en cours de route : le nombre de recherches avant elle est donné", async () => {
  const { result } = await check((_, __, count) => (count <= 10 ? { status: 204, ms: 800 } : { status: 404, ms: 5 }));
  assert.equal(result.full, 10);
  assert.ok(result.refusedAfter >= 9 && result.refusedAfter <= 10, String(result.refusedAfter));
});

test("un refus isolé est retenté", async () => {
  const { result } = await check((_, __, count) => (count === 5 ? { status: 404, ms: 5 } : { status: 204, ms: 300 }));
  assert.equal(result.full, 24);
  assert.equal(result.refused, 0);
});

test("tout expire : arrêt vers 90 s, titres non atteints comptés", async () => {
  const { result, elapsed } = await check(() => ({ status: 0, ms: 9000, timedOut: true }));
  assert.ok(elapsed <= DIAGNOSIS_BUDGET_MS + 9000, String(elapsed));
  assert.ok(result.notReached > 0);
  assert.equal(result.slow + result.notReached, 24);
});

// ---------- Vérification des titres d'une session ----------

const FULL = { status: 204, ms: 800 };
const NONE = { status: 404, ms: 800 };
const REFUSED = { status: 404, ms: 4 };
const SLOW = { status: 404, ms: 6000 };
const keyOf = (song) => songKey(song.artist, song.title);

/**
 * Vérifie `list` d'un coup ; `answer(song, essai, total)` joue Aurral.
 * @param {(song: any, tries: number, total: number) => { status: number, ms: number, timedOut?: boolean }} answer
 * @param {{ list?: any[] } & Partial<Parameters<typeof createChecker>[0]>} [options]
 */
async function verify(answer, { list = songs, ...options } = {}) {
  const clock = fakeClock();
  let active = 0;
  let most = 0;
  /** @type {{ song: any, at: number }[]} */
  const asked = [];
  const ask = async (song) => {
    asked.push({ song, at: clock.now() });
    active += 1;
    most = Math.max(most, active);
    const reply = answer(song, asked.filter((item) => item.song === song).length, asked.length);
    await clock.sleep(reply.ms);
    active -= 1;
    return reply;
  };
  const checker = createChecker({ ask, now: clock.now, sleep: clock.sleep, ...options });
  const verdicts = await clock.run(Promise.all(list.map((song) => checker.check(song))));
  return { verdicts, checker, asked, most, elapsed: clock.now() };
}

test("bibliothèque : aucune recherche", async () => {
  const { verdicts, asked } = await verify(() => NONE, { isLibrary: () => true });
  assert.ok(verdicts.every((verdict) => verdict === "library"));
  assert.equal(asked.length, 0);
});

test("mémoire : entier 30 jours, introuvable 1, 3 puis 30 jours", async () => {
  const list = songs.slice(0, 6);
  const old = (v, days, n) => ({ v, at: -days * DAY, n });
  const entries = [
    old("full", 29.9, 1),
    old("full", 30, 1),
    old("none", 0.9, 1),
    old("none", 3, 2),
    old("none", 29.9, 3),
    old("none", 30, 5),
  ];
  const memory = Object.fromEntries(list.map((song, i) => [keyOf(song), entries[i]]));
  const { verdicts, asked, checker } = await verify((song) => (song === list[1] ? FULL : NONE), { list, memory });
  assert.deepEqual(verdicts, ["full", "full", "none", "none", "none", "none"]);
  assert.deepEqual(
    asked.map(({ song }) => list.indexOf(song)),
    [1, 3, 5],
  );
  assert.equal(checker.learned[keyOf(list[3])].n, 3);
  assert.equal(checker.learned[keyOf(list[5])].n, 6);
});

test("204 : entier et retenu ; 404 après recherche : introuvable et retenu", async () => {
  const list = songs.slice(0, 2);
  const { verdicts, checker } = await verify((song) => (song === list[0] ? FULL : NONE), { list });
  assert.deepEqual(verdicts, ["full", "none"]);
  assert.equal(checker.learned[keyOf(list[0])].v, "full");
  assert.deepEqual({ ...checker.learned[keyOf(list[1])], at: 0 }, { v: "none", at: 0, n: 1 });
});

test("refus isolé : 2 s d'attente puis nouvel essai", async () => {
  const list = songs.slice(0, 1);
  const { verdicts, asked, checker } = await verify((_, tries) => (tries === 1 ? REFUSED : FULL), { list });
  assert.deepEqual(verdicts, ["full"]);
  assert.ok(asked[1].at - asked[0].at >= 2000);
  assert.equal(checker.stopped(), null);
});

test("3 refus de suite : tout s'arrête, rien n'est retenu", async () => {
  const { verdicts, asked, checker } = await verify(() => REFUSED);
  assert.ok(verdicts.every((verdict) => verdict === "unknown"));
  assert.ok(asked.length <= 4, String(asked.length));
  assert.equal(checker.stopped(), "refused");
  assert.deepEqual(checker.learned, {});
});

test("titre lent : 3 s sans recherche, aucun nouvel essai, rien de retenu", async () => {
  const list = songs.slice(0, 2);
  const { verdicts, asked, checker } = await verify((song) => (song === list[0] ? SLOW : FULL), {
    list,
    playing: true,
  });
  assert.deepEqual(verdicts, ["unknown", "full"]);
  assert.ok(asked[1].at >= 9000);
  assert.equal(checker.stopped(), null);
  assert.deepEqual(Object.keys(checker.learned), [keyOf(list[1])]);
});

test("2 titres lents de suite : tout s'arrête, YouTube ne répond plus", async () => {
  const { asked, checker } = await verify(() => SLOW);
  assert.equal(asked.length, 2);
  assert.equal(checker.stopped(), "slow");
  const apart = await verify((_, __, total) => (total % 4 === 1 ? SLOW : { status: 204, ms: 100 }), { playing: true });
  assert.equal(apart.checker.stopped(), null);
});

test("raison affichée : bloqué, en pause ou coupé", () => {
  const lately = { "a|b": { v: "full", at: 1000, n: 1 } };
  assert.equal(whyStopped("slow", lately, 2000), "blocked");
  assert.equal(whyStopped("none", {}, 2000), "blocked");
  assert.equal(whyStopped("refused", lately, 2000), "paused");
  assert.equal(whyStopped("refused", {}, 2000), "off");
});

test("réponse imprévue ou erreur : inconnu, rien de retenu", async () => {
  const list = songs.slice(0, 1);
  const { verdicts, checker } = await verify(() => ({ status: 500, ms: 10 }), { list });
  assert.deepEqual(verdicts, ["unknown"]);
  assert.deepEqual(checker.learned, {});
  const broken = createChecker({ ask: () => Promise.reject(new Error("coupé")) });
  assert.equal(await broken.check(list[0]), "unknown");
});

test("jamais plus de CHECK_MAX recherches ni de CHECK_PARALLEL à la fois", async () => {
  const list = Array.from({ length: 60 }, (_, i) => ({ artist: "B", title: `titre ${i}` }));
  const { verdicts, asked, most } = await verify(() => ({ status: 204, ms: 4000 }), { list });
  assert.equal(asked.length, CHECK_MAX);
  assert.equal(most, CHECK_PARALLEL);
  assert.equal(verdicts.filter((verdict) => verdict === "unknown").length, 60 - CHECK_MAX);
  assert.ok(asked.slice(1).every(({ at }, i) => at - asked[i].at >= CHECK_GAP_MS));
});

test("les nouveaux essais comptent dans CHECK_MAX", async () => {
  const list = Array.from({ length: 60 }, (_, i) => ({ artist: "B", title: `titre ${i}` }));
  const { asked } = await verify((_, tries) => (tries === 1 ? REFUSED : FULL), { list });
  assert.ok(asked.length <= CHECK_MAX, String(asked.length));
});

test("le lecteur joue : une seule recherche à la fois", async () => {
  assert.equal((await verify(() => FULL, { playing: true })).most, 1);
});

test("aucune recherche ne part après l'heure limite", async () => {
  const { verdicts, asked } = await verify(() => FULL, { deadline: 3000 });
  assert.ok(asked.length > 0 && asked.every(({ at }) => at < 3000));
  assert.ok(verdicts.includes("unknown"));
});

test("un même titre demandé deux fois n'est cherché qu'une fois", async () => {
  assert.equal((await verify(() => FULL, { list: [songs[0], songs[0]] })).asked.length, 1);
});

test("trop d'introuvables de suite : arrêt, et ces titres sont oubliés", async () => {
  const { verdicts, asked, checker } = await verify((_, __, total) => (total === 1 ? FULL : NONE));
  assert.equal(checker.stopped(), "none");
  assert.ok(asked.length <= 1 + NONE_STOP + 1, String(asked.length));
  assert.equal(verdicts.at(-1), "unknown");
  assert.deepEqual(Object.keys(checker.learned), [keyOf(songs[0])]);
});

test("playable.json : ajout, puis les plus anciens oubliés", async () => {
  const input = { dataFolder: await mkdtemp(path.join(tmpdir(), "dj-")) };
  const many = Object.fromEntries(
    Array.from({ length: PLAYABLE_KEPT }, (_, i) => [`a|${i}`, { v: "full", at: i, n: 1 }]),
  );
  await savePlayable(input, many);
  await savePlayable(input, { "b|neuf": { v: "none", at: 1e9, n: 1 } });
  const memory = await loadPlayable(input);
  assert.equal(Object.keys(memory).length, PLAYABLE_KEPT);
  assert.equal(memory["b|neuf"].v, "none");
  assert.equal(memory["a|0"], undefined);
  await rm(input.dataFolder, { recursive: true });
});
