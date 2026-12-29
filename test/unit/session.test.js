import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DAY } from "../../lib/config.js";
import { emptyListening } from "../../lib/listening.js";
import { createChecker } from "../../lib/playability.js";
import {
  buildSession,
  changeDirection,
  inMood,
  isEcho,
  loadTaste,
  prepareNext,
  readySeeds,
  saveServed,
  shareFor,
  withFind,
  withoutDisliked,
} from "../../lib/session.js";
import { updateState } from "../../lib/state.js";
import { buildTaste } from "../../lib/taste.js";
import { norm, songKey } from "../../lib/text.js";
import { mulberry32 } from "../random.js";

// Un Deezer inventé : 40 artistes voisins, 10 titres chacun
const NAMES = Array.from({ length: 40 }, (_, i) => `Artiste ${i}`);
const artist = (id) => ({ id, name: NAMES[id], fans: 50_000 });
const song = (id, n) => ({
  id: id * 100 + n,
  title: `Titre ${id} ${n}`,
  artist: NAMES[id],
  artistId: id,
  album: "Album",
  seconds: 200,
  rank: 500_000,
  lists: [0, 1, 2],
});
const songsOf = (id) => Array.from({ length: 10 }, (_, n) => song(id, n));
const deezer = {
  artist: async (name) => (NAMES.includes(name) ? artist(NAMES.indexOf(name)) : null),
  related: async (id) => NAMES.map((_, i) => artist(i)).filter((item) => item.id !== id),
  top: async (id) => songsOf(id),
  radio: async () => NAMES.flatMap((_, id) => songsOf(id)),
  lists: async (seed) => ({
    lists: 5,
    songs: NAMES.flatMap((_, id) => songsOf(id).map((item) => ({ ...item, n: 1 }))),
    artists: Object.fromEntries(NAMES.map((_, id) => [id, id === seed.id ? 5 : 2])),
  }),
  find: async (name, title) => songsOf(NAMES.indexOf(name)).find((item) => item.title === title) ?? null,
  known: async ({ id }) => songsOf(id),
  track: async (id) => ({ gain: -8 - (id % 3), year: 1980 + (id % 7) }),
  // Les artistes tour à tour, comme dans de vraies playlists
  theme: async () => Array.from({ length: 10 }, (_, n) => NAMES.map((_name, id) => song(id, n))).flat(),
};

/** @param {(song: any) => string} answer */
function fakeChecker(answer, { stopped = null } = {}) {
  /** @type {string[]} */
  const asked = [];
  return {
    asked,
    check: async (item) => {
      asked.push(item.title);
      return answer(item);
    },
    refuses: () => false,
    stopped: () => stopped,
  };
}
const build = (options) =>
  buildSession({
    deezer: /** @type {any} */ (deezer),
    taste: buildTaste({ plays: [] }),
    request: "Artiste 0",
    random: mulberry32(1),
    ...options,
  });
const all = (session) => session.flatMap((block) => block.tracks);

test("5 blocs de 5 titres, tous vérifiés", async () => {
  const session = await build({ checker: fakeChecker(() => "full") });
  assert.deepEqual(
    session.map((block) => block.tracks.length),
    [5, 5, 5, 5, 5],
  );
  assert.ok(all(session).every((item) => item.status === "full"));
});

for (const request of ["Artiste 0", "ambiance"])
  test(`un titre introuvable est remplacé, les titres vérifiés restent (${request})`, async () => {
    // 1 titre sur 4 n'a pas de version entière
    const missing = (item) => item.id % 4 === 0;
    const checker = fakeChecker((item) => (missing(item) ? "none" : "full"));
    const session = await build({ request, checker });
    assert.equal(session.length, 5);
    assert.ok(all(session).length >= 23, String(all(session).length));
    assert.ok(all(session).every((item) => !missing(item)));
    assert.equal(new Set(all(session).map((item) => item.artist)).size, all(session).length);
    // Peu de titres entiers demandés puis abandonnés : un ancrage vérifié en avance, un bloc de 4 en réserve
    let lost = 0;
    const kept = new Set(all(session).map((item) => item.title));
    for (const title of new Set(checker.asked)) {
      const [, id, n] = title.split(" ").map(Number);
      if (!missing(song(id, n)) && !kept.has(title)) lost += 1;
    }
    assert.ok(lost <= 6, String(lost));
  });

