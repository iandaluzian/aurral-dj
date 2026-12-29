import assert from "node:assert/strict";
import { test } from "node:test";
import {
  artistScore,
  besideScore,
  calm,
  chooseFour,
  fitOf,
  jolt,
  keyGap,
  linkBlocks,
  listScore,
  matesScore,
  moodGap,
  orderBlocks,
  penalty,
  proven,
  smoothOrder,
  tempoGap,
} from "../../lib/blocks.js";

const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-9, `${value} au lieu de ${expected}`);

test("A : artistes proches, radios et playlists, 1 au plus", () => {
  near(artistScore({ position: 0, radios: 0, lists: 0 }), 0.7);
  near(artistScore({ position: 25, radios: 0, lists: 0 }), 0.35);
  near(artistScore({ position: -1, radios: 2, lists: 0 }), 0.4);
  near(artistScore({ position: -1, radios: 0, lists: 2 }), 0.2);
  near(artistScore({ position: -1, radios: 0, lists: 9 }), 0.3);
  near(artistScore({ position: 0, radios: 2, lists: 3 }), 1);
});

test("P : playlists qui contiennent le titre", () => {
  assert.equal(listScore(0), 0);
  near(listScore(1), 1 / 3 + 0.17);
  near(listScore(2), 2 / 3 + 0.17);
  assert.equal(listScore(3), 1);
});

test("pénalité : 3 dB et 8 ans d'écart sont permis, l'inconnu ne compte pas", () => {
  const anchor = { gain: -10, year: 1990 };
  assert.equal(penalty({ gain: -7, year: 1998 }, anchor), 0);
  near(penalty({ gain: -5, year: 1990 }, anchor), 0.16);
  near(penalty({ gain: -10, year: 1970 }, anchor), 0.24);
  assert.equal(penalty({ gain: null, year: null }, anchor), 0);
  assert.equal(penalty({}, {}), 0);
});

test("preuves : 2 indices sur 4", () => {
  const none = { position: -1, radios: 0, lists: 0, together: 0 };
  assert.equal(proven(none), false);
  assert.equal(proven({ ...none, position: 0 }), false);
  assert.equal(proven({ ...none, radios: 2 }), false);
  assert.equal(proven({ ...none, position: 0, radios: 1 }), true);
  assert.equal(proven({ ...none, lists: 1, together: 0.4 }), true);
});

test("minimum : les goûts ne rattrapent pas un titre qui ne va pas avec les autres", () => {
  assert.equal(fitOf(0.6, 5, {}, {}).enough, false);
  assert.equal(fitOf(0.7, 0, {}, {}).enough, true);
  assert.equal(fitOf(0.9, 5, { gain: -4 }, { gain: -14 }).enough, false);
});

test("4 titres : la part de nouveautés, un titre par artiste, puis les meilleurs restants", () => {
  const item = (artist, fresh, fit) => ({ artist, fresh, fit });
  const ranked = [
    item("a", false, 9),
    item("b", false, 8),
    item("c", false, 7),
    item("d", true, 6),
    item("d", true, 5),
    item("e", true, 4),
    item("f", true, 3),
  ];
  const names = (wanted, list = ranked) => chooseFour(list, wanted).map(({ artist }) => artist);
  assert.deepEqual(names(1), ["d", "a", "b", "c"]);
  assert.deepEqual(names(3), ["d", "e", "f", "a"]);
  assert.deepEqual(names(4), ["d", "e", "f", "a"]);
  assert.deepEqual(names(4, ranked.slice(0, 3)), ["a", "b", "c"]);
});

test("4 titres : un titre qui va avec les autres passe devant un titre un peu mieux noté seul", () => {
  const item = (artist, fit, lists, energy = 0.8) => ({ artist, fresh: true, fit, lists, song: { energy } });
  const shared = (a, b) => a.lists.filter((list) => b.lists.includes(list)).length;
  const mates = (a, b) => matesScore(a.song, b.song, shared(a, b));
  const ranked = [
    item("a", 2, [1, 2]),
    item("seul", 1.5, []),
    item("calme", 1.45, [1, 2], 0.1),
    item("b", 1.4, [1, 2]),
    item("c", 1.4, [2]),
    item("d", 1.4, [1]),
  ];
  assert.deepEqual(
    chooseFour(ranked, 4, mates).map(({ artist }) => artist),
    ["a", "b", "c", "d"],
  );
});

