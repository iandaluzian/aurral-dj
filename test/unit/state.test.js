import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { loadState, readObject, update, updateState, userFile, writeJson } from "../../lib/state.js";

let folder;
before(async () => {
  folder = await mkdtemp(path.join(tmpdir(), "dj-"));
});
after(() => rm(folder, { recursive: true }));
const input = (id) => ({ dataFolder: folder, user: { id } });

test("20 écritures parallèles : aucune perdue", async () => {
  const file = path.join(folder, "compteur.json");
  await Promise.all(
    Array.from({ length: 20 }, () =>
      update(file, { n: 0 }, async (value) => {
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 3));
        value.n += 1;
      }),
    ),
  );
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { n: 20 });
  assert.deepEqual(
    (await readdir(folder)).filter((name) => name.endsWith(".tmp")),
    [],
  );
});

test("une modification qui échoue ne bloque pas la suivante", async () => {
  const file = path.join(folder, "echec.json");
  await assert.rejects(
    update(file, {}, () => Promise.reject(new Error("raté"))),
    /raté/,
  );
  assert.deepEqual(await update(file, {}, (value) => Object.assign(value, { ok: 1 })), { ok: 1 });
});

test("état absent : valeurs par défaut", async () => {
  assert.deepEqual(await loadState(input(1)), {
    blocked: [],
    recent: [],
    playlistId: null,
    session: null,
    discovery: "balanced",
  });
});

test("les champs inconnus d'une autre version sont gardés", async () => {
  await writeJson(userFile(input(2), "state.json"), { blocked: [{ name: "A" }], misfits: [1] });
  await updateState(input(2), (state) => {
    state.recent = ["a|b"];
  });
  const saved = JSON.parse(await readFile(userFile(input(2), "state.json"), "utf8"));
  assert.deepEqual(saved.misfits, [1]);
  assert.deepEqual(saved.blocked, [{ name: "A" }]);
});

test("fichier illisible : renommé, jamais supprimé", async () => {
  for (const [name, content] of [
    ["casse.json", '{"a":'],
    ["null.json", "null"],
    ["liste.json", "[1]"],
  ]) {
    await writeFile(path.join(folder, name), content);
    assert.deepEqual(await readObject(path.join(folder, name), { vide: true }, { now: () => 42 }), { vide: true });
    assert.equal(await readFile(path.join(folder, `${name}.broken-42`), "utf8"), content);
  }
});
