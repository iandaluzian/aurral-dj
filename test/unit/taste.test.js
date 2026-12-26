import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { artistKey, buildTaste, chooseSeeds, knows, linkNames, readSpotifyRows } from "../../lib/taste.js";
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
