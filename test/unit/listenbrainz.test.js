import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY } from "../../lib/config.js";
import { createListenBrainz } from "../../lib/listenbrainz.js";

const mbid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const songs = [
  { artist: "Un", title: "Peg (2010 Remaster)" },
  { artist: "Deux", title: "Aja" },
];

/**
 * Un ListenBrainz inventé : `answer(route, corps, numéro)` renvoie des lignes ou une Response.
 * @param {(route: string, body: any, count: number) => any} answer
 */
function fake(answer, options = {}) {
  /** @type {{ route: string, body: any, at: number, headers: any }[]} */
  const calls = [];
  let clock = 0;
  const similar = createListenBrainz({
    sleep: async (ms) => {
      clock += ms;
    },
    fetchImpl: /** @type {any} */ (
      async (url, { body, headers }) => {
        const route = new URL(url).pathname.split("/")[1];
        calls.push({ route, body: JSON.parse(body), at: clock, headers });
        const reply = await answer(route, JSON.parse(body), calls.length);
        return reply instanceof Response ? reply : new Response(JSON.stringify(reply));
      }
    ),
    ...options,
  });
  return { similar, calls };
}
const lookupRows = (body) =>
  body
    .map((item, index) => ({
      index,
      artist_credit_arg: item.artist_credit_name,
      recording_arg: item.recording_name,
      recording_mbid: mbid(index + 1),
    }))
    .reverse(); // dans le désordre, comme en vrai
const row = (reference, artist, title, score) => ({
  reference_mbid: mbid(reference),
  artist_credit_name: artist,
  recording_name: title,
  score,
});
const good = (route, body) => {
  if (route === "acr-lookup") return lookupRows(body);
  if (route === "similar-recordings") return [row(1, "A", "a", 100), row(1, "B", "b", 25), row(2, "C", "c", 7)];
  return [row(1, "B", "b", 2000), row(1, "D", "d", 500)];
};

test("3 appels en tout, un par seconde, avec un contact public", async () => {
  const { similar, calls } = fake(good);
  await similar.prepare(songs);
  assert.deepEqual(
    calls.map(({ route }) => route),
    ["acr-lookup", "similar-recordings", "mlhd-similar-recordings"],
  );
  assert.deepEqual([calls[1].at - calls[0].at, calls[2].at - calls[1].at], [1000, 1000]);
  assert.equal(calls[0].body[0].recording_name, "Peg");
  assert.match(calls[0].headers["User-Agent"], /^aurral-dj\/\S+ \( https:\/\/github\.com\//);
  assert.equal(similar.ok(), true);
});

test("meilleure des deux listes, 1 pour le premier de chaque référence", async () => {
  const { similar } = fake(good);
  await similar.prepare(songs);
  assert.deepEqual(similar.around(songs[0]), [
    { artist: "A", title: "a", s: 1 },
    { artist: "B", title: "b", s: 1 },
    { artist: "D", title: "d", s: 0.5 },
  ]);
  assert.deepEqual(similar.around(songs[1]), [{ artist: "C", title: "c", s: 1 }]);
  assert.deepEqual(similar.around({ artist: "Autre", title: "x" }), []);
});

test("cache de 30 jours", async () => {
  let time = 1e12;
  const { similar, calls } = fake(good, { now: () => time });
  await similar.prepare(songs);
  await similar.prepare(songs);
  assert.equal(calls.length, 3);
  time += 31 * DAY;
  await similar.prepare(songs);
  assert.equal(calls.length, 6);
});

for (const [name, answer] of /** @type {[string, () => any][]} */ ([
  ["lent", () => Promise.reject(new DOMException("trop long", "TimeoutError"))],
  ["erreur 500", () => new Response("oups", { status: 500 })],
  ["illisible", () => new Response("<html>")],
  ["pas une liste", () => ({ error: "non" })],
]))
  test(`${name} : aucune erreur levée, rien de retenu, arrêt après 2 échecs`, async () => {
    const { similar, calls } = fake(answer);
    for (let i = 0; i < 4; i += 1) await similar.prepare(songs);
    assert.equal(calls.length, 2);
    assert.equal(similar.ok(), false);
    assert.deepEqual(similar.around(songs[0]), []);
    assert.deepEqual(similar.cache, {});
  });

test("réponse vide : aucun voisin, et ce n'est pas une panne", async () => {
  const { similar, calls } = fake(() => []);
  await similar.prepare(songs);
  assert.equal(calls.length, 1);
  assert.equal(similar.ok(), true);
  assert.deepEqual(similar.around(songs[0]), []);
});

test("lignes abîmées ignorées", async () => {
  const { similar } = fake((route, body) =>
    route === "acr-lookup"
      ? [null, 5, { index: 9 }, { ...lookupRows(body)[0], recording_mbid: "../x" }, ...lookupRows(body)]
      : [null, row(1, "A", "a", "beaucoup"), row(1, null, "a", 5), row(8, "A", "a", 5), row(1, "Bon", "titre", 5)],
  );
  await similar.prepare(songs);
  assert.deepEqual(similar.around(songs[0]), [{ artist: "Bon", title: "titre", s: 1 }]);
});

test("une seule des deux listes : utilisée, mais pas gardée 30 jours", async () => {
  const { similar, calls } = fake((route, body) =>
    route === "mlhd-similar-recordings" ? new Response("", { status: 503 }) : good(route, body),
  );
  await similar.prepare(songs);
  assert.equal(similar.around(songs[0]).length, 2);
  await similar.prepare(songs);
  assert.ok(calls.length > 3);
});
