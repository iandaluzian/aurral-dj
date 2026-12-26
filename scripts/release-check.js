// Dernier contrôle avant une publication. S'arrête au premier échec, n'envoie rien.
// Usage : npm run release-check
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const PUBLISHED = "origin/main";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const read = (name) => readFileSync(name, "utf8");

/** `a` est-elle plus récente que `b` ? Une version d'essai n'est jamais publiable. */
export function newer(a, b) {
  const [left, right] = [a, b].map((version) => /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number));
  if (!left || !right) return false;
  const at = left.findIndex((part, index) => part !== right[index]);
  return at >= 0 && left[at] > right[at];
}

/** Ce qui doit être pareil dans les deux README. */
export function outline(text) {
  const code = [...text.matchAll(/```\w*\n([\s\S]*?)```/g)].map((match) => match[1]);
  const prose = text.replace(/```[\s\S]*?```/g, "");
  return {
    headings: (prose.match(/^#+ /gm) ?? []).join(""),
    commands: code.join("\n").replace(/"[^"]*"|\b(?:NAME|NOM)\b/g, "_"),
    links: [...new Set(prose.match(/https?:\/\/[^\s>)`]+/g) ?? [])].sort(),
    rows: (prose.match(/^\|/gm) ?? []).length,
  };
}

function versions() {
  if (git("status", "--porcelain")) return "des fichiers ne sont pas enregistrés dans Git";
  const { version } = JSON.parse(read("manifest.json"));
  const published = JSON.parse(git("show", `${PUBLISHED}:manifest.json`)).version;
  for (const name of ["package.json", "package-lock.json"])
    if (JSON.parse(read(name)).version !== version) return `${name} n'est pas en ${version}`;
  if (/^## (\S+)/m.exec(read("CHANGELOG.md"))?.[1] !== version) return `CHANGELOG.md ne commence pas par ${version}`;
  return newer(version, published) ? null : `${version} ne peut pas suivre ${published}`;
}

function readmes() {
  const [english, french] = ["README.md", "README.fr.md"].map((name) => outline(read(name)));
  const different = Object.keys(english).filter((key) => JSON.stringify(english[key]) !== JSON.stringify(french[key]));
  return different.length ? `les deux README diffèrent : ${different.join(", ")}` : null;
}

const STUB = { STUB_PREVIEWS: "1" };
/** @type {[string, (() => string | null) | string[], Record<string, string>?][]} */
const STEPS = [
  ["versions", versions],
  ["check", ["run", "check"]],
  ["e2e", ["run", "e2e"], STUB],
  ["player", ["run", "player"]],
  ["upgrade", ["run", "upgrade"], STUB],
  ["eval", ["run", "eval"]],
  ["eval sans ListenBrainz", ["run", "eval", "--", "--no-lb"]],
  ["privacy", ["run", "privacy"]],
  ["README", readmes],
  ["audit", ["audit", "--audit-level=high"]],
];

function main() {
  for (const [name, step, env] of STEPS) {
    console.log(`\n## ${name}`);
    const problem =
      typeof step === "function"
        ? step()
        : spawnSync("npm", step, { stdio: "inherit", env: { ...process.env, ...env } }).status === 0
          ? null
          : "échec";
    if (problem) {
      console.error(`ARRÊT à « ${name} » : ${problem}`);
      process.exitCode = 1;
      return;
    }
  }
  console.log("\nOK");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
