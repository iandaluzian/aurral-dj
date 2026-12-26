import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");

/** Le plugin de travail, ou la version publiée 0.3.1 prise dans Git. */
export async function loadPlugin(version) {
  if (!version) return import("../../index.js");
  if (version !== "0.3.1") throw new Error("only --version 0.3.1 is known");
  const file = path.join(ROOT, ".cache", "eval-0.3.1.mjs");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, execFileSync("git", ["-C", ROOT, "show", "e2d4a67:index.js"]));
  return import(file);
}