test("tout est introuvable : aucun bloc", async () => {
  const checker = fakeChecker(() => "none");
  assert.deepEqual(await build({ request: "ambiance", checker }), []);
});

test("les blocs vérifiés passent devant", async () => {
  const session = await build({ checker: fakeChecker((item) => (item.artist === "Artiste 0" ? "unknown" : "full")) });
  assert.equal(session.at(-1).seed.name, "Artiste 0");
  assert.ok(all(session.slice(0, -1)).every((item) => item.status === "full"));
});

test("peu de recherches : un bloc vérifié ouvre quand même la session", async () => {
  let left = 12;
  const session = await build({
    request: "ambiance",
    checker: fakeChecker(() => (left-- > 0 ? "full" : "unknown")),
  });
  assert.ok(session[0].tracks.every((item) => item.status === "full"));
  assert.ok(all(session).some((item) => item.status === "unknown"));
});

test("recherches arrêtées : la session se fait quand même", async () => {
  const session = await build({ checker: fakeChecker(() => "unknown", { stopped: "refused" }) });
  assert.equal(all(session).length, 25);
  assert.ok(all(session).every((item) => item.status === "unknown"));
});

test("un titre de la bibliothèque est préféré", async () => {
  const loaded = [];
  const library = { load: async (names) => loaded.push(...names), has: (item) => item.artist === "Artiste 0" };
  const session = await build({ checker: fakeChecker((item) => (library.has(item) ? "library" : "full")), library });
  assert.equal(loaded[0], "Artiste 0");
  assert.equal(all(session).filter((item) => item.status === "library").length, 1);
});

test("à l'heure limite : le bloc choisi est gardé avec des titres non vérifiés", async () => {
  const began = Date.now();
  const checker = { ...fakeChecker(() => "full"), check: () => new Promise(() => {}) };
  const session = await build({ checker, deadline: began + 200 });
  assert.equal(session.length, 1);
  assert.ok(all(session).every((item) => item.status === "unknown"));
  assert.ok(Date.now() - began < 1000);
});

test("Deezer ne répond plus : la session s'arrête à l'heure limite", async () => {
  const began = Date.now();
  const stuck = { ...deezer, radio: () => new Promise(() => {}) };
  assert.deepEqual(await build({ deezer: stuck, deadline: began + 100 }), []);
  assert.ok(Date.now() - began < 1500);
});

test("chaque titre d'un bloc a au moins 2 indices, et aucun titre ne revient", async () => {
  // Les artistes au-delà de 20 ne sont que dans les radios : jamais choisis
  const few = {
    ...deezer,
    related: async (id) => (await deezer.related(id)).filter((item) => item.id < 20),
    lists: async () => ({ lists: 0, songs: [], artists: {} }),
  };
  const songs = all(await build({ deezer: few, blocks: 2 }));
  assert.ok(songs.length >= 8);
  assert.ok(songs.every((item) => item.artistId < 20));
  assert.equal(new Set(songs.map((item) => item.title)).size, songs.length);
});

test("une autre écriture de l'artiste de départ est écartée", async () => {
  const twin = { ...song(1, 0), artist: "ヨルシカ", artistId: 99, title: "Double" };
  const same = {
    ...deezer,
    artist: async (name) => (name === "ヨルシカ" ? artist(0) : deezer.artist(name)),
    radio: async () => [twin, ...(await deezer.radio())],
    lists: async (seed) => {
      const found = await deezer.lists(seed);
      return { ...found, songs: [{ ...twin, n: 5 }, ...found.songs], artists: { ...found.artists, 99: 5 } };
    },
  };
  const [first] = await build({ deezer: same, blocks: 1 });
  assert.ok(first.tracks.every((item) => item.artist !== "ヨルシカ"));
});

test("demande : les titres d'un bloc partagent au moins une playlist avec le premier", async () => {
  // Deux familles sans playlist commune
  const songs = await deezer.theme();
  const theme = async () => songs.map((item) => ({ ...item, lists: item.artistId % 2 ? [0, 1] : [2, 3] }));
  const session = await build({ deezer: { ...deezer, theme }, request: "ambiance" });
  assert.equal(session.length, 5);
  for (const { tracks } of session) assert.equal(new Set(tracks.map((item) => item.artistId % 2)).size, 1);
  assert.equal(new Set(all(session).map((item) => item.title)).size, 25);
  assert.equal(session[0].title, "Ambiance, part 1");
});

