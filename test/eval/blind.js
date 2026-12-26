// Comparaison à l'aveugle : 12 paires de blocs, 0.3.1 contre la version de travail, côtés tirés au sort.
// Usage : npm run blind [-- --seed 2]                écrit dist/blind.html (à envoyer) et dist/blind-key.json (à garder)
//         npm run blind -- --read resultats.txt      compare les réponses à la clé
import { randomInt } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { mulberry32 } from "../random.js";
import { page, readResults, verdict } from "./blind-page.js";
import { createReplay } from "./replay.js";
import { loadPlugin } from "./version.js";

const { values: options } = parseArgs({
  options: { seed: { type: "string", default: "1" }, read: { type: "string" } },
});
const DIST = path.resolve(import.meta.dirname, "../../dist");
const KEY = path.join(DIST, "blind-key.json");
const NOW = Date.UTC(2026, 11, 26);

if (options.read) {
  const key = JSON.parse(await readFile(KEY, "utf8"));
  const result = verdict(readResults(await readFile(options.read, "utf8")), key);
  console.log(result.lines.join("\n"));
  process.exit(result.passed ? 0 : 1);
}

const replay = createReplay({ record: true });
const number = Number(options.seed);
const seeds = JSON.parse(await readFile(new URL("seeds.json", import.meta.url), "utf8"));

async function block(plugin, name, isNew) {
  const fetchImpl = replay.forRun();
  const now = () => NOW;
  const deezer = plugin.createDeezer({ fetchImpl, now });
  const sound = isNew ? plugin.createReccoBeats({ fetchImpl, now, waitMs: 600_000 }) : null;
  const similar = isNew ? plugin.createListenBrainz({ fetchImpl, now, sleep: async () => {} }) : null;
  const built = await plugin.buildBlock({
    deezer,
    taste: plugin.buildTaste({ plays: [], now: NOW }),
    seed: await deezer.artist(name),
    kind: "taste",
    discovery: 0.6,
    used: { artists: new Set(), songs: new Set() },
    blocked: new Set(),
    avoid: new Set(),
    random: mulberry32(number),
    sound,
    similar,
  });
  if (sound?.ok() === false || similar?.ok() === false)
    throw new Error(`${name} : un service n'a pas répondu, relancer`);
  if (built?.tracks.length !== 5) throw new Error(`${name} : bloc incomplet`);
  return built.tracks.map(({ id, artist, title }) => ({ id, artist, title }));
}

const [before, after] = [await loadPlugin("0.3.1"), await loadPlugin()];
const pairs = [];
// L'un après l'autre : les services ne sont pas pressés
for (const { name } of seeds)
  pairs.push({ name, old: await block(before, name, false), new: await block(after, name, true) });
// Ordre des paires et côtés tirés au sort
for (let i = pairs.length - 1; i > 0; i -= 1) {
  const j = randomInt(i + 1);
  [pairs[i], pairs[j]] = [pairs[j], pairs[i]];
}
const drawn = pairs.map((pair) => ({ ...pair, side: randomInt(2) ? "A" : "B" }));
await mkdir(DIST, { recursive: true });
await writeFile(
  path.join(DIST, "blind.html"),
  page(drawn.map((pair) => (pair.side === "A" ? { A: pair.new, B: pair.old } : { A: pair.old, B: pair.new }))),
);
await writeFile(KEY, JSON.stringify({ seed: number, sides: drawn.map((pair) => pair.side), pairs: drawn }, null, 2));
console.log(`dist/blind.html : ${drawn.length} paires`);
