import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  artistKey,
  buildTaste,
  chooseSeeds,
  chooseStarts,
  findToReplay,
  knows,
  linkNames,
  readSpotifyRows,
  seedsOfYear,
} from "../../lib/taste.js";
import { mulberry32 } from "../random.js";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 2);
const history = JSON.parse(await readFile(new URL("../fixtures/history.json", import.meta.url), "utf8"));
const play = (artist, title, daysAgo, ms = 200_000) => ({ artist, title, at: NOW - daysAgo * DAY, ms });

test("readSpotifyRows lit les deux formats et ignore les lignes inutiles", () => {
  const rows = readSpotifyRows([
    { endTime: "2025-03-01 10:00", artistName: "IAM", trackName: "Samuraï", msPlayed: 1000 },
    {
      ts: "2025-03-01T10:00:00Z",
      master_metadata_album_artist_name: "IAM",
      master_metadata_track_name: "Samuraï",
      ms_played: 2000,
    },
    {
      ts: "2025-03-01T10:00:00Z",
      master_metadata_album_artist_name: "IAM",
      master_metadata_track_name: "X",
      incognito_mode: true,
    },
    { ts: "2025-03-01T10:00:00Z", episode_name: "Podcast" },
  ]);
  assert.deepEqual(
    rows.map((row) => row.ms),
    [1000, 2000],
  );
  assert.equal(rows[0].at, rows[1].at);
});

test("une écoute perd la moitié de son poids en 120 jours", () => {
  const taste = buildTaste({ plays: [play("A", "un", 120)], now: NOW });
  assert.ok(Math.abs(taste.songs.get("a|un").heat - 0.5) < 1e-9);
});

test("racine carrée : une boucle ne vaut pas cent écoutes", () => {
  const taste = buildTaste({ plays: Array.from({ length: 100 }, () => play("A", "un", 0)), now: NOW });
  assert.ok(Math.abs(taste.artists.get("a").score - 10) < 1e-9);
});

test("un artiste presque toujours passé pèse moins, et une écoute courte ne compte pas", () => {
  const plays = [play("A", "un", 0), ...Array.from({ length: 9 }, () => play("A", "deux", 0, 5000))];
  const taste = buildTaste({ plays, now: NOW });
  assert.equal(taste.artists.get("a").full, 1);
  assert.ok(Math.abs(taste.artists.get("a").score - (1 - 0.6 * 0.9)) < 1e-9);
});

test("chooseSeeds : artistes différents, bloqués exclus, répétable", () => {
  const taste = buildTaste({ plays: history, now: NOW });
  const options = () => ({ count: 6, blocked: new Set(["vulfpeck"]), random: mulberry32(1), now: NOW });
  const seeds = chooseSeeds(taste, options());
  const names = seeds.map((seed) => seed.entry.key);
  assert.equal(new Set(names).size, 6);
  assert.ok(!names.includes("vulfpeck"));
  assert.deepEqual(
    chooseSeeds(taste, options()).map((seed) => seed.entry.key),
    names,
  );
});

test("chooseSeeds : throwback demande 300 écoutes dans une année passée", () => {
  const old = Array.from({ length: 300 }, () => play("Ancien", "titre", 4 * 365));
  // Écouté moins de 5 fois cette année-là : ne peut pas être choisi
  const recent = Array.from({ length: 9 }, (_, i) => play("Nouveau", `titre ${i}`, i < 4 ? 4 * 365 : 1));
  const seeds = chooseSeeds(buildTaste({ plays: [...old, ...recent], now: NOW }), {
    count: 6,
    blocked: new Set(),
    random: mulberry32(3),
    now: NOW,
  });
  const throwback = seeds.find((seed) => seed.kind === "throwback");
  assert.equal(throwback.year, 2022);
  assert.equal(throwback.entry.name, "Ancien");
});

test("linkNames réunit les deux écritures d'un artiste", async () => {
  const plays = [
    play("ヨルシカ", "a", 1),
    play("ヨルシカ", "b", 1),
    play("ヨルシカ", "c", 1),
    play("Yorushika", "d", 1),
  ];
  const taste = buildTaste({ plays, now: NOW });
  await linkNames({ artist: async () => ({ id: 1, name: "Yorushika" }) }, taste);
  assert.equal(taste.artists.size, 1);
  assert.equal(artistKey(taste, "Yorushika"), "ヨルシカ");
  assert.equal(taste.artists.get("ヨルシカ").full, 4);
  assert.ok(knows(taste, "Yorushika"));
});

