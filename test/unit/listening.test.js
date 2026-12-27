import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DAY, PLAYS_KEPT, VERSION } from "../../lib/config.js";
import {
  applyEvent,
  awaySongs,
  classify,
  clipsNow,
  emptyListening,
  fullRate,
  kindRates,
  loadListening,
  recordPlayback,
  tiredArtists,
} from "../../lib/listening.js";
import { loadPlayable, savePlayable } from "../../lib/playability.js";
import { updateState, userFile } from "../../lib/state.js";

const KEYS = new Set(["a|un", "a|deux"]);
const T0 = Date.UTC(2026, 11, 26);
// Un événement comme ceux d'Aurral ; `at` en secondes
const event = (
  at,
  title,
  { status = "playing", position = 0, duration = 200, expected = 200, isPreview = true, shuffle = false } = {},
) => ({
  at,
  status,
  position,
  duration,
  isShuffleEnabled: shuffle,
  track: title && { artist: "A", title, durationMs: expected * 1000, isPreview },
});
const play = (events, listening = emptyListening()) => {
  for (const { at, ...rest } of events) applyEvent(listening, rest, { keys: KEYS, now: T0 + at * 1000 });
  return listening;
};
const results = (listening) => listening.plays.map((item) => item.r);
const song = (extra = {}) => ({ heard: 0, expected: 200, preview: true, short: false, seeked: false, ...extra });
const after = (seconds, extra = {}, context = {}) =>
  classify(song({ heard: seconds * 1000, ...extra }), { now: T0, followed: true, ...context });

test("moins de 2 s : rien", () => assert.equal(after(1.9), null));

test("juste après Next block : rien, puis de nouveau un passage", () => {
  assert.equal(after(10, {}, { jumpAt: T0 - 5000 }), null);
  assert.equal(after(10, {}, { jumpAt: T0 - 5001 }), "skip");
});

test("extrait : 28 à 33 s suivies d'un autre titre, ou durée courte annoncée", () => {
  for (const seconds of [28, 30.8, 33]) assert.equal(after(seconds), "clip");
  assert.equal(after(27.9), "skip");
  assert.equal(after(10, { short: true }), "clip");
  assert.equal(after(30, {}, { followed: false }), null);
  assert.equal(after(30, { expected: 40 }), "skip");
});

test("après un déplacement, seule la durée décide d'un extrait", () => {
  assert.equal(after(30, { seeked: true }), "skip");
  assert.equal(after(30, { seeked: true, short: true }), "clip");
});

test("un titre de la bibliothèque n'est jamais un extrait", () => {
  assert.equal(after(30, { preview: false }), "skip");
  assert.equal(after(30, { preview: false, short: true }), "skip");
});

test("35 s ou plus : entier, même sans titre suivant", () => {
  assert.equal(after(35), "full");
  assert.equal(after(60, {}, { followed: false }), "full");
  assert.equal(after(34, {}, { followed: false }), null);
});

test("un extrait lu jusqu'au bout, comme observé avec le vrai lecteur", () => {
  const listening = play([
    event(0, "un", { status: "paused", duration: 0 }),
    event(0, "un"),
    event(30.8, "deux", { duration: 200 }),
  ]);
  assert.deepEqual(results(listening), ["clip"]);
  assert.equal(listening.current.k, "a|deux");
});

test("une durée de 30 s dans le premier événement ne prouve rien", () => {
  const listening = play([event(0, "un", { duration: 30 }), event(60, "deux")]);
  assert.deepEqual(results(listening), ["full"]);
});

test("une pause pendant un extrait annonce sa durée", () => {
  const listening = play([
    event(0, "un"),
    event(5, "un", { status: "paused", position: 5, duration: 30 }),
    event(6, "deux"),
  ]);
  assert.deepEqual(results(listening), ["clip"]);
});

test("la pause ne compte pas comme écoute", () => {
  const listening = play([
    event(0, "un"),
    event(10, "un", { status: "paused", position: 10 }),
    event(100, "un", { position: 10 }),
    event(110, "deux"),
  ]);
  assert.deepEqual(results(listening), ["skip"]);
  assert.equal(listening.skips["a|un"], T0 + 110_000);
});

test("un chargement lent n'est pas un déplacement", () => {
  // Position en retard de 4 s sur l'horloge : l'extrait finit à 34,8 s
  const listening = play([event(0, "un"), event(4.5, "un", { position: 0.5 }), event(34.8, "deux")]);
  assert.deepEqual(results(listening), ["clip"]);
});