test("ListenBrainz : un titre écouté à la suite passe devant, et un titre inconnu de Deezer est cherché", async () => {
  const wanted = song(30, 9);
  const similar = {
    prepare: async () => {},
    around: () => [{ artist: "Artiste 30 feat. Quelqu'un", title: "Inédit", s: 1 }],
  };
  /** @type {string[]} */
  const searched = [];
  const find = async (name, title) => {
    searched.push(`${name} - ${title}`);
    return { ...wanted, title };
  };
  const [first] = await build({ deezer: { ...deezer, find }, similar, blocks: 1 });
  assert.deepEqual(searched, ["Artiste 30 - Inédit"]);
  assert.ok(first.tracks.some((item) => item.title === "Inédit"));
});

// 12 artistes écoutés, pour une session sans demande
const listened = () =>
  buildTaste({
    plays: Array.from({ length: 12 }, (_, id) =>
      Array.from({ length: 6 }, (_, n) => ({
        artist: NAMES[id],
        title: `Titre ${id} ${n}`,
        at: Date.now() - n * 86_400_000,
        ms: 200_000,
      })),
    ).flat(),
  });

test("session préparée d'avance : mêmes titres, déjà tous demandés au début", async () => {
  const options = { deezer: /** @type {any} */ (deezer), blocked: new Set(), avoid: new Set() };
  const next = await prepareNext({ ...options, taste: listened(), draw: 7 });
  assert.equal(next.songs.length, 25);
  const checker = fakeChecker(() => "full");
  const session = await build({ ...options, taste: listened(), request: "", next, checker, random: undefined });
  const planned = next.songs.map((item) => item.title);
  assert.deepEqual(checker.asked.slice(0, 25), planned);
  assert.deepEqual(
    all(session)
      .map((item) => item.title)
      .sort(),
    [...planned].sort(),
  );
});

test("session préparée : périmée, abîmée ou avec un artiste refusé depuis, une session se fait quand même", async () => {
  const taste = listened();
  const next = await prepareNext({ deezer: /** @type {any} */ (deezer), taste, blocked: new Set(), avoid: new Set() });
  const first = next.seeds[0].seed.name;
  for (const broken of [{ ...next, at: 0 }, { at: Date.now(), seeds: [null, {}], songs: "?" }, {}, next]) {
    const session = await build({
      taste: listened(),
      request: "",
      next: broken,
      blocked: new Set([norm(first)]),
      random: undefined,
    });
    assert.equal(session.length, 5);
    assert.ok(all(session).every((item) => item.artist !== first));
  }
});

test("titres écartés absents, artiste souvent passé moins présent", async () => {
  const plain = await build({});
  const avoid = new Set(all(plain).map((item) => songKey(item.artist, item.title)));
  const second = await build({ avoid });
  assert.ok(all(second).every((item) => !avoid.has(songKey(item.artist, item.title))));
  // Tous les artistes choisis la première fois, sauf ceux de départ
  const names = plain.flatMap((block) => block.tracks.slice(1).map((item) => item.artist));
  const seeds = new Set(plain.map((block) => block.seed.name));
  const tired = new Set(names.filter((name) => !seeds.has(name)).map((name) => norm(name)));
  const count = (session) =>
    session.flatMap((block) => block.tracks.slice(1)).filter((item) => tired.has(norm(item.artist))).length;
  assert.ok(count(await build({ tired })) < count(plain));
});

test("un artiste peut donner un titre moins partagé, s'il a l'ambiance de l'ancrage", async () => {
  // Le titre 0 de chaque artiste est le plus partagé, mais c'est une ballade ; l'ancrage et les autres sont énergiques
  const calm = (item) => item.title.endsWith(" 0") || item.title.endsWith(".0");
  const lists = async (seed) => {
    const found = await deezer.lists(seed);
    return { ...found, songs: found.songs.map((item) => ({ ...item, n: calm(item) ? 3 : 2, in: [0, 1] })) };
  };
  const sound = {
    prepare: async () => {},
    of: (item) => ({
      bpm: 120,
      key: 0,
      mode: 1,
      gain: -8,
      energy: calm(item) ? 0.2 : 0.9,
      acoustic: 0,
      bright: 0.5,
      dance: 0.5,
    }),
  };
  const session = await build({ deezer: { ...deezer, lists }, sound });
  const loud = session.filter((block) => !calm(block.tracks[0]));
  assert.ok(loud.length > 0);
  for (const block of loud) assert.ok(block.tracks.every((item) => !calm(item)));
});

