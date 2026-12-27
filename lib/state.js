// Lecture et écriture des fichiers JSON du plugin, un seul écrivain à la fois par fichier.
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

/** @import { State } from "./types.js" */

export async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

export async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(temporary, JSON.stringify(value));
  await rename(temporary, file);
}

/** Efface ce qu'une écriture interrompue (arrêt d'Aurral) a laissé depuis plus d'une heure. */
export async function sweep(folder) {
  for (const name of await readdir(folder).catch(() => /** @type {string[]} */ ([]))) {
    if (!/\.json\.\d+\.[a-z0-9]+\.tmp$/.test(name)) continue;
    const file = path.join(folder, name);
    const { mtimeMs } = await stat(file).catch(() => ({ mtimeMs: Date.now() }));
    if (Date.now() - mtimeMs > 3_600_000) await rm(file, { force: true }).catch(() => {});
  }
}

// Événements et actions tournent dans le même processus : une file d'attente par fichier
const queues = new Map();
function inTurn(file, work) {
  const turn = (queues.get(file) ?? Promise.resolve()).then(work);
  const settled = turn.catch(() => {});
  queues.set(file, settled);
  settled.then(() => {
    if (queues.get(file) === settled) queues.delete(file);
  });
  return turn;
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Un fichier illisible est mis de côté sous un autre nom, jamais supprimé
async function readSafely(file, fallback, now) {
  let value;
  try {
    value = await readJson(file, undefined);
    if (value === undefined) return structuredClone(fallback);
    if (isObject(value)) return value;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  await rename(file, `${file}.broken-${now()}`);
  return structuredClone(fallback);
}

export const readObject = (file, fallback, { now = Date.now } = {}) =>
  inTurn(file, () => readSafely(file, fallback, now));

/**
 * Lit, modifie puis remplace un fichier. `change` reçoit la valeur, la modifie
 * sur place ou en renvoie une nouvelle ; `false` : rien à écrire.
 */
export const update = (file, fallback, change, { now = Date.now } = {}) =>
  inTurn(file, async () => {
    const value = await readSafely(file, fallback, now);
    const next = (await change(value)) ?? value;
    if (next === false) return value;
    await writeJson(file, next);
    return next;
  });

export const userFile = (input, name) => path.join(input.dataFolder, "users", String(input.user.id), name);

/** @returns {State} */
export const emptyState = () => ({ blocked: [], recent: [], playlistId: null, session: null, discovery: "balanced" });

/** @returns {Promise<State>} */
export const loadState = async (input) => ({
  ...emptyState(),
  ...(await readObject(userFile(input, "state.json"), {})),
});

/** @param {(state: State) => void} change */
export const updateState = (input, change) =>
  update(userFile(input, "state.json"), {}, (saved) => {
    const state = { ...emptyState(), ...saved };
    change(state);
    return state;
  });