test("passage : seulement vers le titre suivant de la session", () => {
  const keys = new Set(["a|un", "a|deux", "a|trois"]);
  const go = (seconds, from, to) => {
    const listening = emptyListening();
    for (const { at, ...rest } of [event(0, from), event(seconds, to)])
      applyEvent(listening, rest, { keys, now: T0 + at * 1000 });
    return results(listening);
  };
  assert.deepEqual(go(10, "Un", "Deux"), ["skip"]);
  for (const [from, to] of [
    ["Un", "Trois"],
    ["Deux", "Un"],
    ["Trois", "Un"],
    ["Un", "Ailleurs"],
  ])
    assert.deepEqual(go(10, from, to), [], `${from} -> ${to}`);
  // Écouté en entier : compté, quel que soit le titre lancé ensuite
  assert.deepEqual(go(40, "Un", "Trois"), ["full"]);
  // 30 s, puis un autre titre lancé : un choix, pas un extrait. Après le dernier, le lecteur revient au premier.
  assert.deepEqual(go(30, "Un", "Trois"), []);
  assert.deepEqual(go(30, "Trois", "Un"), ["clip"]);
});

test("arrêt ou déconnexion : le titre est classé sans passage", () => {
  assert.deepEqual(results(play([event(0, "un"), event(50, null, { status: "disconnected" })])), ["full"]);
  assert.deepEqual(results(play([event(0, "un"), event(10, null, { status: "stopped" })])), []);
});

test("hors de la session : l'écoute en cours se termine et rien d'autre n'est noté", () => {
  const listening = play([event(0, "un"), event(50, "ailleurs"), event(200, "encore ailleurs")]);
  assert.deepEqual(
    listening.plays.map((item) => item.k),
    ["a|un"],
  );
  assert.equal(listening.current, null);
});

test("anciens passages oubliés après 90 jours, 500 écoutes gardées", () => {
  const listening = emptyListening();
  listening.skips = { "a|vieux": T0 - 91 * 86_400_000, "a|neuf": T0 - 89 * 86_400_000 };
  listening.plays = Array.from({ length: PLAYS_KEPT }, () => ({ k: "a|x", at: 1, r: "full", v: "0" }));
  play([event(0, "un"), event(50, "deux")], listening);
  assert.deepEqual(Object.keys(listening.skips), ["a|neuf"]);
  assert.equal(listening.plays.length, PLAYS_KEPT);
  assert.equal(listening.plays.at(-1).k, "a|un");
});

test("clipsNow : 3 extraits de suite et récents, sans compter les passages", () => {
  const now = 1e12;
  const heard = (results, ago = 60_000) =>
    clipsNow({ ...emptyListening(), plays: results.map((r) => ({ k: "a|b", at: now - ago, r })) }, now);
  assert.equal(heard(["full", "clip", "clip", "skip", "clip"]), true);
  assert.equal(heard(["clip", "clip"]), false);
  assert.equal(heard(["clip", "clip", "clip", "full"]), false);
  assert.equal(heard(["clip", "clip", "clip"], 16 * 60_000), false);
});

test("fullRate : version installée seulement, sans les passages, 100 derniers", () => {
  const item = (r, v = VERSION) => ({ k: "a|x", at: 1, r, v });
  const plays = [
    item("clip", "0.1"),
    ...Array(50).fill(item("clip")),
    ...Array(95).fill(item("full")),
    item("skip"),
    item("clip"),
  ];
  assert.deepEqual(fullRate({ ...emptyListening(), plays }), { songs: 100, full: 95, blocked: 4 });
  const runs = ["clip", "clip", "full", "clip", "skip", "clip", "clip", "full"].map((r) => item(r));
  assert.deepEqual(fullRate({ ...emptyListening(), plays: runs }), { songs: 7, full: 2, blocked: 3 });
});

test("recordPlayback : fichier de l'auditeur, écrit seulement si utile", async () => {
  const dataFolder = await mkdtemp(path.join(tmpdir(), "dj-"));
  const input = (id, details) => ({ dataFolder, user: { id, username: "x" }, ...details });
  await updateState(input(1), (state) => {
    state.session = {
      at: 1,
      request: "",
      blocks: [{ seed: null, kind: "new", title: "", detail: "", tracks: [{ artist: "A", title: "Un" }] }],
    };
  });
  await recordPlayback(input(1, event(0, "un")), T0);
  await recordPlayback(input(1, event(0, "autre")), T0 + 60_000);
  assert.deepEqual(results(await loadListening(input(1))), ["full"]);
  assert.equal((await loadListening(input(1))).plays[0].b, "new");
  const file = userFile(input(1), "listening.json");
  const before = (await stat(file)).mtimeMs;
  await recordPlayback(input(1, event(0, "autre")), T0 + 61_000);
  assert.equal((await stat(file)).mtimeMs, before);
  assert.doesNotMatch(await readFile(file, "utf8"), /username/);
  await rm(dataFolder, { recursive: true });
});

