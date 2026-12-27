import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadListening } from "../../lib/listening.js";
import { nextBlock, shuffleOff, stepsToNext } from "../../lib/player.js";
import { updateState } from "../../lib/state.js";

const track = (block, n) => ({ artist: `Artiste ${block}${n}`, title: `Titre ${block}${n}` });
const session = /** @type {any} */ ({
  at: 1,
  request: "",
  // Le troisième bloc n'a que 4 titres
  blocks: [5, 5, 4, 5].map((size, block) => ({
    title: `Bloc ${block}`,
    tracks: Array.from({ length: size }, (_, n) => track(block, n)),
  })),
});

test("titres à passer jusqu'au bloc suivant", () => {
  assert.equal(stepsToNext(session, track(0, 1)), 4);
  assert.equal(stepsToNext(session, track(1, 4)), 1);
  assert.equal(stepsToNext(session, track(2, 0)), 4);
  assert.equal(stepsToNext(session, track(3, 0)), "last");
  assert.equal(stepsToNext(session, { artist: "Autre", title: "Titre" }), "absent");
  assert.equal(stepsToNext(session, null), "absent");
  assert.equal(stepsToNext(null, track(0, 0)), "absent");
});

/** Un faux Aurral : `state` du lecteur, `status` de la réponse aux commandes. */
async function withPlayer(t, { state, status = 200 }, work) {
  /** @type {any[]} */
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.includes("/previews")) {
      sent.push(new URL(url).searchParams.get("trackName"));
      return new Response(null, { status: 204 });
    }
    if (options.method !== "POST") return new Response(JSON.stringify({ state }));
    sent.push(JSON.parse(options.body).command);
    return new Response("{}", { status });
  });
  const dataFolder = await mkdtemp(path.join(tmpdir(), "dj-"));
  const input = { dataFolder, user: { id: 1 }, userApi: { url: "http://aurral.test/api", key: "k" } };
  try {
    await updateState(input, (saved) => {
      saved.session = session;
    });
    await work(input, sent);
  } finally {
    await rm(dataFolder, { recursive: true });
  }
}
const noWait = { sleep: async () => {} };
const next = { type: "next" };
const straight = { type: "set_shuffle", enabled: false };

test("bloc suivant : coupe d'abord la lecture aléatoire, note le saut", (t) =>
  withPlayer(t, { state: { track: track(0, 3), isShuffleEnabled: true } }, async (input, sent) => {
    assert.equal((await nextBlock(input, noWait)).message, "Now playing: Bloc 1.");
    assert.deepEqual(sent, [straight, "Titre 10", next, next]);
    assert.ok(Date.now() - ((await loadListening(input)).jumpAt ?? 0) < 5000);
  }));

test("dernier bloc : aucune commande", (t) =>
  withPlayer(t, { state: { track: track(3, 2), isShuffleEnabled: false } }, async (input, sent) => {
    assert.match((await nextBlock(input, noWait)).message, /last block/);
    assert.deepEqual(sent, []);
  }));

test("autre titre ou aucun lecteur : message clair", (t) =>
  withPlayer(t, { state: null }, async (input, sent) => {
    await assert.rejects(nextBlock(input, noWait), /Start your DJ playlist first/);
    await shuffleOff(input);
    assert.deepEqual(sent, []);
  }));

test("commandes refusées : le dire, et ne jamais empêcher Start", (t) =>
  withPlayer(t, { state: { track: track(0, 3), isShuffleEnabled: true }, status: 403 }, async (input) => {
    await assert.rejects(nextBlock(input, noWait), /isn't allowed to control the player/);
    await shuffleOff(input);
  }));