test("l'artiste demandé reste dans la session, même avec un bloc de 4 titres", async () => {
  // Autour de l'artiste 0, les playlists ne donnent que trois artistes ; les autres ont tout le monde
  const few = (id) => id <= 3;
  const session = await build({
    deezer: {
      ...deezer,
      radio: async (id) => (id === 0 ? [0, 1, 2, 3].flatMap(songsOf) : deezer.radio()),
      lists: async (seed) => {
        const found = await deezer.lists(seed);
        return seed.id === 0 ? { ...found, songs: found.songs.filter((item) => few(item.artistId)) } : found;
      },
    },
  });
  const asked = session.find((block) => block.seed.name === "Artiste 0");
  assert.equal(asked?.tracks.length, 4);
});

test("un bloc se fait même quand volume et époque varient beaucoup, comme en classique", async () => {
  const track = async (id) => ({ gain: id % 100 ? -30 : -10, year: 1950 + (id % 70), bpm: 0, isrc: null });
  const sound = { prepare: async () => {}, of: () => null };
  const session = await build({ deezer: { ...deezer, track, top: async (id) => [song(id, 0)] }, sound });
  assert.equal(session[0]?.seed.name, "Artiste 0");
  assert.equal(session[0].tracks.length, 5);
});

test("Bad mix : le motif déplace la part de nouveautés d'un cran", () => {
  const mark = (why, days = 1) => ({ why, at: Date.now() - days * 86_400_000 });
  assert.equal(shareFor("balanced"), 0.6);
  assert.ok(shareFor("balanced", [mark("unknown"), mark("unknown")]) === shareFor("balanced", [mark("unknown")]));
  assert.ok(shareFor("balanced", [mark("unknown")]) < 0.6);
  assert.ok(shareFor("balanced", [mark("familiar")]) > 0.6);
  assert.equal(shareFor("balanced", [mark("familiar", 61), mark("odd")]), 0.6);
});

test("la session préparée perd les artistes passés ou mal notés depuis", () => {
  const next = { at: 100, seeds: ["Un", "Deux", "Trois", "Quatre"].map((name) => ({ seed: { id: 1, name } })) };
  const listening = { ...emptyListening(), skips: { "un|x": 150, "deux|x": 50 } };
  const misfits = [{ at: 150, songs: [{ artist: "Trois", title: "y" }] }];
  assert.deepEqual(
    withoutDisliked(next, listening, misfits).seeds.map(({ seed }) => seed.name),
    ["Deux", "Quatre"],
  );
  assert.equal(withoutDisliked(null, listening), null);
});

test("isEcho : seulement juste après la proposition de DJ", () => {
  assert.equal(isEcho(undefined, 10), false);
  assert.equal(isEcho(5, 10), true);
  assert.equal(isEcho(11, 10), false);
  assert.equal(isEcho(0, 3 * 86_400_000), false);
});

// ---------- Découvertes qui reviennent ----------

const NOW = Date.UTC(2026, 11, 26);
// Un auditeur qui connaît 12 de ces artistes
const listener = () =>
  buildTaste({
    now: NOW,
    plays: Array.from({ length: 12 }, (_, i) => i).flatMap((id) =>
      Array.from({ length: 6 }, (_, n) => ({
        artist: NAMES[id],
        title: `Titre ${id} ${n}`,
        at: NOW - (n + 1) * DAY,
        ms: 200_000,
      })),
    ),
  });

test("une découverte écoutée ouvre le deuxième bloc, même parmi les titres récents", async () => {
  const find = { artist: "Artiste 30", title: "Titre 30 9" };
  const avoid = new Set([songKey(find.artist, find.title)]);
  const session = await build({ request: "", taste: listener(), now: NOW, find, avoid });
  const block = session.find(({ kind }) => kind === "again");
  assert.equal(session.length, 5);
  assert.equal(block.tracks[0].title, find.title);
  assert.equal(block.title, "Once more: Titre 30 9");
  assert.equal(session.filter(({ kind }) => kind === "again").length, 1);
});