test("un extrait entendu : le titre devient introuvable dans la mémoire", async () => {
  const dataFolder = await mkdtemp(path.join(tmpdir(), "dj-"));
  const input = (details) => ({ dataFolder, user: { id: 1, username: "x" }, ...details });
  await updateState(input(), (state) => {
    const tracks = ["Un", "Deux"].map((title) => ({ artist: "A", title }));
    state.session = { at: 1, request: "", blocks: [{ seed: null, title: "", detail: "", tracks }] };
  });
  await savePlayable(input(), { "a|un": { v: "full", at: 1, n: 4 } });
  await recordPlayback(input(event(0, "un")), T0);
  await recordPlayback(input(event(0, "deux")), T0 + 30_800);
  await recordPlayback(input(event(0, "autre")), T0 + 90_000);
  assert.deepEqual(await loadPlayable(input()), { "a|un": { v: "none", at: T0 + 30_800, n: 1 } });
  await rm(dataFolder, { recursive: true });
});

test("plusieurs extraits de suite : une panne, les titres suivants ne sont pas accusés", async () => {
  const dataFolder = await mkdtemp(path.join(tmpdir(), "dj-"));
  const input = (details) => ({ dataFolder, user: { id: 1, username: "x" }, ...details });
  const titles = ["Un", "Deux", "Trois", "Quatre"];
  await updateState(input(), (state) => {
    const tracks = titles.map((title) => ({ artist: "A", title }));
    state.session = { at: 1, request: "", blocks: [{ seed: null, title: "", detail: "", tracks }] };
  });
  for (const [i, title] of titles.entries()) await recordPlayback(input(event(0, title)), T0 + i * 30_800);
  assert.deepEqual(results(await loadListening(input())), ["clip", "clip", "clip"]);
  assert.deepEqual(await loadPlayable(input()), {});
  await rm(dataFolder, { recursive: true });
});

test("un titre passé ou d'un bloc raté revient au bout de 60 jours, pas avant", () => {
  const listening = { ...emptyListening(), skips: { "a|un": T0 } };
  const misfits = [{ at: T0, songs: [{ artist: "B", title: "Deux" }] }];
  const away = (days) => [...awaySongs(listening, misfits, { now: T0 + days * DAY })];
  assert.deepEqual(away(0), ["a|un", "b|deux"]);
  assert.deepEqual(away(59.9), ["a|un", "b|deux"]);
  assert.deepEqual(away(60), []);
  assert.deepEqual([...awaySongs(emptyListening())], []);
});

test("artiste souvent passé : 3 titres différents en 90 jours, et aucun entier", () => {
  const skips = { "a|un": T0, "a|deux": T0, "a|trois": T0, "b|un": T0, "b|deux": T0 };
  const plays = [{ k: "a|quatre", at: T0, r: /** @type {const} */ ("full"), v: "1" }];
  assert.deepEqual([...tiredArtists({ ...emptyListening(), skips }, T0)], ["a"]);
  assert.deepEqual([...tiredArtists({ ...emptyListening(), skips, plays }, T0)], []);
  assert.deepEqual([...tiredArtists({ ...emptyListening(), skips }, T0 + 90 * DAY)], []);
});

test("un titre bien connu n'est écarté qu'au deuxième passage", () => {
  const skip = (at) => ({ k: "a|un", at, r: "skip", v: VERSION });
  const listening = { ...emptyListening(), skips: { "a|un": T0 }, plays: [skip(T0)] };
  const away = () => [...awaySongs(listening, [], { now: T0, liked: (key) => key === "a|un" })];
  assert.deepEqual(away(), []);
  listening.plays.push(skip(T0));
  assert.deepEqual(away(), ["a|un"]);
});

test("kindRates : écoutes entières, passages et extraits par sorte de bloc", () => {
  const plays = [
    ["full", "new"],
    ["skip", "new"],
    ["clip", "taste"],
    ["full", undefined],
  ].map(([r, b]) => ({ k: "a|un", at: T0, r, b, v: VERSION }));
  plays.push({ k: "a|un", at: T0, r: "full", b: "new", v: "0.0.1" });
  assert.deepEqual(kindRates({ plays }), { new: [1, 1, 0], taste: [0, 0, 1] });
});
