import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import plugin, { checkText } from "../../index.js";
import { MISFITS_KEPT } from "../../lib/config.js";
import { keepSessions } from "../../lib/history.js";
import { saveCheck } from "../../lib/listening.js";
import { loadState, updateState } from "../../lib/state.js";
import manifest from "../../manifest.json" with { type: "json" };

const text = "Un titre assez long pour la limite ".repeat(6).trim();
const songs = Array.from({ length: 5 }, () => ({ artist: text, title: text }));

async function withInput(work, username = "x") {
  const dataFolder = await mkdtemp(path.join(tmpdir(), "dj-"));
  try {
    await work({ dataFolder, page: "home", user: { id: 1, username } });
  } finally {
    await rm(dataFolder, { recursive: true });
  }
}
const fill = (input) =>
  updateState(input, (state) => {
    state.blocked = Array.from({ length: 60 }, (_, i) => ({ name: i ? `Artiste ${i}` : "!!!" }));
    state.playlistId = "p";
    state.session = {
      at: 5,
      request: "",
      blocks: Array.from({ length: 12 }, (_, i) => ({
        seed: i ? { id: i, name: "Vulfpeck" } : null,
        title: `Bloc ${i}`,
        detail: "Parce que.",
        tracks: songs,
      })),
    };
    state.misfits = Array.from({ length: 20 }, () => ({
      at: 1,
      title: text,
      why: "odd",
      note: text.slice(0, 200),
      songs,
    }));
  });

// Limites d'Aurral : pluginContract.ts
function checkLimits({ header, sections }) {
  assert.ok(sections.length <= 12);
  assert.ok((header.actions ?? []).length <= 3);
  for (const section of sections) {
    const items = section.items ?? [];
    assert.ok(items.length <= (section.type === "text" ? 30 : 50), section.id);
    if (section.body) assert.ok(section.body.length <= 4000);
    for (const item of items) {
      assert.ok(item.id && item.id.length <= 120);
      if (section.type === "text") {
        assert.ok(item.label.length <= 80, item.label);
        assert.ok(item.value.length <= 500);
      } else {
        assert.ok(item.title.length <= 200);
        if (item.detail !== undefined) assert.ok(item.detail && item.detail.length <= 300, item.detail);
        assert.ok((item.actions ?? []).length <= 3);
      }
    }
  }
  for (const action of sections.flatMap((section) => (section.items ?? []).flatMap((item) => item.actions ?? [])))
    assert.ok(
      manifest.actions.some((declared) => declared.id === action.id),
      action.id,
    );
  assert.ok(JSON.stringify({ header, sections }).length < 512 * 1024);
}

test("page vide et page pleine tiennent dans les limites d'Aurral", () =>
  withInput(async (input) => {
    checkLimits(await plugin.page(input));
    await fill(input);
    await saveCheck(input, { at: 1, text: "24 songs" });
    const page = await plugin.page(input);
    checkLimits(page);
    assert.deepEqual(
      page.sections.map((section) => section.id),
      ["start", "session", "playback", "taste", "marked", "blocked"],
    );
  }));

test("le texte du diagnostic tient dans une ligne de la page", () => {
  const worst = checkText({
    songs: 24,
    full: 10,
    none: 10,
    slow: 10,
    slowThenFull: 10,
    refused: 10,
    unknown: 10,
    notReached: 10,
    refusedAfter: 10,
    medianMs: 88_888,
    slowestRefusalMs: 49.6,
    fastestNoMatchMs: 5499.6,
  });
  assert.ok(worst.length <= 300, String(worst.length));
  assert.match(worst, /Refused at once after 10 lookups \(50 ms\): stalled searches/);
});

