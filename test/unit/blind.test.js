import assert from "node:assert/strict";
import { test } from "node:test";
import { page, readResults, verdict } from "../eval/blind-page.js";

const songs = (side) =>
  Array.from({ length: 5 }, (_, i) => ({ id: i + 1, artist: `<b>${side}</b>`, title: `Titre ${i + 1}` }));
const pairs = Array.from({ length: 12 }, (_, i) => ({
  name: `Artiste ${i}`,
  new: songs("neuf"),
  old: songs("ancien"),
}));
const key = { sides: pairs.map((_, i) => (i % 2 ? "B" : "A")), pairs };
// `wins` : la nouvelle version gagne ces paires, `same` : égalités, sinon 0.3.1
const answers = (wins, same = 0, mark = 4) =>
  key.sides
    .map((side, i) => {
      const other = side === "A" ? "B" : "A";
      const better = i < wins ? side : i < wins + same ? "same" : other;
      const marks = side === "A" ? `A ${mark} B 3` : `A 3 B ${mark}`;
      return `${i + 1}: ${better}, marks ${marks}`;
    })
    .join("\n");
const judge = (text) => verdict(readResults(text), key);

test("la page ne révèle rien : ni version, ni artiste de départ, noms échappés", () => {
  const html = page(pairs.map((pair) => ({ A: pair.new, B: pair.old })));
  assert.doesNotMatch(html, /0\.3\.1|0\.4\.0|Artiste \d/);
  assert.doesNotMatch(html, /<b>neuf/);
  assert.equal(html.match(/<iframe /g)?.length, 120);
});

test("réussi à partir de 9 points, une égalité compte moitié", () => {
  assert.equal(judge(answers(9)).passed, true);
  assert.equal(judge(answers(8, 2)).points, 9);
  assert.equal(judge(answers(8, 1)).passed, false);
});

test("plus de 2 nouveaux blocs sous 3 : pas réussi", () => {
  assert.equal(judge(answers(12, 0, 2)).weak, 12);
  assert.equal(judge(answers(12, 0, 2)).passed, false);
});

test("réponse manquante : pas réussi ; titres cochés retrouvés du bon côté", () => {
  assert.equal(judge(answers(12).split("\n").slice(1).join("\n")).passed, false);
  const text = answers(12).replace("1: A, marks A 4 B 3", "1: A, marks A 4 B 3, wrong A2 B5");
  assert.match(judge(text).lines[0], /nouvelle .* - Titre 2 ; 0\.3\.1 .* - Titre 5/);
});
