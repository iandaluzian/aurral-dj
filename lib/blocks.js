// Choix et textes des blocs. Fonctions pures : ni réseau, ni fichier.
import {
  BALLAD_CALM,
  BLOCK_SIZE,
  CALM_DOUBT,
  CALM_FREE,
  CALM_WEIGHT,
  GAIN_MALUS,
  LINK_CALM,
  LINK_GENRE,
  LINK_STEP,
  MATES_LISTS,
  MATES_MOOD,
  MINIMUM_FIT,
  MOOD_WEIGHT,
} from "./config.js";
import { knows } from "./taste.js";

export function blockText(kind, seed, mates, fresh, year, title = "") {
  const also = mates.length ? `, next to ${mates.slice(0, 2).join(" and ")}` : "";
  const news = fresh ? ` ${fresh} new to you.` : "";
  if (kind === "recent")
    return { title: `Your ${seed} streak`, detail: `Because you've been playing ${seed} lately${also}.${news}` };
  if (kind === "year")
    return { title: `${seed}, ${year}`, detail: `You were playing ${seed} in ${year}${also}.${news}` };
  if (kind === "throwback")
    return { title: `Back to ${year}`, detail: `You were playing ${seed} in ${year}${also}.${news}` };
  if (kind === "again")
    return { title: `Once more: ${title}`, detail: `You played this find by ${seed}, so it's back${also}.${news}` };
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

/**
 * Un titre est-il calme ? De 0 (hard rock, danse) à 1 (ballade), ou null si on ne sait pas.
 * L'énergie seule se trompe : « Wind Of Change » a 0,65, comme un titre rapide. Coefficients réglés sur
 * 3 600 titres que des playlists publiques rangent en « ballads » ou « chill », ou en « workout » ou « metal ».
 * `ballad` : combien de playlists de ballades contiennent ce titre. Leur avis passe avant les mesures ; 2 ne suffisent
 * pas pour un titre mesuré très rapide, car des tubes comme « Eye Of The Tiger » s'y glissent.
 */
export function calm({ energy, acoustic, dance, ballad = 0 }) {
  const measured = [energy, acoustic, dance].every((value) => typeof value === "number")
    ? 1 / (1 + Math.exp(8.9 * energy - 4 * Math.sqrt(acoustic) + 5 * dance - 7.3))
    : null;
  const sure = ballad >= 3 || (ballad === 2 && (measured ?? 1) > CALM_DOUBT);
  return sure ? Math.max(BALLAD_CALM, measured ?? 0) : measured;
}

/**
 * Écart d'ambiance : une ballade et un titre de hard rock du même artiste, environ 1. Le côté dansant compte
 * autant que l'énergie : dans les deux tests à l'aveugle, c'est l'écart le plus lié aux mauvaises notes.
 * Passer du calme au rapide coûte bien plus, mais une petite différence ne coûte rien de plus.
 */
export const moodGap = (a, b) =>
  gap(a.energy, b.energy) +
  gap(a.dance, b.dance) +
  0.5 * gap(a.acoustic, b.acoustic) +
  0.3 * gap(a.bright, b.bright) +
  CALM_WEIGHT * Math.max(0, gap(calm(a), calm(b)) - CALM_FREE);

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

/**
 * « Change direction » : de -0,5 à 0,5 selon qu'un titre va dans le sens voulu (-1 : plus calme, 1 : plus animé).
 * Sans les mesures qu'il faut à `calm`, l'énergie seule ; inconnue, elle ne compte pas.
 */
export function leanOf(song, mood) {
  if (!mood || typeof song?.energy !== "number") return 0;
  const slow = calm(song);
  return mood * ((slow === null ? song.energy : 1 - slow) - 0.5);
}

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
 * Deux titres qui suivent le même ancrage vont-ils aussi ensemble ? Le bloc doit se tenir, pas seulement
 * tourner autour de son premier titre.
 * @param {number} shared playlists qui contiennent les deux
 */
export const matesScore = (a, b, shared) =>
  MATES_LISTS * listScore(shared) - MATES_MOOD * Math.max(0, moodGap(a, b) - 0.2);

/**
 * Les 4 titres qui suivent l'ancrage : d'abord les places d'artistes nouveaux, puis celles
 * d'artistes connus, puis les meilleurs restants. Un seul titre par artiste.
 * @template {{ artist: string, fresh: boolean, fit: number }} T
 * @param {T[]} ranked
 * @param {number} wantFresh
 * @param {(a: T, b: T) => number} [mates] accord entre deux titres choisis ; -Infinity : jamais ensemble
 */
export function chooseFour(ranked, wantFresh, mates = () => 0) {
  /** @type {T[]} */
  const picks = [];
  const artists = new Set();
  const take = (accept, limit) => {
    for (; limit > 0 && picks.length < BLOCK_SIZE - 1; limit -= 1) {
      /** @type {T | null} */
      let best = null;
      let top = Number.NEGATIVE_INFINITY;
      for (const item of ranked) {
        if (artists.has(item.artist) || !accept(item)) continue;
        const accord = picks.reduce((sum, pick) => sum + mates(item, pick), 0) / (picks.length || 1);
        if (item.fit + accord > top) {
          best = item;
          top = item.fit + accord;
        }
      }
      if (!best) return;
      artists.add(best.artist);
      picks.push(best);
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
 * @param {(a: any, b: T) => number} cost `a` vaut null pour le premier élément quand rien ne passe avant
 * @param {T | null} [start] ce qui passe avant, sans être renvoyé
 * @param {T | null} [end] ce qui passe après, sans être renvoyé
 * @returns {T[]}
 */
function shortestPath(items, cost, start = null, end = null) {
  let best = { cost: Number.POSITIVE_INFINITY, order: items };
  const walk = (last, left, order, total) => {
    if (!left.length && last && end) total += cost(last, end);
    if (total >= best.cost) return;
    if (!left.length) best = { cost: total, order };
    for (const item of left)
      walk(
        item,
        left.filter((other) => other !== item),
        [...order, item],
        total + cost(last, item),
      );
  };
  walk(start, items, [], 0);
  return best.order;
}

/** L'ordre qui change le moins de tempo, d'énergie et d'époque d'un titre à l'autre, l'ancrage en premier. */
export const smoothOrder = (anchor, songs) => [anchor, ...shortestPath(songs, step, anchor)];

const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

/**
 * Passer du très calme au très fort, ou l'inverse. Au carré : un seul grand saut s'entend plus que deux moyens.
 * Un titre sans mesure compte comme la moyenne de son bloc.
 */
function calmJump(tracks, last, next) {
  const ofBlock = (songs) => mean(songs.map(calm).filter((value) => value !== null));
  return gap(calm(last) ?? ofBlock(tracks), calm(next[0]) ?? ofBlock(next)) ** 2;
}

/**
 * Ce que coûte le passage d'un bloc au suivant, et l'ordre du premier bloc qui le rend le plus doux :
 * son ancrage reste en tête, mais son dernier titre annonce le bloc d'après.
 */
function linkTo(tracks, next) {
  const [anchor, ...songs] = tracks;
  const length = (order) => order.slice(1).reduce((sum, song, i) => sum + step(order[i], song), 0);
  const shortest = length(smoothOrder(anchor, songs));
  const link = (last) => LINK_STEP * step(last, next[0]) + LINK_CALM * calmJump(tracks, last, next);
  let best = { cost: link(tracks.at(-1)) + length(tracks) - shortest, order: tracks };
  for (const last of songs) {
    const before = songs.filter((song) => song !== last);
    // Le chemin le plus court qui finit par `last`
    const middle = shortestPath(before, step, anchor, last);
    const order = [anchor, ...middle, last];
    const cost = link(last) + length(order) - shortest;
    if (cost < best.cost) best = { cost, order };
  }
  return best;
}

// Plus que tout ce qu'un ordre peut coûter
const NOT_FIRST = 1e6;

/**
 * L'ordre des blocs : deux blocs voisins partagent le plus d'artistes autour d'eux (genres proches),
 * et un bloc peut finir par un titre qui ressemble au premier du suivant. Un saut du calme au fort coûte
 * plus que l'écart de genre : la session monte ou descend par étapes.
 * @template {{ tracks: any[] }} T
 * @param {T[]} blocks
 * @param {(block: T) => Set<any>} around artistes ou playlists autour d'un bloc
 * @param {T | null} [start] bloc déjà placé avant ceux-ci
 * @param {(block: T) => boolean} [opens] peut-il ouvrir la session ? Sans effet si aucun ne le peut
 */
export function orderBlocks(blocks, around, start = null, opens = () => true) {
  const known = new Map();
  const cost = (a, b) => {
    if (!a) return opens(b) ? 0 : NOT_FIRST;
    if (!known.has(a)) known.set(a, new Map());
    const costs = known.get(a);
    if (!costs.has(b)) {
      const shared = [...around(a)].filter((id) => around(b).has(id)).length;
      costs.set(b, (LINK_GENRE * 10) / (shared + 10) + linkTo(a.tracks, b.tracks).cost);
    }
    return costs.get(b);
  };
  return shortestPath(blocks, cost, start);
}

/**
 * Une fois les blocs dans l'ordre : chacun, sauf le dernier, finit par le titre qui mène le mieux au suivant.
 * @template {{ tracks: any[] }} T
 * @param {T[]} blocks
 * @returns {T[]}
 */
export const linkBlocks = (blocks) =>
  blocks.map((block, i) =>
    i + 1 < blocks.length ? { ...block, tracks: linkTo(block.tracks, blocks[i + 1].tracks).order } : block,
  );
