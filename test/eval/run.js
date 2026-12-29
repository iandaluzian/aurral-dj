// Mesure les blocs sur les 12 artistes de l'évaluation, sans aucune donnée de goût.
// Usage : npm run eval -- [--record] [--version 0.3.1] [--tastes]
// --tastes : 36 artistes de genres éloignés de ceux qui ont servi aux réglages. Aucun seuil : c'est un constat.
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { mulberry32 } from "../random.js";
import { eligibleLists, keptLists, mean, measureBlock } from "./measures.js";
import { createReplay } from "./replay.js";
import { loadPlugin } from "./version.js";

const { values: options } = parseArgs({
  options: {
    record: { type: "boolean", default: false },
    "no-lb": { type: "boolean", default: false },
    version: { type: "string" },
    tastes: { type: "boolean", default: false },
    verbose: { type: "boolean", default: false },
  },
});
const NOW = Date.UTC(2026, 11, 26); // date fixe : rejouer donne toujours le même résultat
const RANDOM_SEEDS = [1, 2, 3];
const GATES = { complete: 36, junk: 0, support: 0.75, loudness: 2.5, era: 8 };
if (options["no-lb"]) Object.assign(GATES, { support: 0.7, era: 9 });
const API = "https://api.deezer.com";

const plugin = await loadPlugin(options.version);
const replay = createReplay({ record: options.record });
const seeds = JSON.parse(
  await readFile(new URL(options.tastes ? "tastes.json" : "seeds.json", import.meta.url), "utf8"),
);

