// Réponses des services enregistrées dans .cache/eval/ (hors Git), puis rejouées à l'identique.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const FOLDER = path.resolve(import.meta.dirname, "../../.cache/eval");

// Pas de délai court ici : un service lent ne doit pas changer les blocs mesurés
export const patient = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });

/**
 * `forRun()` donne un `fetch` pour un essai. Les radios changent à chaque appel :
 * les deux appels d'un même essai sont enregistrés séparément.
 */
export function createReplay({ record = false, folder = FOLDER, fetchImpl = patient } = {}) {
  const missing = new Set();
  const memory = new Map();
  const stats = { recorded: 0 };
  // Un seul rythme pour tous les essais lancés ensemble : Deezer accepte 50 appels par 5 s
  let gate = Promise.resolve();
  const slot = () => {
    const mine = gate;
    gate = gate.then(() => new Promise((resolve) => setTimeout(resolve, 110)));
    return mine;
  };
  async function answer(key, load) {
    const file = path.join(folder, `${createHash("sha1").update(key).digest("hex")}.json`);
    try {
      return JSON.parse(await readFile(file, "utf8")).body;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (!record) {
      missing.add(key);
      throw new Error("answer missing, run with --record");
    }
    const { body, keep } = await load();
    if (keep) {
      await mkdir(folder, { recursive: true });
      await writeFile(file, JSON.stringify({ key, body }));
      stats.recorded += 1;
    }
    return body;
  }
  return {
    missing,
    stats,
    forRun() {
      const seen = new Map();
      return async (url, options = {}) => {
        let key = options.body ? `${url} ${options.body}` : String(url);
        if (/\/radio\?/.test(key)) {
          const count = seen.get(key) ?? 0;
          seen.set(key, count + 1);
          key = `${key} #${(count % 2) + 1}`;
        }
        if (!memory.has(key)) {
          const pending = answer(key, async () => {
            await slot();
            const response = await fetchImpl(url, options);
            const body = await response.json();
            return { body, keep: response.ok && !body.error };
          });
          memory.set(key, pending);
          // Un échec n'est pas gardé : l'appel suivant réessaie
          pending.then(
            (body) => body?.error && memory.delete(key),
            () => memory.delete(key),
          );
        }
        const body = structuredClone(await memory.get(key));
        return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      };
    },
  };
}
