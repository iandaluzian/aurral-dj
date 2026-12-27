// Choix et textes des blocs. Fonctions pures : ni réseau, ni fichier.
import { BLOCK_SIZE, GAIN_MALUS, MINIMUM_FIT, MOOD_WEIGHT } from "./config.js";
import { knows } from "./taste.js";

export function blockText(kind, seed, mates, fresh, year) {
  const also = mates.length ? `, next to ${mates.slice(0, 2).join(" and ")}` : "";
  const news = fresh ? ` ${fresh} new to you.` : "";
  if (kind === "recent")
    return { title: `Your ${seed} streak`, detail: `Because you've been playing ${seed} lately${also}.${news}` };
  if (kind === "year")
    return { title: `${seed}, ${year}`, detail: `You were playing ${seed} in ${year}${also}.${news}` };
  if (kind === "throwback")
    return { title: `Back to ${year}`, detail: `You were playing ${seed} in ${year}${also}.${news}` };
  if (kind === "forgotten")
    return { title: `Back to ${seed}`, detail: `You haven't played ${seed} in a while.${news}` };
  if (kind === "new")
    return { title: `Beyond ${seed}`, detail: `Mostly artists you haven't tried, close to ${seed}.${news}` };
  if (kind === "request") return { title: `Around ${seed}`, detail: `You asked for ${seed}${also}.${news}` };
  return { title: `Around ${seed}`, detail: `One of your favourites${also}.${news}` };
}

export function themeBlock(tracks, text, part, taste) {
  const fresh = tracks.filter((song) => !knows(taste, song.artist)).length;
  return {
    seed: null,
    kind: "theme",
    title: `${text[0].toUpperCase()}${text.slice(1)}, part ${part}`,
    detail: `You asked for “${text}”.${fresh ? ` ${fresh} new to you.` : ""}`,
    tracks,
    fresh,
  };
}

// ---------- Note d'un titre à côté d'un titre d'ancrage ----------

/**
 * Les deux artistes vont-ils ensemble ? `position` : rang parmi les artistes proches, ou -1.
 * @param {{ position: number, radios: number, lists: number }} evidence
 */
export const artistScore = ({ position, radios, lists }) =>
  Math.min(1, (position < 0 ? 0 : 0.7 * (1 - position / 50)) + 0.2 * radios + Math.min(0.3, 0.1 * lists));

/** Combien de playlists publiques mettent ce titre à côté de l'artiste de départ ? */
export const listScore = (n) => (n ? Math.min(1, n / 3 + 0.17) : 0);

/**
 * Les playlists mettent-elles ce titre à côté de l'ancrage lui-même ? À côté de l'artiste seulement, cela
 * compte moitié : les playlists sur Extreme sont pleines de ballades, ses titres rapides n'y sont pas.
 * @param {number} n playlists sur l'artiste qui contiennent ce titre
 * @param {number} shared celles qui contiennent aussi l'ancrage
 */
export const besideScore = (n, shared) => Math.max(listScore(shared), 0.5 * listScore(n));

const gap = (a, b) => (a === null || b === null || a === undefined || b === undefined ? 0 : Math.abs(a - b));

/**
 * Écart de tempo, de 0 à 0,5 : 80 et 160 battements par minute vont ensemble.
 * Un tempo inconnu (0 sur Deezer) ne compte pas.
 */
export function tempoGap(a, b) {
  if (!(a.bpm > 0 && b.bpm > 0)) return 0;
  const octaves = Math.abs(Math.log2(a.bpm / b.bpm));
  return Math.abs(octaves - Math.round(octaves));
}

/**
 * Pas entre deux tonalités sur le cercle des quintes, de 0 à 6 (do majeur et la mineur : 0).
 * Au plus un pas : elles s'enchaînent bien. Une tonalité inconnue ne compte pas.
 */
export function keyGap(a, b) {
  const place = ({ key, mode }) => ((mode ? key : key + 3) * 7) % 12;
  if (typeof a.key !== "number" || typeof b.key !== "number") return 0;
  const steps = Math.abs(place(a) - place(b));
  return Math.min(steps, 12 - steps);
}
// Poids faible : sur 65 titres dont la tonalité est publiée, ReccoBeats tombe à un pas ou moins 47 fois
const clash = (a, b) => Math.max(0, keyGap(a, b) - 1);

/** Écart d'ambiance : une ballade et un titre de hard rock du même artiste, environ 1. */
export const moodGap = (a, b) =>
  gap(a.energy, b.energy) + 0.5 * gap(a.acoustic, b.acoustic) + 0.3 * gap(a.bright, b.bright);

