// Client ListenBrainz (public, sans compte) : les titres que les gens écoutent à la suite.
// Un bonus, jamais une condition : en cas de panne, il ne renvoie rien.
import { DAY, SIMILAR_DAYS, VERSION } from "./config.js";
import { songKey } from "./text.js";

const API = "https://labs.api.listenbrainz.org";
// Leurs règles demandent un contact : l'adresse publique du dépôt
const HEADERS = {
  "Content-Type": "application/json",
  "User-Agent": `aurral-dj/${VERSION} ( https://github.com/iandaluzian/aurral-dj )`,
};
// Deux jeux de données : écoutes ListenBrainz, et archives plus anciennes (bien meilleures en rap français)
const DATASETS = [
  ["similar-recordings", "session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30"],
  ["mlhd-similar-recordings", "session_based_mlhd_session_300_contribution_5_threshold_15_limit_50_skip_30"],
];
const MBID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const bare = (title) => title.replace(/\s*(\([^)]*\)|\[[^\]]*\])/g, "").trim() || title;
const isText = (value) => typeof value === "string" && value.length > 0 && value.length <= 300;

/**
 * @param {{ fetchImpl?: typeof fetch, cache?: Record<string, { at: number, value: any[] }>, now?: () => number, sleep?: (ms: number) => Promise<any> }} [options]
 */
export function createListenBrainz({ fetchImpl = fetch, cache = {}, now = Date.now, sleep = pause } = {}) {
  let gate = Promise.resolve();
  let calls = 0;
  let failures = 0;
  let work = Promise.resolve();

  // Un appel par seconde, comme ils le demandent
  function slot() {
    const mine = gate;
    gate = gate.then(() => sleep(1000));
    return mine;
  }

  /** @returns {Promise<any[] | null>} */
  async function call(route, body, timeout) {
    await slot();
    if (failures >= 2) return null;
    calls += 1;
    try {
      const response = await fetchImpl(`${API}/${route}/json`, {
        method: "POST",
        headers: HEADERS,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
      const rows = response.ok ? await response.json() : null;
      if (Array.isArray(rows)) return rows.filter((row) => row && typeof row === "object");
    } catch {
      // Panne ou lenteur : même suite qu'une mauvaise réponse
    }
    failures += 1;
    return null;
  }

  async function load(songs) {
    const missing = new Map();
    for (const song of songs) {
      const key = songKey(song.artist, song.title);
      if (!fresh(key)) missing.set(key, song);
    }
    if (!missing.size) return;
    const asked = [...missing].map(([key, song]) => ({ key, artist: song.artist, title: bare(song.title) }));
    const rows = await call(
      "acr-lookup",
      asked.map(({ artist, title }) => ({ artist_credit_name: artist, recording_name: title })),
      6000,
    );
    if (!rows) return;
    // Les réponses arrivent dans le désordre : on les relie par leur contenu
    const keys = new Map(); // identifiant du titre → clé
    for (const row of rows) {
      const song = asked[row.index];
      if (song?.artist !== row.artist_credit_arg || song?.title !== row.recording_arg) continue;
      if (MBID.test(row.recording_mbid)) keys.set(row.recording_mbid, song.key);
    }
    const found = new Map(asked.map(({ key }) => [key, new Map()]));
    let complete = true;
    if (keys.size)
      for (const [route, algorithm] of DATASETS) {
        const similar = await call(route, [{ recording_mbids: [...keys.keys()], algorithm }], 10_000);
        if (similar) collect(similar, keys, found);
        else complete = false;
      }
    for (const [key, items] of found) {
      const value = [...items.values()].sort((a, b) => b.s - a.s);
      // Une réponse partielle sert tout de suite, mais n'est pas gardée 30 jours
      if (complete || value.length) cache[key] = { at: complete ? now() : 0, value };
    }
  }

  // 1 pour le titre le plus écouté à côté de cette référence, puis en racine carrée
  function collect(rows, keys, found) {
    const valid = rows.filter(
      (row) =>
        keys.has(row.reference_mbid) &&
        isText(row.recording_name) &&
        isText(row.artist_credit_name) &&
        Number.isFinite(row.score) &&
        row.score > 0,
    );
    const best = new Map();
    for (const row of valid) best.set(row.reference_mbid, Math.max(best.get(row.reference_mbid) ?? 0, row.score));
    for (const row of valid) {
      const items = found.get(keys.get(row.reference_mbid));
      const s = Math.round(Math.sqrt(row.score / best.get(row.reference_mbid)) * 100) / 100;
      const id = songKey(row.artist_credit_name, row.recording_name);
      if (s > (items.get(id)?.s ?? 0)) items.set(id, { artist: row.artist_credit_name, title: row.recording_name, s });
    }
  }

  const fresh = (key) => Object.hasOwn(cache, key) && now() - cache[key].at < SIMILAR_DAYS * DAY;

  return {
    cache,
    /** Cherche en une fois les voisins de tous ces titres ; ne lève jamais d'erreur. */
    prepare(songs) {
      work = work.then(() => load(songs)).catch(() => {});
      return work;
    },
    /** @returns {{ artist: string, title: string, s: number }[]} */
    around: (song) => {
      const key = songKey(song.artist, song.title);
      return Object.hasOwn(cache, key) ? cache[key].value : [];
    },
    calls: () => calls,
    ok: () => failures === 0,
  };
}
