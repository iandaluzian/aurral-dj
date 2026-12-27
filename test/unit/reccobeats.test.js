import assert from "node:assert/strict";
import { test } from "node:test";
import { createReccoBeats } from "../../lib/reccobeats.js";

const song = (n) => ({ isrc: `FRABC26000${String(n).padStart(2, "0")}` });
const row = (n, more = {}) => ({
  ...song(n),
  tempo: 117.4,
  key: 9,
  mode: 0,
  loudness: -9.7,
  energy: 0.912,
  acousticness: 0,
  danceability: 0.704,
  ...more,
});

/** @param {(ids: string[]) => any} answer */
function fake(answer, options = {}) {
  /** @type {string[][]} */
  const calls = [];
  const fetchImpl = /** @type {any} */ (
    async (url) => {
      const ids = new URL(url).searchParams.get("ids")?.split(",") ?? [];
      calls.push(ids);
      const reply = await answer(ids);
      return reply instanceof Response ? reply : new Response(JSON.stringify(reply));
    }
  );
  return { sound: createReccoBeats({ fetchImpl, ...options }), calls };
}

test("un appel pour 30 titres, seulement des codes publics, et le cache ensuite", async () => {
  const { sound, calls } = fake(() => ({ content: [row(1), row(1, { tempo: 60 })] }));
  const songs = Array.from({ length: 40 }, (_, n) => song(n));
  await Promise.all([sound.prepare(songs), sound.prepare(songs)]);
  await sound.prepare([...songs, { isrc: undefined }, { isrc: "x&y" }, {}]);
  assert.deepEqual(
    calls.map((ids) => ids.length),
    [30, 10],
  );
  assert.deepEqual(sound.of(song(1)), {
    bpm: 117,
    key: 9,
    mode: 0,
    gain: -12,
    energy: 0.91,
    acoustic: 0,
    bright: null,
    dance: 0.7,
  });
  assert.equal(sound.of(song(2)), null);
});

test("valeurs absurdes ignorées", async () => {
  const { sound } = fake(() => ({
    content: [null, row(1, { key: -1, loudness: "fort", energy: 7, acousticness: "0" }), row(2, { tempo: 0 })],
  }));
  await sound.prepare([song(1), song(2)]);
  assert.deepEqual(sound.of(song(1)), {
    bpm: 117,
    key: null,
    mode: 0,
    gain: null,
    energy: null,
    acoustic: null,
    bright: null,
    dance: 0.7,
  });
  assert.equal(sound.of(song(2)), null);
});

for (const [name, answer] of /** @type {[string, () => any][]} */ ([
  ["lent", () => Promise.reject(new DOMException("trop long", "TimeoutError"))],
  ["erreur 500", () => new Response("oups", { status: 500 })],
  ["illisible", () => new Response("<html>")],
  ["sans liste", () => ({})],
]))
  test(`${name} : aucune erreur levée, rien de retenu, arrêt après 2 échecs`, async () => {
    const { sound, calls } = fake(answer);
    for (let i = 0; i < 4; i += 1) await sound.prepare([song(1)]);
    assert.equal(calls.length, 2);
    assert.equal(sound.ok(), false);
    assert.equal(sound.of(song(1)), null);
  });

test("service lent : l'attente totale est limitée, la réponse sert quand elle arrive", async () => {
  /** @type {(() => void)[]} */
  const release = [];
  const { sound } = fake(() => new Promise((resolve) => release.push(() => resolve({ content: [row(1)] }))), {
    waitMs: 40,
  });
  const began = performance.now();
  await Promise.all([sound.prepare([song(1)]), sound.prepare([song(1)])]);
  for (let i = 2; i < 10; i += 1) await sound.prepare([song(i)]);
  assert.ok(performance.now() - began < 400);
  assert.equal(sound.of(song(1)), null);
  for (const go of release) go();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(sound.of(song(1))?.bpm, 117);
});

test("une fiche de 0.4.0, sans `dance`, sert encore puis est complétée", async () => {
  const { isrc } = song(1);
  const old = { at: Date.now(), bpm: 100, key: 2, mode: 1, gain: -9, energy: 0.5, acoustic: 0.1, bright: 0.4 };
  const cache = { [isrc]: old };
  const { sound, calls } = fake(() => ({ content: [row(1)] }), { cache });
  assert.equal(sound.of(song(1))?.bpm, 100);
  assert.equal(sound.of(song(1))?.dance, null);
  await sound.prepare([song(1)]);
  await sound.prepare([song(1)]);
  assert.equal(calls.length, 1);
  assert.equal(sound.of(song(1))?.dance, 0.7);
});
