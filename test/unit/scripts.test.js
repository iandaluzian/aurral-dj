import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { problems } from "../../scripts/privacy.js";
import { newer, outline } from "../../scripts/release-check.js";

test("données privées refusées", () => {
  const mail = ["quelqu.un", "exemple.fr"].join("@");
  const address = [192, 168, 1, 20].join(".");
  assert.deepEqual(problems("a.md", `écrire à ${mail}`), ["adresse e-mail"]);
  assert.deepEqual(problems("a.md", `http://${address}:3001`), ["adresse IP privée"]);
  assert.deepEqual(problems("x/Streaming_History_Audio_1.json", "[]"), ["export Spotify"]);
  assert.deepEqual(problems("a.json", `[{ "${"ms_" + "played"}": 1 }]`), ["écoutes Spotify"]);
  assert.deepEqual(problems("a.js", "", 200_001), ["plus de 200 Ko"]);
  assert.deepEqual(problems("a.js", "127.0.0.1, 3.5.2, x@users.noreply.github.com, @types/node"), []);
});

test("une version d'essai ou plus ancienne n'est pas publiable", () => {
  assert.equal(newer("0.4.0", "0.3.1"), true);
  assert.equal(newer("0.10.0", "0.9.9"), true);
  assert.equal(newer("0.3.1", "0.3.1"), false);
  assert.equal(newer("0.3.9", "0.4.0"), false);
  assert.equal(newer("0.4.0-test.6", "0.3.1"), false);
});

test("les deux README ont le même plan, les mêmes commandes et les mêmes liens", async () => {
  const [english, french] = await Promise.all(
    ["README.md", "README.fr.md"].map((name) => readFile(new URL(`../../${name}`, import.meta.url), "utf8")),
  );
  assert.deepEqual(outline(english), outline(french));
});
