// Mesures automatiques E1 à E5 (elles repèrent un mauvais bloc, elles n'en prouvent aucun bon).
// Règles écrites ici à part, sans reprendre celles du plugin : le juge doit être indépendant.
const norm = (text) =>
  String(text ?? "")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

const JUNK_ANYWHERE =
  /karaoke|originally performed|music box|orgel|tribute|lullaby|8-bit|sped up|slowed|nightcore|commentary|skit|interlude|medley|previously unreleased|outtake/i;
const JUNK_ASIDE =
  /\b(live|cover|instrumental|demo|session|remix|mix|edit|alternate|acoustic|piano version|rerecorded|intro|outro)\b/i;
const CHRISTMAS = /christmas|xmas|santa claus|no[eë]l|jingle|new year'?s eve/i;
// Ce qui est entre parenthèses, entre crochets ou après « - »
const asides = (title) =>
  [...title.matchAll(/\(([^)]*)\)|\[([^\]]*)\]/g)]
    .map((match) => match[1] ?? match[2])
    .concat(title.split(" - ").slice(1));

/** Raison du rejet, ou null si le titre est utilisable. */
export function junkReason({ title, seconds }, minimum = 120) {
  if (JUNK_ANYWHERE.test(title)) return "version sans intérêt";
  if (asides(title).some((aside) => JUNK_ASIDE.test(aside))) return "version entre parenthèses";
  if (CHRISTMAS.test(title)) return "Noël";
  if (seconds < minimum) return "trop court";
  if (seconds > 540) return "trop long";
  return null;
}

export const median = (values) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
export const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);

/** Année la plus ancienne entre la sortie et le code ISRC. */
export function yearOf({ release_date: release, isrc }) {
  const released = Number(String(release ?? "").slice(0, 4)) || null;
  const digits = /^[A-Z]{2}[A-Z0-9]{3}(\d{2})/.exec(isrc ?? "")?.[1];
  const recorded = digits ? Number(digits) + (Number(digits) >= 28 ? 1900 : 2000) : null;
  return released && recorded ? Math.min(released, recorded) : (released ?? recorded);
}
export const gainOf = ({ gain }) => (typeof gain === "number" && gain !== 0 && gain <= -4 ? gain : null);

// Pas entre voisins ; une valeur inconnue ne compte pas
const steps = (values) =>
  values.slice(1).flatMap((value, i) => (value === null || values[i] === null ? [] : [Math.abs(value - values[i])]));

/** Playlists publiques autour d'un artiste, numérotées : le plugin voit les paires des 20 premières, le juge toutes les autres. */
export function keptLists(found, tracksOf, seedId) {
  return found.flatMap((list, number) => {
    const tracks = tracksOf(list.id);
    const counts = new Map();
    for (const { artist } of tracks) counts.set(artist.id, (counts.get(artist.id) ?? 0) + 1);
    const own = counts.get(seedId) ?? 0;
    const others = Math.max(0, ...[...counts].filter(([id]) => id !== seedId).map(([, count]) => count));
    const keep = own >= 1 && own <= tracks.length * 0.5 && counts.size >= 6 && others <= tracks.length * 0.34;
    return keep ? [{ id: list.id, number, artists: new Set(tracks.map(({ artist }) => norm(artist.name))) }] : [];
  });
}
/**
 * Les 20 premières playlists utilisables : celles que le plugin lit. `more` : la suite, qu'il ne lit jamais.
 */
export function eligibleLists(lists, more = false) {
  const owners = new Set();
  return lists
    .filter((list) => {
      if (list.nb_tracks < 15 || list.nb_tracks > 300 || owners.has(list.user?.id)) return false;
      owners.add(list.user?.id);
      return true;
    })
    .slice(...(more ? [20] : [0, 20]));
}

// Une seule playlist peut mettre deux artistes ensemble par hasard
const JUDGES_AGREE = 2;

/** Mesure un bloc. `details` : fiches Deezer des titres ; `judges` : playlists que le plugin n'a pas vues. */
export function measureBlock(songs, { details, judges, minimum }) {
  const others = songs.slice(1);
  const supported = others.filter(
    (song) => judges.filter((list) => list.artists.has(norm(song.artist))).length >= JUDGES_AGREE,
  );
  return {
    complete: songs.length === 5 && new Set(songs.map((song) => norm(song.artist))).size === 5,
    junk: songs.flatMap((song) => {
      const reason = junkReason(song, minimum);
      return reason ? [`${song.artist} - ${song.title} (${reason})`] : [];
    }),
    support: others.length ? supported.length / others.length : 0,
    loudness: median(steps(details.map(gainOf))),
    era: median(steps(details.map(yearOf))),
  };
}
