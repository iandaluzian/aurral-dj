import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import { excludedSongs, openLibrary, playEvents } from "../../lib/aurral.js";

const root = new URL("../../", import.meta.url);

test("aucune route d'Aurral qui lance un téléchargement", async () => {
  const code = await readFile(new URL("lib/aurral.js", root), "utf8");
  assert.doesNotMatch(code, /\bPUT\b/);
  assert.doesNotMatch(code, /playlists[^\n"`]*\/tracks/);
  assert.equal(code.match(/downloadMissing/g).length, 1);
  assert.match(code, /downloadMissing: false/);
});

test("lib/aurral.js est le seul fichier qui appelle Aurral", async () => {
  const files = (await readdir(new URL("lib/", root)))
    .map((name) => `lib/${name}`)
    .filter((name) => name !== "lib/aurral.js");
  for (const name of [...files, "index.js"])
    assert.doesNotMatch(await readFile(new URL(name, root), "utf8"), /userApi/, name);
});

test("bibliothèque : une liste d'artistes, puis les titres de quelques-uns, 10 au plus", async (t) => {
  /** @type {string[]} */
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push(`${options.method ?? "GET"} ${new URL(url).pathname} ${options.body ?? ""}`.trim());
    const body = options.body
      ? { tracks: [{ title: `Titre ${JSON.parse(options.body).artistId}` }] }
      : Array.from({ length: 20 }, (_, i) => ({ id: String(i), artistName: `Artiste ${i}` }));
    return new Response(JSON.stringify(body));
  });
  const input = { userApi: { url: "http://aurral.test", key: "k" } };
  const library = await openLibrary(input);
  await library.load(["Inconnu", "ARTISTE 3", "Artiste 4", "Artiste 5"], 2);
  assert.equal(library.has({ artist: "Artiste 3", title: "Titre 3" }), true);
  assert.equal(library.has({ artist: "Artiste 5", title: "Titre 5" }), false);
  assert.deepEqual(calls, [
    "GET /library/artists",
    'POST /library/tracks/queue {"artistId":"3","limit":100}',
    'POST /library/tracks/queue {"artistId":"4","limit":100}',
  ]);
  // Déjà lus : pas une seconde fois, et jamais plus de 10 artistes par session
  await library.load(Array.from({ length: 20 }, (_, i) => `Artiste ${i}`));
  assert.equal(calls.length, 1 + 10);
});

test("bibliothèque injoignable : vide, sans erreur", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => new Response("{}", { status: 500 }));
  const library = await openLibrary({ userApi: { url: "http://aurral.test", key: "k" } });
  await library.load(["A"]);
  assert.equal(library.has({ artist: "A", title: "B" }), false);
});

test("tout l'historique d'Aurral est lu, 100 écoutes à la fois, 2100 au plus", async (t) => {
  let total = 250;
  t.mock.method(globalThis, "fetch", async (url) => {
    const query = new URL(url).searchParams;
    const from = Number(query.get("offset"));
    const length = Math.max(0, Math.min(100, Number(query.get("limit")), total - from));
    return new Response(JSON.stringify({ events: Array.from({ length }, (_, i) => ({ id: from + i })) }));
  });
  const input = { userApi: { url: "http://aurral.test", key: "k" } };
  for (const [plays, read] of [
    [0, 0],
    [100, 100],
    [250, 250],
    [9999, 2100],
  ]) {
    total = plays;
    assert.equal((await playEvents(input)).length, read);
  }
});

test("titres exclus des goûts dans Aurral ; route inconnue : aucun", async (t) => {
  const input = { userApi: { url: "http://aurral.test", key: "k" } };
  let answer = new Response(JSON.stringify(['track:["bill evans","peace piece"]', "playlist:12"]));
  t.mock.method(globalThis, "fetch", async () => answer);
  assert.deepEqual([...(await excludedSongs(input))], ["billevans|peacepiece"]);
  answer = new Response("{}", { status: 404 });
  assert.equal((await excludedSongs(input)).size, 0);
});
