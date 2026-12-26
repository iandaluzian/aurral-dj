// Prépare le zip à installer : dist/aurral-dj-<version>.zip, manifest.json à la racine.
// Usage : npm run package [-- --ref e2d4a67]. Prend les fichiers du commit, jamais ceux du disque.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { ref: { type: "string", default: "HEAD" } } });
const root = path.resolve(import.meta.dirname, "..");
const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();

if (values.ref === "HEAD" && git("status", "--porcelain")) {
  console.error("Des fichiers ne sont pas enregistrés dans Git : le zip ne les contiendrait pas.");
  process.exit(1);
}
const present = new Set(git("ls-tree", "--name-only", values.ref).split("\n"));
const files = ["manifest.json", "index.js", "lib", "README.md", "README.fr.md", "LICENSE"].filter((name) =>
  present.has(name),
);
const { version } = JSON.parse(git("show", `${values.ref}:manifest.json`));
const target = path.join("dist", `aurral-dj-${version}.zip`);
mkdirSync(path.join(root, "dist"), { recursive: true });
git("archive", "--format=zip", "-o", target, values.ref, ...files);
console.log(target);