test("découverte absente de Deezer : la session se fait sans elle", async () => {
  const seeds = [1, 2, 3].map((id) => ({ seed: artist(id), kind: "taste", year: null }));
  assert.deepEqual(await withFind(deezer, seeds, { artist: "Artiste 30", title: "Inconnu" }), seeds);
  assert.deepEqual(await withFind(deezer, seeds, null), seeds);
  const kinds = (await withFind(deezer, seeds, { artist: "Artiste 2", title: "Titre 2 1" })).map(({ kind }) => kind);
  assert.deepEqual(kinds, ["taste", "again", "taste"]);
});

test("session préparée : la découverte est gardée, un fichier abîmé est ignoré", async () => {
  const taste = listener();
  const find = { artist: "Artiste 30", title: "Titre 30 9" };
  const next = await prepareNext({
    deezer: /** @type {any} */ (deezer),
    taste,
    blocked: new Set(),
    avoid: new Set(),
    find,
    now: NOW,
    draw: 5,
  });
  const saved = { ...JSON.parse(JSON.stringify(next)), at: Date.now() };
  const ready = readySeeds(taste, new Set(), saved);
  assert.equal(ready.find(({ kind }) => kind === "again").again.title, find.title);
  const session = await build({ request: "", taste, next: saved, random: undefined, now: NOW });
  assert.equal(session.find(({ kind }) => kind === "again").tracks[0].title, find.title);
  for (const item of saved.seeds) if (item.kind === "again") item.again = "abîmé";
  assert.ok(readySeeds(taste, new Set(), saved).every(({ kind }) => kind !== "again"));
});

test("session préparée : une découverte déjà rejouée entre-temps ne revient pas tout de suite", async () => {
  const taste = listener();
  const find = { artist: "Artiste 30", title: "Titre 30 9" };
  const options = { deezer: /** @type {any} */ (deezer), taste, blocked: new Set(), avoid: new Set(), draw: 5 };
  const next = { ...(await prepareNext({ ...options, find, now: NOW })), at: Date.now() };
  const kinds = async (more) =>
    (await build({ request: "", taste, next, random: undefined, now: NOW, ...more })).map(({ kind }) => kind);
  assert.ok((await kinds({ find })).includes("again"));
  // Rejouée par « Change direction » : elle attend de nouveau son tour, et elle est dans les titres récents
  const played = { find: null, avoid: new Set([songKey(find.artist, find.title)]) };
  assert.ok(!(await kinds(played)).includes("again"));
  assert.equal((await kinds(played)).length, 5);
});

/** Un Aurral qui n'a que ces écoutes. */
async function withPlays(t, events, work) {
  t.mock.method(globalThis, "fetch", async (url) => {
    const body = String(url).includes("/play-events?") ? { events } : [];
    return new Response(JSON.stringify(body));
  });
  const dataFolder = await mkdtemp(path.join(tmpdir(), "dj-"));
  try {
    await work({ dataFolder, user: { id: 1, username: "x" }, userApi: { url: "http://aurral.test/api", key: "k" } });
  } finally {
    await rm(dataFolder, { recursive: true });
  }
}

test("proposé deux fois : la première écoute reste celle d'un titre de DJ", (t) => {
  const events = [
    { id: 1, artist: "A", title: "B", playedAt: NOW + 1000 },
    { id: 2, artist: "A", title: "B", playedAt: NOW + 20 * DAY },
    { id: 3, artist: "C", title: "D", playedAt: NOW },
  ];
  return withPlays(t, events, async (input) => {
    const key = songKey("A", "B");
    await saveServed(input, [key], NOW);
    await saveServed(input, [key], NOW + 20 * DAY - 1000);
    const { finds } = await loadTaste(input, { needed: true });
    assert.equal(finds.echoes.length, 2);
    assert.deepEqual([...finds.chosen], [songKey("C", "D")]);
  });
});

// ---------- Change direction ----------

