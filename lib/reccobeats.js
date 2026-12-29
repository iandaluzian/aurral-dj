// Client ReccoBeats (public, sans compte) : tempo, tonalité, volume et énergie d'un titre, d'après son code public (ISRC).
// Un bonus : en cas de panne, il ne renvoie rien et Deezer donne le tempo qu'il connaît.
import { DAY, LOUDNESS_SHIFT, SOUND_BATCH, SOUND_DAYS, SOUND_WAIT_MS, VERSION } from "./config.js";

const API = "https://api.reccobeats.com/v1/audio-features";
const HEADERS = { "User-Agent": `aurral-dj/${VERSION} ( https://github.com/iandaluzian/aurral-dj )` };
const ISRC = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/;

const between = (value, low, high) => typeof value === "number" && value >= low && value <= high;

const share = (value) => (between(value, 0, 1) ? Math.round(value * 100) / 100 : null);

/** @param {{ fetchImpl?: typeof fetch, cache?: Record<string, any>, now?: () => number, waitMs?: number }} [options] */
export function createReccoBeats({ fetchImpl = fetch, cache = {}, now = Date.now, waitMs = SOUND_WAIT_MS } = {}) {
  let calls = 0;
  let failures = 0;
  /** @type {Map<string, Promise<void>>} */
  const loading = new Map();
  // Temps pendant lequel au moins un appelant attend une réponse
  let waited = 0;
  let waiting = 0;
  let since = 0;
  async function patiently(work) {
    const left = waitMs - waited - (waiting ? performance.now() - since : 0);
    if (left <= 0) return; // les réponses en retard serviront quand même
    if (!waiting) since = performance.now();
    waiting += 1;
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    await Promise.race([
      work,
      new Promise((resolve) => {
        timer = setTimeout(resolve, left);
      }),
    ]);
    clearTimeout(timer);
    waiting -= 1;
    if (!waiting) waited += performance.now() - since;
  }
  const fresh = (isrc) =>
    // Une fiche gardée par une version plus ancienne n'a pas `dance` : elle sert encore, puis est redemandée
    Object.hasOwn(cache, isrc) && cache[isrc].dance !== undefined && now() - cache[isrc].at < SOUND_DAYS * DAY;

  async function load(isrcs) {
    if (failures >= 2) return;
    calls += 1;
    try {
      const response = await fetchImpl(`${API}?ids=${isrcs.join(",")}`, {
        headers: HEADERS,
        signal: AbortSignal.timeout(4000),
      });
      const rows = response.ok ? (await response.json()).content : null;
      if (!Array.isArray(rows)) throw new Error("réponse illisible");
      // Un code peut avoir plusieurs fiches : la première suffit
      const found = new Map();
      for (const row of rows) if (row && !found.has(row.isrc)) found.set(row.isrc, row);
      for (const isrc of isrcs) {
        const row = found.get(isrc);
        cache[isrc] = {
          at: now(),
          bpm: between(row?.tempo, 30, 300) ? Math.round(row.tempo) : 0,
          key: between(row?.key, 0, 11) && between(row?.mode, 0, 1) ? row.key : null,
          mode: between(row?.mode, 0, 1) ? row.mode : null,
          energy: share(row?.energy),
          acoustic: share(row?.acousticness),
          bright: share(row?.valence),
          dance: share(row?.danceability),
          gain: between(row?.loudness, -40, -1) ? Math.round((row.loudness + LOUDNESS_SHIFT) * 10) / 10 : null,
        };
      }
    } catch {
      failures += 1;
    }
  }

  return {
    cache,
    /** Demande en une fois ce qui manque ; n'attend pas trop, ne lève jamais d'erreur. */
    async prepare(songs) {
      const wanted = [...new Set(songs.map((song) => song.isrc).filter((isrc) => ISRC.test(isrc ?? "")))];
      const missing = wanted.filter((isrc) => !fresh(isrc) && !loading.has(isrc));
      for (let i = 0; i < missing.length; i += SOUND_BATCH) {
        const batch = missing.slice(i, i + SOUND_BATCH);
        const work = load(batch).finally(() => {
          for (const isrc of batch) loading.delete(isrc);
        });
        for (const isrc of batch) loading.set(isrc, work);
      }
      const pending = wanted.map((isrc) => loading.get(isrc)).filter(Boolean);
      if (pending.length) await patiently(Promise.all(pending));
    },
    /** @returns {import("./types.js").Sound | null} */
    of(song) {
      const known = Object.hasOwn(cache, song.isrc ?? "") ? cache[song.isrc] : null;
      if (!known?.bpm) return null;
      const { bpm, key, mode, gain, energy = null, acoustic = null, bright = null, dance = null } = known;
      return { bpm, key, mode, gain, energy, acoustic, bright, dance };
    },
    calls: () => calls,
    ok: () => failures === 0,
    /** Abandonné pour cette session : plus rien ne sera demandé. */
    down: () => failures >= 2,
  };
}
