// La page de comparaison et la lecture des réponses. Aucun appel réseau ici.

const safe = (text) => String(text).replace(/[&<>"']/g, (letter) => `&#${letter.codePointAt(0)};`);

const songView = ({ id, artist, title }, pair, side, n) => `
      <li>
        <iframe title="${safe(`${title}, ${artist}`)}" src="https://widget.deezer.com/widget/dark/track/${Number(id)}" height="150" loading="lazy" allow="encrypted-media"></iframe>
        <div class="line">
          <label><input type="checkbox" name="wrong-${pair}-${side}" value="${n}"> Doesn't belong</label>
          <a href="https://www.deezer.com/track/${Number(id)}" target="_blank" rel="noreferrer">Open in Deezer</a>
        </div>
      </li>`;

const blockView = (songs, pair, side) => `
    <section aria-label="Block ${side}">
      <h3>Block ${side}</h3>
      <ol>${songs.map((song, index) => songView(song, pair, side, index + 1)).join("")}
      </ol>
      <fieldset>
        <legend>Mark for ${side}</legend>
        <div class="choices">${[1, 2, 3, 4, 5]
          .map((mark) => `<label><input type="radio" name="mark-${pair}-${side}" value="${mark}"> ${mark}</label>`)
          .join("")}</div>
      </fieldset>
    </section>`;

/** @param {{ A: { id: number, artist: string, title: string }[], B: { id: number, artist: string, title: string }[] }[]} pairs */
export const page = (pairs) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Which block fits together better?</title>
<style>
:root { color-scheme: dark; --bg: #16181d; --panel: #20232a; --text: #f1f2f4; --quiet: #b3b8c2; --line: #3b404b; --accent: #8ab4ff; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 1040px; margin: 0 auto; padding: 24px 16px 120px; }
h1 { font-size: 1.75rem; line-height: 1.2; margin: 0 0 12px; }
h2 { font-size: 1.25rem; margin: 0 0 12px; }
h3 { font-size: 1rem; margin: 0 0 8px; }
p, .rules { max-width: 65ch; }
article { border-top: 1px solid var(--line); padding: 28px 0; }
.blocks { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); gap: 20px; }
section { background: var(--panel); border-radius: 10px; padding: 16px; min-width: 0; }
section ol { list-style: none; margin: 0 0 16px; padding: 0; display: grid; gap: 12px; }
iframe { display: block; width: 100%; border: 0; border-radius: 8px; background: var(--bg); }
.line { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 16px; font-size: .9rem; }
a { color: var(--accent); }
.line a, .line label { padding: 6px 0; }
fieldset { border: 0; margin: 0; padding: 0; }
legend { padding: 0; font-weight: 600; margin-bottom: 4px; }
.choices { display: flex; flex-wrap: wrap; gap: 8px; }
.choices label { border: 1px solid var(--line); border-radius: 8px; padding: 9px 14px; cursor: pointer; }
.choices label:has(:checked) { border-color: var(--accent); background: #2a3a5c; }
input { accent-color: var(--accent); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.better { margin-top: 20px; }
footer { position: fixed; inset: auto 0 0; background: var(--panel); border-top: 1px solid var(--line); padding: 12px 16px; display: flex; gap: 16px; align-items: center; justify-content: center; flex-wrap: wrap; }
button { font: inherit; font-weight: 600; color: #10131a; background: var(--accent); border: 0; border-radius: 8px; padding: 10px 18px; cursor: pointer; }
textarea { width: 100%; min-height: 220px; font: 14px/1.4 ui-monospace, monospace; background: var(--panel); color: var(--text); border: 1px solid var(--line); border-radius: 8px; padding: 12px; }
</style>
</head>
<body>
<main>
<h1>Which block fits together better?</h1>
<div class="rules">
<p>For each pair, listen to about 10 seconds of each song, in order. Then choose: A, B or no difference.</p>
<p>Give each block a mark from 1 (random songs) to 5 (I would leave it playing). If a song does not belong, tick it. Judge how the songs fit together, not whether you like them.</p>
<p>Two sittings of 15 minutes are better than one of 30. Your answers are kept in this browser. At the end, press <b>Copy results</b> and paste them in the chat.</p>
</div>
<form>
${pairs
  .map(
    (pair, index) => `<article>
  <h2>Pair ${index + 1} of ${pairs.length}</h2>
  <div class="blocks">${blockView(pair.A, index + 1, "A")}${blockView(pair.B, index + 1, "B")}
  </div>
  <fieldset class="better">
    <legend>Which block fits together better?</legend>
    <div class="choices">${[
      ["A", "Block A"],
      ["B", "Block B"],
      ["same", "No difference"],
    ]
      .map(
        ([value, label]) => `<label><input type="radio" name="better-${index + 1}" value="${value}"> ${label}</label>`,
      )
      .join("")}</div>
  </fieldset>
</article>`,
  )
  .join("\n")}
</form>
<div id="out" hidden><p><label for="text">Your results. If they weren't copied, select them all and copy them.</label></p><textarea id="text" readonly></textarea></div>
</main>
<footer><span id="count" role="status"></span><button type="button" id="copy">Copy results</button></footer>
<script>
const form = document.querySelector("form"), pairs = ${pairs.length}, store = "dj-blind-" + ${JSON.stringify(
  pairs.map((pair) => pair.A[0].id + pair.B[0].id).reduce((sum, id) => (sum * 31 + id) % 1e9, 7),
)};
const chosen = (name) => [...form.querySelectorAll('[name="' + name + '"]:checked')].map((input) => input.value);
const done = (n) => chosen("better-" + n).length && chosen("mark-" + n + "-A").length && chosen("mark-" + n + "-B").length;
const numbers = Array.from({ length: pairs }, (_, i) => i + 1);
function show() { document.getElementById("count").textContent = numbers.filter(done).length + " of " + pairs + " pairs done"; }
function results() {
  return ["DJ blind test", ...numbers.map((n) => {
    const wrong = ["A", "B"].flatMap((side) => chosen("wrong-" + n + "-" + side).map((song) => side + song));
    return n + ": " + (chosen("better-" + n)[0] || "?") + ", marks A " + (chosen("mark-" + n + "-A")[0] || "?") + " B " + (chosen("mark-" + n + "-B")[0] || "?") + (wrong.length ? ", wrong " + wrong.join(" ") : "");
  })].join("\\n");
}
try {
  const saved = new Set(JSON.parse(localStorage.getItem(store) || "[]"));
  for (const input of form.querySelectorAll("input")) input.checked = saved.has(input.name + "=" + input.value);
} catch {}
form.addEventListener("submit", (event) => event.preventDefault());
form.addEventListener("change", () => {
  show();
  try { localStorage.setItem(store, JSON.stringify([...form.querySelectorAll(":checked")].map((input) => input.name + "=" + input.value))); } catch {}
});
document.getElementById("copy").addEventListener("click", async (event) => {
  const text = document.getElementById("text");
  text.value = results();
  document.getElementById("out").hidden = false;
  try { await navigator.clipboard.writeText(text.value); event.target.textContent = "Copied"; }
  catch { text.focus(); text.select(); event.target.textContent = document.execCommand("copy") ? "Copied" : "Copy the text below"; }
  text.scrollIntoView({ block: "center" });
  setTimeout(() => { event.target.textContent = "Copy results"; }, 3000);
});
// Lancer un titre arrête le précédent : son lecteur est rechargé
let playing = null;
setInterval(() => {
  const now = document.activeElement;
  if (now?.tagName !== "IFRAME" || now === playing) return;
  if (playing) playing.src = playing.src;
  playing = now;
}, 250);
show();
</script>
</body>
</html>
`;

const LINE = /^\s*(\d+):\s*(A|B|same|\?),\s*marks A ([1-5?]) B ([1-5?])(?:,\s*wrong ((?:[AB][1-5]\s*)+))?\s*$/gm;

/** Relit le texte copié depuis la page. */
export const readResults = (text) =>
  [...text.matchAll(LINE)].map(([, n, better, a, b, wrong]) => ({
    n: Number(n),
    better,
    marks: { A: Number(a) || null, B: Number(b) || null },
    wrong: wrong?.trim().split(/\s+/) ?? [],
  }));

/** Réussi : nouvelle version préférée 9 fois sur 12, égalité comptée moitié, et 2 blocs au plus sous 3. */
export function verdict(results, { sides, pairs }) {
  const lines = [];
  let points = 0;
  let weak = 0;
  let answered = 0;
  for (const [index, side] of sides.entries()) {
    const found = results.find((result) => result.n === index + 1);
    if (!found || found.better === "?" || !found.marks.A || !found.marks.B) {
      lines.push(`${index + 1} : sans réponse complète`);
      continue;
    }
    answered += 1;
    const other = side === "A" ? "B" : "A";
    points += found.better === "same" ? 0.5 : found.better === side ? 1 : 0;
    if (found.marks[side] < 3) weak += 1;
    const wrong = found.wrong.map((item) => {
      const song = pairs[index][item[0] === side ? "new" : "old"][Number(item[1]) - 1];
      return `${item[0] === side ? "nouvelle" : "0.3.1"} ${song.artist} - ${song.title}`;
    });
    const winner = found.better === "same" ? "égalité" : found.better === side ? "nouvelle" : "0.3.1";
    lines.push(
      `${index + 1} ${pairs[index].name} : ${winner}, notes ${found.marks[side]} contre ${found.marks[other]}${wrong.length ? `, à part : ${wrong.join(" ; ")}` : ""}`,
    );
  }
  const passed = answered === sides.length && points >= 9 && weak <= 2;
  lines.push(
    `Nouvelle version : ${points} sur ${sides.length}, ${weak} blocs sous 3. ${passed ? "RÉUSSI" : "PAS ENCORE"}`,
  );
  return { points, weak, answered, passed, lines };
}