// Énergie selon l'artiste, sans rapport avec sa place parmi les voisins
const energyOf = (id) => ((id * 17) % 40) / 40;
const sound = /** @type {any} */ ({
  prepare: async () => {},
  of: ({ artistId }) => ({ bpm: 100, key: null, mode: null, gain: -8, energy: energyOf(artistId), dance: 0.5 }),
});
const energy = (session) => all(session).reduce((sum, item) => sum + energyOf(item.artistId), 0) / all(session).length;

for (const request of ["", "Artiste 20", "ambiance"])
  test(`plus calme, plus animé (${request || "surprise"})`, async () => {
    const taste = buildTaste({
      now: NOW,
      plays: NAMES.flatMap((name, id) =>
        Array.from({ length: 4 }, (_, n) => ({ artist: name, title: `Titre ${id} ${n}`, at: NOW - DAY, ms: 200_000 })),
      ),
    });
    const [calm, normal, lively] = await Promise.all(
      [-1, 0, 1].map((mood) => build({ request, taste, sound, mood, now: NOW })),
    );
    assert.equal(all(calm).length, 25);
    assert.equal(all(lively).length, 25);
    assert.ok(energy(calm) < energy(normal) - 0.05, `${energy(calm)} ${energy(normal)}`);
    assert.ok(energy(lively) > energy(normal) + 0.05, `${energy(lively)} ${energy(normal)}`);
  });

test("inMood : 8 artistes, dans leur ordre ; énergie inconnue en dernier", async () => {
  // Énergies : 0,75 0,85 0,625 0,7 0,55 0,4 0,25 0,1 0,95 0,8
  const seeds = [30, 2, 25, 4, 6, 8, 10, 12, 14, 16].map((id) => ({ seed: artist(id) }));
  const ids = (list) => list.map(({ seed }) => seed.id);
  assert.deepEqual(ids(await inMood({ deezer, sound }, seeds, -1)), [30, 25, 4, 6, 8, 10, 12, 16]);
  assert.deepEqual(ids(await inMood({ deezer, sound }, seeds, 1)), [30, 2, 25, 4, 6, 8, 14, 16]);
  assert.equal(await inMood({ deezer, sound }, seeds, 0), seeds);
  const partly = { ...sound, of: (song) => (song.artistId === 12 ? null : sound.of(song)) };
  assert.ok(!ids(await inMood({ deezer, sound: partly }, seeds, -1)).includes(12));
});

test("plus familier : aucun bloc de découvertes", async () => {
  const session = await build({ request: "", taste: listener(), now: NOW, familiar: true, discovery: 0.25 });
  assert.equal(session.length, 5);
  assert.ok(session.every(({ kind }) => kind !== "new"));
});

test("ailleurs, mais tout est voisin : une session quand même", async () => {
  const away = [
    { id: 1, name: NAMES[1] },
    { id: null, name: "Autre" },
  ];
  assert.equal((await build({ request: "", taste: listener(), now: NOW, away })).length, 5);
});