test("4 titres : un accord de -Infinity interdit de réunir deux titres", () => {
  const item = (artist, fit) => ({ artist, fresh: true, fit });
  const apart = (a, b) => (a.artist + b.artist === "ba" ? Number.NEGATIVE_INFINITY : 0);
  const picks = chooseFour([item("a", 5), item("b", 4), item("c", 3), item("d", 2), item("e", 1)], 4, apart);
  assert.deepEqual(
    picks.map(({ artist }) => artist),
    ["a", "c", "d", "e"],
  );
});

test("ordre : les plus petits pas d'énergie et d'époque, l'ancrage en premier", () => {
  const song = (gain, year = 2000) => ({ gain, year });
  const anchor = song(-14);
  const [loud, soft, middle] = [song(-6), song(-13), song(-10)];
  assert.deepEqual(smoothOrder(anchor, [loud, soft, middle]), [anchor, soft, middle, loud]);
  const old = song(-14, 1970);
  assert.deepEqual(smoothOrder(anchor, [old, soft]), [anchor, soft, old]);
  assert.equal(smoothOrder(anchor, [{}, {}, {}, {}]).length, 5);
});

test("tempo : la moitié ou le double vont ensemble, un tempo inconnu ne compte pas", () => {
  near(tempoGap({ bpm: 80 }, { bpm: 160 }), 0);
  near(tempoGap({ bpm: 100 }, { bpm: 100 * 2 ** 0.25 }), 0.25);
  for (const bpm of [0, undefined, null]) assert.equal(tempoGap({ bpm }, { bpm: 120 }), 0);
  assert.ok(jolt({ bpm: 100 }, { bpm: 140 }) > 0.2);
  assert.equal(jolt({ bpm: 100 }, { bpm: 104 }), 0);
  assert.equal(fitOf(0.7, 0, { bpm: 100 }, { bpm: 140 }).enough, true);
});

test("ordre d'un bloc : les tempos montent sans aller-retour", () => {
  const order = smoothOrder({ bpm: 90 }, [{ bpm: 120 }, { bpm: 95 }, { bpm: 110 }, { bpm: 101 }]);
  assert.deepEqual(
    order.map((song) => song.bpm),
    [90, 95, 101, 110, 120],
  );
});

test("ordre des blocs : les genres proches se suivent, après le bloc déjà placé", () => {
  const ids = (from) => Array.from({ length: 40 }, (_, i) => from + i);
  const block = (name, from) => ({ name, around: new Set(ids(from)), tracks: [{}] });
  const order = orderBlocks(
    [block("dub", 100), block("soul", 20), block("reggae", 120), block("jazz", 40)],
    (item) => item.around,
    block("funk", 0),
  );
  assert.deepEqual(
    order.slice(0, 2).map((item) => item.name),
    ["soul", "jazz"],
  );
  assert.deepEqual(
    orderBlocks([], (item) => item.around),
    [],
  );
});

test("tonalité : pas sur le cercle des quintes, relative mineure comprise", () => {
  const [c, am, g, fSharp] = [
    { key: 0, mode: 1 },
    { key: 9, mode: 0 },
    { key: 7, mode: 1 },
    { key: 6, mode: 1 },
  ];
  assert.equal(keyGap(c, am), 0);
  assert.equal(keyGap(c, g), 1);
  assert.equal(keyGap(c, fSharp), 6);
  assert.equal(keyGap(c, { key: null, mode: null }), 0);
  assert.equal(jolt(c, g), 0);
  near(jolt(c, fSharp), 0.1);
});

test("une playlist partagée avec l'ancrage compte plus qu'une playlist sur l'artiste", () => {
  assert.equal(besideScore(0, 0), 0);
  assert.equal(besideScore(3, 0), 0.5);
  assert.equal(besideScore(3, 3), 1);
  assert.ok(besideScore(2, 1) > besideScore(2, 0));
});

test("ambiance : une ballade ne suit pas un titre énergique, l'inconnu ne compte pas", () => {
  const hard = { energy: 0.91, acoustic: 0.01, bright: 0.56 };
  const ballad = { energy: 0.38, acoustic: 0.75, bright: 0.26 };
  assert.ok(penalty(ballad, hard) > 0.5);
  assert.equal(penalty({ energy: 0.8, acoustic: 0, bright: 0.6 }, hard), 0);
  assert.equal(moodGap({ energy: null }, hard), 0);
  assert.ok(penalty({ ...hard, dance: 0.2 }, { ...hard, dance: 0.8 }) > 0.3);
  assert.equal(moodGap(hard, { ...hard, dance: 0.8 }), 0);
});