test("Bad mix note le bloc, sans raison obligatoire, et garde 20 marques", () =>
  withInput(async (input) => {
    await fill(input);
    const mark = (values) => plugin.actions.misfit({ ...input, payload: { at: 5, block: 3 }, values });
    await mark({ why: "familiar", note: "  trop connu  " });
    await mark(undefined);
    await mark({ why: "constructor" });
    const { misfits } = await loadState(input);
    assert.equal(misfits.length, MISFITS_KEPT);
    assert.deepEqual(
      misfits.slice(0, 3).map((item) => [item.title, item.why, item.note]),
      [
        ["Bloc 3", null, ""],
        ["Bloc 3", null, ""],
        ["Bloc 3", "familiar", "trop connu"],
      ],
    );
    await assert.rejects(plugin.actions.misfit({ ...input, payload: { at: 4, block: 3 } }), /older session/);
    await assert.rejects(plugin.actions.misfit({ ...input, payload: { at: 5, block: 99 } }), /older session/);
  }));

test("saisies refusées : identifiant, nom, chemin", () =>
  withInput(async (input) => {
    for (const id of ["../x", 0, -1, 1.5])
      await assert.rejects(
        async () => plugin.actions.more({ ...input, payload: { id, name: "IAM" } }),
        /Unknown artist/,
      );
    for (const name of ["", "x".repeat(201)])
      await assert.rejects(plugin.actions.never({ ...input, payload: { name } }), /Unknown artist/);
  }));

test("un nom d'utilisateur qui sort du dossier ne lit rien", () =>
  withInput(async (input) => {
    const page = await plugin.page(input);
    assert.match(page.sections.find((section) => section.id === "taste").body, /Not added/);
  }, "../.."));

test("le manifeste propose les mêmes raisons que le code", async () => {
  const { MISFIT_REASONS } = await import("../../lib/config.js");
  const field = manifest.actions.find((action) => action.id === "misfit").fields[0];
  assert.deepEqual(Object.fromEntries(field.options.map(({ value, label }) => [value, label])), MISFIT_REASONS);
  assert.ok(manifest.uses.every((line) => line.length <= 80));
});

test("page des sessions passées : dans les limites d'Aurral, avec la session d'avant la mise à jour", () =>
  withInput(async (input) => {
    checkLimits(await plugin.page({ ...input, page: "history" }));
    await fill(input);
    const { session } = await loadState(input);
    await keepSessions(
      input,
      Array.from({ length: 15 }, (_, i) => ({ ...session, at: 100 + i })),
    );
    const page = await plugin.page({ ...input, page: "history" });
    checkLimits(page);
    assert.equal(page.sections.length, 10);
    assert.deepEqual(page.sections[0].items[0].actions[0].payload, { at: 5, block: 0 });
  }));

test("Save block : une nouvelle playlist, sans téléchargement ; bloc inconnu refusé", (t) =>
  withInput(async (input) => {
    await fill(input);
    const sent = [];
    t.mock.method(globalThis, "fetch", async (_url, options) => {
      if (options.body) sent.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ playlistId: "neuve" }));
    });
    const call = { ...input, userApi: { url: "http://aurral.test", key: "k" } };
    const result = await plugin.actions.save({ ...call, payload: { at: 5, block: 1 } });
    assert.equal(result.destination.playlistId, "neuve");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].downloadMissing, false);
    assert.equal(sent[0].tracks.length, 5);
    const page = await plugin.page({ ...input, page: "history" });
    assert.match(page.sections[0].items[1].detail, /^Saved\./);
    await assert.rejects(plugin.actions.save({ ...call, payload: { at: 4, block: 1 } }), /too old/);
    assert.equal((await loadState(input)).playlistId, "p");
  }));

test("départs en un geste : absents au début, sans artiste bloqué", () =>
  withInput(async (input) => {
    const quick = async () => (await plugin.page(input)).sections.find(({ id }) => id === "quick")?.items ?? [];
    assert.deepEqual(await quick(), []);
    await updateState(input, (state) => {
      state.starts = { artist: { id: 1, name: "Vulfpeck" }, year: 2019, fresh: true };
    });
    checkLimits(await plugin.page(input));
    assert.deepEqual(
      (await quick()).map(({ title }) => title),
      ["Around Vulfpeck", "Back to 2019", "Nearly all new"],
    );
    await updateState(input, (state) => {
      state.blocked = [{ name: "Vulfpeck" }];
    });
    assert.equal((await quick()).length, 2);
  }));