/** Ambiance, volume ou époque trop différents ; une valeur inconnue ne compte pas. */
export const penalty = (song, anchor) =>
  MOOD_WEIGHT * Math.max(0, moodGap(song, anchor) - 0.2) +
  // Plafonné : une seule mesure fausse (-32 dB pour un titre fort) écarterait tous les voisins
  Math.min(GAIN_MALUS, 0.08 * Math.max(0, gap(song.gain, anchor.gain) - 3)) +
  0.02 * Math.max(0, gap(song.year, anchor.year) - 8);

/**
 * Tempo ou tonalité qui s'enchaîne mal. Compte pour choisir entre deux titres, pas pour en écarter un :
 * des titres faits pour aller ensemble n'ont pas tous le même tempo.
 */
export const jolt = (song, anchor) => 0.8 * Math.max(0, tempoGap(song, anchor) - 0.08) + 0.02 * clash(song, anchor);

/** Au moins 2 indices indépendants sur 4 : un seul se trompe trop souvent. */
export const proven = ({ position, radios, lists, together = 0 }) =>
  [position >= 0, radios > 0, lists > 0, together > 0].filter(Boolean).length >= 2;

/**
 * Note complète. `belongs` ne dépend pas des goûts : c'est elle qui doit atteindre le minimum.
 * @param {number} closeness ce que disent les artistes, les playlists et les écoutes
 * @param {number} taste points dus aux goûts et à la bibliothèque
 */
export function fitOf(closeness, taste, song, anchor) {
  const belongs = closeness - penalty(song, anchor);
  return { belongs, fit: belongs + taste - jolt(song, anchor), enough: belongs >= MINIMUM_FIT };
}

/**
 * Les 4 titres qui suivent l'ancrage : d'abord les places d'artistes nouveaux, puis celles
 * d'artistes connus, puis les meilleurs restants. Un seul titre par artiste.
 * @param {{ artist: string, fresh: boolean, fit: number, song?: any }[]} ranked
 * @param {number} wantFresh
 * @param {(a: any, b: any) => boolean} [alike] deux titres à ne pas mettre ensemble
 */
export function chooseFour(ranked, wantFresh, alike = () => false) {
  const order = [...ranked].sort((a, b) => b.fit - a.fit);
  const picks = [];
  const artists = new Set();
  const take = (accept, limit) => {
    for (const item of order) {
      if (limit <= 0 || picks.length >= BLOCK_SIZE - 1) return;
      if (artists.has(item.artist) || !accept(item) || picks.some((pick) => alike(pick.song, item.song))) continue;
      artists.add(item.artist);
      picks.push(item);
      limit -= 1;
    }
  };
  take((item) => item.fresh, wantFresh);
  take((item) => !item.fresh, BLOCK_SIZE - 1 - wantFresh);
  take(() => true, BLOCK_SIZE - 1);
  return picks;
}

const step = (a, b) =>
  gap(a.gain, b.gain) / 6 + gap(a.year, b.year) / 20 + tempoGap(a, b) / 0.15 + 0.1 * clash(a, b) + moodGap(a, b);

/**
 * L'ordre le moins coûteux, en essayant tous les ordres (5 éléments au plus).
 * @template T
 * @param {T[]} items
 * @param {(a: T, b: T) => number} cost
 * @param {T | null} [start] ce qui passe avant, sans être renvoyé
 * @returns {T[]}
 */
function shortestPath(items, cost, start = null) {
  let best = { cost: Number.POSITIVE_INFINITY, order: items };
  const walk = (last, left, order, total) => {
    if (total >= best.cost) return;
    if (!left.length) best = { cost: total, order };
    for (const item of left)
      walk(
        item,
        left.filter((other) => other !== item),
        [...order, item],
        total + (last ? cost(last, item) : 0),
      );
  };
  walk(start, items, [], 0);
  return best.order;
}

/** L'ordre qui change le moins de tempo, d'énergie et d'époque d'un titre à l'autre, l'ancrage en premier. */
export const smoothOrder = (anchor, songs) => [anchor, ...shortestPath(songs, step, anchor)];

/**
 * L'ordre des blocs : deux blocs voisins partagent le plus d'artistes autour d'eux (genres proches),
 * et le dernier titre de l'un ressemble au premier de l'autre.
 * @template {{ tracks: any[] }} T
 * @param {T[]} blocks
 * @param {(block: T) => Set<any>} around artistes ou playlists autour d'un bloc
 * @param {T | null} [start] bloc déjà placé avant ceux-ci
 */
export function orderBlocks(blocks, around, start = null) {
  const cost = (a, b) => {
    const shared = [...around(a)].filter((id) => around(b).has(id)).length;
    return (3 * 10) / (shared + 10) + step(a.tracks.at(-1), b.tracks[0]);
  };
  return shortestPath(blocks, cost, start);
}