test("calme : une ballade de hard rock ne suit pas un titre rapide, même avec une énergie moyenne", () => {
  // Mesures de ReccoBeats
  const fast = { energy: 0.89, acoustic: 0, dance: 0.46 }; // « Decadence Dance »
  const ballad = { energy: 0.65, acoustic: 0.35, dance: 0.44 }; // « Wind Of Change »
  const other = { energy: 0.98, acoustic: 0.03, dance: 0.44 }; // « Welcome To The Jungle »
  const [slow, quick] = [Number(calm(ballad)), Number(calm(fast))];
  assert.ok(slow > 0.6 && quick < 0.1, `${slow} et ${quick}`);
  // Même citée avec l'ancrage par toutes les playlists, la ballade n'atteint pas le minimum
  assert.equal(fitOf(1.5, 0, ballad, fast).enough, false);
  assert.equal(fitOf(1.5, 0, other, fast).enough, true);
  assert.equal(calm({ energy: 0.5, acoustic: null, dance: 0.5 }), null);
  // « Black Hole Sun » : ReccoBeats la prend pour un titre rapide, des playlists de ballades la connaissent
  const wrong = { energy: 0.71, acoustic: 0, dance: 0.36 };
  assert.ok(Number(calm(wrong)) < 0.4);
  assert.equal(fitOf(1.5, 0, { ...wrong, ballad: 2 }, fast).enough, false);
  assert.ok(Number(calm({ energy: null, acoustic: null, dance: null, ballad: 2 })) > 0.7);
  // Un tube très rapide dans 2 playlists de ballades reste rapide
  assert.ok(Number(calm({ ...fast, ballad: 2 })) < 0.1);
  assert.ok(Number(calm({ ...fast, ballad: 3 })) > 0.7);
});

test("une mesure de volume absurde n'écarte pas tous les voisins", () => {
  const near = { gain: -8, year: 2024 };
  assert.ok(penalty(near, { gain: -32, year: 2024 }) <= 0.5);
  assert.ok(penalty(near, { gain: -13, year: 2024 }) > 0);
});

test("un bloc finit par le titre qui mène au bloc suivant, sans changer d'ancrage ni de titres", () => {
  const at = (bpm) => ({ bpm });
  const slow = { tracks: [at(100), at(104), at(108), at(125)] };
  const next = { tracks: [at(105), at(106)] };
  const [first, second] = linkBlocks([slow, next]);
  assert.equal(first.tracks[0], slow.tracks[0]);
  assert.deepEqual(new Set(first.tracks), new Set(slow.tracks));
  assert.notEqual(first.tracks.at(-1)?.bpm, 125);
  assert.equal(second, next);
  assert.deepEqual(linkBlocks([]), []);
  // Rien à gagner : l'ordre choisi dans le bloc ne bouge pas
  assert.deepEqual(linkBlocks([slow, { tracks: [at(126)] }])[0].tracks, slow.tracks);
});

const mood = (name, energy, from) => ({
  name,
  around: new Set(Array.from({ length: 40 }, (_, i) => from + i)),
  tracks: [0, 1, 2, 3, 4].map(() => ({ energy, acoustic: 1 - energy, dance: 0.5 })),
});

test("ordre des blocs : jamais du très calme au très fort quand un bloc entre les deux existe", () => {
  // « heavy » et « chill » ont les mêmes artistes autour d'eux : le genre seul les mettait côte à côte
  const blocks = [mood("heavy", 0.97, 0), mood("chill", 0.2, 0), mood("groove", 0.75, 100)];
  const names = orderBlocks(blocks, (item) => item.around).map((item) => item.name);
  assert.equal(names[1], "groove", names.join(", "));
  // Titre sans mesure : la moyenne de son bloc le remplace
  const unknown = blocks.map((item) => ({ ...item, tracks: [{}, ...item.tracks.slice(1)] }));
  assert.equal(orderBlocks(unknown, (item) => item.around)[1].name, "groove");
});

test("ordre des blocs : un bloc vérifié ouvre la session, les autres se placent librement", () => {
  const blocks = [mood("groove", 0.75, 0), mood("heavy", 0.97, 0), mood("chill", 0.2, 0)];
  const names = (sure) =>
    orderBlocks(
      blocks,
      (item) => item.around,
      null,
      (item) => sure.includes(item.name),
    ).map((item) => item.name);
  // Les deux blocs vérifiés ne se suivent pas forcément : « groove » passe entre eux
  assert.deepEqual(names(["heavy", "chill"]).slice(1, 2), ["groove"]);
  assert.equal(names(["chill"])[0], "chill");
  assert.equal(names(["groove"])[0], "groove");
  assert.equal(names([]).length, 3);
});
