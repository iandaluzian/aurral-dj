import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyListening } from "../../lib/listening.js";
import { buildSession, isEcho, prepareNext, shareFor, withoutDisliked } from "../../lib/session.js";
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