test("Change direction : direction inconnue ou aucune session", (t) =>
  withPlays(t, [], async (input) => {
    await assert.rejects(changeDirection(input, "constructor"), /Choose a direction/);
    await assert.rejects(changeDirection(input, "calmer"), /Start a session first/);
    // Une session d'une version plus ancienne : sans goûts, « ailleurs » le dit clairement
    await updateState(input, (state) => {
      state.session = { at: 1, request: "reggae", blocks: [{ seed: null, title: "x", detail: "y", tracks: [] }] };
    });
    await assert.rejects(changeDirection(input, "else"), /doesn't know your taste/);
  }));

test("Change direction : la découverte à rejouer suit la direction, ou attend", async () => {
  const find = { artist: "Artiste 30", title: "Titre 30 9" }; // énergie 0,75
  const has = async (more) =>
    (await build({ request: "", taste: listener(), now: NOW, sound, find, ...more })).some(
      ({ kind }) => kind === "again",
    );
  assert.equal(await has({ mood: 0 }), true);
  assert.equal(await has({ mood: 1 }), true);
  assert.equal(await has({ mood: -1 }), false);
  // « Something else » : pas l'artiste qu'on vient de quitter
  assert.equal(await has({ away: [{ id: 30, name: "Artiste 30" }] }), false);
});

test("ailleurs, avec 3 artistes connus : les autres blocs partent d'artistes nouveaux", async () => {
  const taste = buildTaste({
    now: NOW,
    plays: [0, 1, 2].flatMap((id) =>
      Array.from({ length: 6 }, (_, n) => ({
        artist: NAMES[id],
        title: `Titre ${id} ${n}`,
        at: NOW - DAY,
        ms: 200_000,
      })),
    ),
  });
  // La session en cours : ces 3 artistes, et 9 voisins
  const away = Array.from({ length: 12 }, (_, id) => ({ id: null, name: NAMES[id] }));
  const session = await build({ request: "", taste, now: NOW, away });
  assert.equal(session.length, 5);
  const seeds = session.map(({ seed }) => seed.id).filter((id) => id > 2);
  assert.ok(seeds.length && seeds.every((id) => id >= 12), String(seeds));
});

test("genre demandé plusieurs fois : assez de titres à chaque fois, jamais un titre passé", async () => {
  const theme = async () => (await deezer.theme()).filter(({ id }) => id % 100 < 1); // 40 titres, un par artiste
  const options = { request: "ambiance", deezer: /** @type {any} */ ({ ...deezer, theme }) };
  const skipped = songKey(NAMES[7], "Titre 7 0");
  let spent = [];
  for (let turn = 0; turn < 4; turn += 1) {
    const session = await build({ ...options, spent, avoid: new Set([skipped, ...spent]) });
    const keys = all(session).map((item) => songKey(item.artist, item.title));
    assert.ok(session.length >= 4, `session ${turn + 1} : ${session.length} blocs`);
    assert.ok(!keys.includes(skipped));
    spent = [...keys, ...spent];
  }
});

test("genre épuisé : les recherches YouTube vont à la session gardée, pas aux essais", async () => {
  const theme = async () => (await deezer.theme()).filter(({ id }) => id % 100 < 1);
  const options = { request: "ambiance", deezer: /** @type {any} */ ({ ...deezer, theme }) };
  const spent = all(await build(options)).map((item) => songKey(item.artist, item.title));
  const checker = createChecker({ ask: async () => ({ status: 204, ms: 900 }), sleep: async () => {} });
  const session = await build({ ...options, spent, avoid: new Set(spent), checker });
  assert.equal(session.length, 5);
  assert.ok(session[0].tracks.every(({ status }) => status === "full"));
  const kept = new Set(all(session).map((item) => songKey(item.artist, item.title)));
  assert.ok(Object.keys(checker.learned).every((key) => kept.has(key)));
});

test("compositeur : ses œuvres sont aux noms des interprètes, et il a quand même un bloc", async () => {
  // Comme Mahler sur Deezer : aucun titre à son propre nom
  const works = Array.from({ length: 6 }, (_, n) => ({ ...song(1 + n, 0), title: `Composer: Sonate ${"abcdef"[n]}` }));
  const composer = {
    ...deezer,
    artist: async () => ({ ...artist(0), name: "Great Composer" }),
    top: async () => works,
  };
  const session = await build({ deezer: composer, request: "Great Composer", blocks: 1 });
  assert.equal(session.length, 1);
  assert.equal(session[0].seed.name, "Great Composer");
  assert.match(session[0].tracks[0].title, /^Composer: /);
  const names = all(session).map((item) => item.artist);
  assert.equal(new Set(names).size, names.length);
});

test("compositeur : deux de ses œuvres plutôt qu'un bloc court, jamais la même deux fois", async () => {
  // Tous les titres proposés sont du même compositeur
  const named = (value) => {
    if (Array.isArray(value)) return value.map(named);
    if (!value || typeof value !== "object" || value instanceof Map || value instanceof Set) return value;
    const copy = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, named(item)]));
    return copy.title && copy.artist ? { ...copy, title: `Composer: ${copy.title}` } : copy;
  };
  const wrapped = Object.fromEntries(
    Object.entries(deezer).map(([name, item]) => [
      name,
      typeof item === "function" ? async (...args) => named(await item(...args)) : item,
    ]),
  );
  const session = await build({ deezer: wrapped, blocks: 1 });
  assert.equal(session[0].tracks.length, 5);
  assert.ok(session[0].tracks.every((item) => item.title.startsWith("Composer: ")));
});