test("chooseSeeds : un artiste qui vient d'ouvrir un bloc revient moins, sans être interdit", () => {
  const plays = ["A", "B"].flatMap((name) => Array.from({ length: 9 }, (_, i) => play(name, `t${i}`, 1)));
  const taste = buildTaste({ plays, now: NOW });
  const first = (rested, n) =>
    chooseSeeds(taste, { count: 1, blocked: new Set(), rested, random: mulberry32(n), now: NOW })[0].entry.key;
  const drawn = Array.from({ length: 200 }, (_, n) => first(new Set(["a"]), n)).filter((key) => key === "a").length;
  assert.ok(drawn > 0 && drawn < 50, `${drawn} sur 200`);
  assert.equal(
    chooseSeeds(taste, { count: 2, blocked: new Set(), rested: new Set(["a", "b"]), random: mulberry32(1), now: NOW })
      .length,
    2,
  );
});

test("une écoute choisie par DJ compte moins", () => {
  const score = (weight) => buildTaste({ plays: [{ ...play("A", "un", 0), weight }], now: NOW }).artists.get("a").score;
  assert.ok(score(0.6) < score(1));
});

test("départs en un geste : une année assez écoutée, et ses artistes", () => {
  const plays = [
    ...Array.from({ length: 300 }, (_, i) => play(`Ancien ${i % 10}`, `t${i}`, 4 * 365)),
    ...Array.from({ length: 9 }, (_, i) => play("Nouveau", `t${i}`, 1)),
  ];
  const taste = buildTaste({ plays, now: NOW });
  const starts = chooseStarts(taste, { blocked: new Set(), random: mulberry32(1), now: NOW });
  assert.equal(starts.artist.name, "Nouveau");
  assert.equal(starts.year, 2022);
  const seeds = seedsOfYear(taste, { year: 2022, count: 8, blocked: new Set(["ancien1"]), random: mulberry32(1) });
  assert.equal(new Set(seeds.map(({ entry }) => entry.key)).size, 8);
  assert.ok(seeds.every(({ entry, year }) => /^ancien[^1]$/.test(entry.key) && year === 2022));
});

test("findToReplay : 5, 14 puis 30 jours, jamais un titre choisi, passé ou refusé", () => {
  const now = 1e12;
  const ago = (days) => now - days * DAY;
  const find = (days, more = {}) =>
    findToReplay({
      echoes: days.map((n) => ({ artist: "A", title: "B", at: ago(n) })),
      chosen: new Set(),
      served: {},
      now,
      ...more,
    });
  assert.equal(find([4]), null);
  assert.deepEqual(find([6]), { artist: "A", title: "B" });
  assert.equal(find([20, 10]), null);
  assert.ok(find([30, 15]));
  assert.equal(find([90, 60, 29]), null);
  assert.equal(find([200, 150, 120, 90]), null);
  // Proposé à nouveau depuis, sans être écouté : attendre encore
  assert.equal(find([6], { served: { "a|b": ago(1) } }), null);
  assert.equal(find([6], { chosen: new Set(["a|b"]) }), null);
  assert.equal(find([6], { away: new Set(["a|b"]) }), null);
  assert.equal(find([6], { blocked: new Set(["a"]) }), null);
  const two = [
    { artist: "A", title: "B", at: ago(6) },
    { artist: "C", title: "D", at: ago(9) },
  ];
  assert.equal(find([], { echoes: two })?.artist, "C");
});

test("findToReplay : une découverte réécoutée le jour même revient quand même 5 jours après", () => {
  const ago = (days) => NOW - days * DAY;
  // Aurral donne la plus récente d'abord
  const echoes = [6, 6.2, 6.5, 6.9].map((days) => ({ artist: "A", title: "B", at: ago(days) }));
  const find = (more = {}) => findToReplay({ echoes, chosen: new Set(), served: {}, now: NOW, ...more });
  assert.deepEqual(find(), { artist: "A", title: "B" });
  assert.equal(find({ now: ago(2) }), null);
  // Deux retours distincts comptent toujours pour deux
  assert.equal(find({ echoes: [...echoes, { artist: "A", title: "B", at: ago(20) }] }), null);
});