async function get(route, params = {}) {
  const url = new URL(API + route);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  for (let attempt = 0; ; attempt += 1) {
    const body = await (await replay.forRun()(url)).json();
    if (!body.error) return body.data ?? body;
    if (attempt === 3) throw new Error(`Deezer: ${body.error.message} (${route})`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

// Le plugin ne voit que les playlists paires parmi les 20 premières : toutes les autres le jugent
const evenLists = (deezer) => ({
  ...deezer,
  lists: (seed) => deezer.lists(seed, { keep: (number) => number % 2 === 0 }),
});

/** Un `fetch` qui note dans `read` les playlists demandées. */
const watched = (read) => {
  const answer = replay.forRun();
  return (url, init) => {
    const id = /\/playlist\/(\d+)\/tracks/.exec(String(url))?.[1];
    if (id) read.add(Number(id));
    return answer(url, init);
  };
};

async function evaluateSeed({ name, genre }) {
  const taste = plugin.buildTaste({ plays: [], now: NOW });
  const seed = await plugin.createDeezer({ fetchImpl: replay.forRun(), now: () => NOW }).artist(name);
  if (!seed) throw new Error(`artist not found: ${name}`);
  const pages = await Promise.all([
    get("/search/playlist", { q: name, limit: 50 }),
    ...[50, 100].map((index) => get("/search/playlist", { q: name, limit: 50, index })),
  ]);
  const found = eligibleLists(pages[0]);
  // Avec les seules impaires, il restait 1 à 6 juges par artiste : la note mesurait surtout leur nombre
  const unseen = eligibleLists(pages.flat(), true);
  const contents = new Map();
  await Promise.all(
    [...found, ...unseen].map(async ({ id }) => contents.set(id, await get(`/playlist/${id}/tracks`, { limit: 100 }))),
  );
  const tracksOf = (id) => contents.get(id).filter((track) => track.artist);
  const kept = keptLists(found, tracksOf, seed.id);
  const judges = [...kept.filter((list) => list.number % 2 === 1), ...keptLists(unseen, tracksOf, seed.id)];
  const top = (await get(`/artist/${seed.id}/top`, { limit: 50 })).filter((track) => track.duration >= 120);
  const minimum = top.length < 5 ? 90 : 120;
  const read = new Set();
  const blocks = await Promise.all(
    RANDOM_SEEDS.map(async (number) => {
      const block = await plugin.buildBlock({
        deezer: evenLists(plugin.createDeezer({ fetchImpl: watched(read), now: () => NOW })),
        taste,
        seed,
        kind: "taste",
        discovery: 0.6,
        used: { artists: new Set(), songs: new Set() },
        blocked: new Set(),
        avoid: new Set(),
        random: mulberry32(number),
        sound: options.version
          ? null
          : plugin.createReccoBeats({ fetchImpl: replay.forRun(), now: () => NOW, waitMs: 600_000 }),
        similar:
          options["no-lb"] || options.version
            ? null
            : plugin.createListenBrainz({ fetchImpl: replay.forRun(), now: () => NOW, sleep: async () => {} }),
      });
      const songs = block?.tracks ?? [];
      const details = await Promise.all(songs.map((song) => get(`/track/${song.id}`)));
      return { name, genre, number, songs, details, ...measureBlock(songs, { details, judges, minimum }) };
    }),
  );
  // Le tri des playlists est écrit deux fois, ici et dans le plugin : s'ils s'écartent, le plugin se jugerait lui-même
  const seen = judges.filter(({ id }) => read.has(id)).length;
  if (seen) throw new Error(`${seen} judging playlists were read by the plugin`);
  return { name, genre, id: seed.id, kept: kept.length, judges, blocks };
}

const results = await Promise.all(
  seeds.map((seed) => evaluateSeed(seed).catch((error) => ({ name: seed.name, error }))),
);
const failed = results.filter((result) => "error" in result);
if (replay.missing.size) {
  console.error(`answer missing, run with --record (${replay.missing.size}), first: ${[...replay.missing][0]}`);
  process.exit(2);
}
for (const { name, error } of failed) console.error(name, error);
if (failed.length) process.exit(1);

const blocks = results.flatMap((result) => ("blocks" in result ? result.blocks : []));
if (options.verbose)
  for (const block of blocks) {
    console.log(
      `\n${block.name} #${block.number}  soutien ${block.support.toFixed(2)}  ${block.loudness.toFixed(1)} dB  ${block.era} ans`,
    );
    for (const [i, song] of block.songs.entries())
      console.log(
        `   ${song.artist} - ${song.title}  [${block.details[i].gain} dB, ${block.details[i].release_date}, ${block.details[i].isrc}]`,
      );
  }
for (const result of results)
  if ("kept" in result)
    console.log(`${result.name} (${result.id}) : ${result.kept} playlists lues, ${result.judges.length} juges`);

const summary = (list) => ({
  complete: list.filter((block) => block.complete).length,
  junk: list.flatMap((block) => block.junk).length,
  support: mean(list.map((block) => block.support)),
  loudness: mean(list.map((block) => block.loudness)),
  era: mean(list.map((block) => block.era)),
});
const line = (label, sum) =>
  console.log(
    `${label.padEnd(16)} E1 ${sum.complete}  E2 ${sum.junk}  E3 ${sum.support.toFixed(3)}  E4 ${sum.loudness.toFixed(2)}  E5 ${sum.era.toFixed(2)}`,
  );
console.log(`\nVersion ${options.version ?? "de travail"}`);
for (const number of RANDOM_SEEDS) line(`hasard ${number}`, summary(blocks.filter((block) => block.number === number)));
if (options.tastes)
  for (const genre of new Set(blocks.map((block) => block.genre)))
    line(genre, summary(blocks.filter((block) => block.genre === genre)));
const total = summary(blocks);
line(`${blocks.length} blocs`, total);
// Témoin : les blocs d'un artiste jugés par les playlists d'un artiste d'un autre genre. Une note proche de l'autre ne mesurerait rien
const groups = results.flatMap((result) => ("blocks" in result ? [result] : []));
const swapped = groups.flatMap(({ genre, blocks: own }, i) => {
  const other = [...groups.slice(i), ...groups].find((group) => group.genre !== genre);
  return own.map(({ songs, details }) => measureBlock(songs, { details, judges: other?.judges ?? [], minimum: 0 }));
});
console.log(`E3 témoin : ${mean(swapped.map((block) => block.support)).toFixed(3)}`);
for (const text of new Set(blocks.flatMap((block) => block.junk))) console.log(`  E2 : ${text}`);
if (options.record) console.log(`${replay.stats.recorded} réponses enregistrées`);

if (!options.version && !options.tastes) {
  const missed = [
    total.complete < GATES.complete && "E1",
    total.junk > GATES.junk && "E2",
    total.support < GATES.support && "E3",
    total.loudness > GATES.loudness && "E4",
    total.era > GATES.era && "E5",
  ].filter(Boolean);
  console.log(missed.length ? `Seuils manqués : ${missed.join(", ")}` : "Tous les seuils sont tenus");
  if (missed.length) process.exitCode = 1;
}
