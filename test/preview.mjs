// Affiche une session sans Aurral : node test/preview.mjs <dossier export Spotify> [demande]
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { buildSession, buildTaste, createDeezer, norm, readSpotifyRows } from "../index.js";

const [folder, request = ""] = process.argv.slice(2);
const plays = [],
  liked = [];
for (const f of await readdir(folder)) {
  const read = async () => JSON.parse(await readFile(path.join(folder, f), "utf8"));
  if (/StreamingHistory_music_|Streaming_History_Audio_/.test(f))
    for (const play of readSpotifyRows(await read())) plays.push(play);
  if (/YourLibrary\.json$/.test(f))
    liked.push(...(await read()).tracks.map((t) => ({ artist: t.artist, title: t.track })));
}
const taste = buildTaste({ plays, liked });
const t = Date.now();
const s = await buildSession({ deezer: createDeezer(), taste, request, deadline: Date.now() + 50000 });
for (const b of s) {
  console.log(`\n## ${b.title} — ${b.detail}`);
  for (const x of b.tracks) {
    const e = taste.artists.get(norm(x.artist));
    console.log(`   ${e && (e.full || e.liked) ? "     " : "NEW  "}${x.artist} - ${x.title}`);
  }
}
console.log(
  `\n${s.length} blocks, ${s.flatMap((b) => b.tracks).length} songs, ${((Date.now() - t) / 1000).toFixed(0)} s`,
);
