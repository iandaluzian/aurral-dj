// Refuse ce qui ne doit jamais entrer dans un dépôt public. Usage : npm run privacy [-- <plage>]
// Lit les fichiers suivis, puis chaque version ajoutée et chaque message de la plage à pousser.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MAX_BYTES = 200_000;
const ADDRESSES = [/@users\.noreply\.github\.com$/i, /^noreply@anthropic\.com$/i];
const PRIVATE_IP = /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi;

/** @returns {string[]} ce qui ne va pas dans ce fichier */
export function problems(name, content, size = content.length) {
  const found = [];
  if (/Streaming_?History|YourLibrary/i.test(path.basename(name))) found.push("export Spotify");
  if (name.endsWith(".json") && /"(?:ms_played|msPlayed|ip_addr\w*)"/.test(content)) found.push("écoutes Spotify");
  if (PRIVATE_IP.test(content)) found.push("adresse IP privée");
  if ((content.match(EMAIL) ?? []).some((mail) => !ADDRESSES.some((allowed) => allowed.test(mail))))
    found.push("adresse e-mail");
  if (size > MAX_BYTES) found.push("plus de 200 Ko");
  return found;
}

function main(range) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
  const bad = [];
  const look = (label, name, content) => {
    for (const problem of problems(name, content, Buffer.byteLength(content))) bad.push(`${label} : ${problem}`);
  };
  for (const name of git("ls-files", "-z").split("\0").filter(Boolean)) look(name, name, git("show", `:${name}`));
  // Un fichier supprimé depuis reste lisible dans l'historique
  for (const commit of git("rev-list", range).split("\n").filter(Boolean)) {
    const short = commit.slice(0, 7);
    look(`message de ${short}`, "message", git("show", "-s", "--format=%an <%ae>%n%cn <%ce>%n%B", commit));
    const names = git("diff-tree", "--root", "--no-commit-id", "--name-only", "--diff-filter=AMR", "-r", "-z", commit);
    for (const name of names.split("\0").filter(Boolean))
      look(`${short} ${name}`, name, git("show", `${commit}:${name}`));
  }
  console.log(bad.length ? bad.join("\n") : `Rien de privé dans les fichiers ni dans ${range}`);
  if (bad.length) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv[2] ?? "origin/main..HEAD");
