// Comparaison des noms et des titres, et filtres des versions sans intérêt.

// Clé de comparaison : sans accents, ponctuation, parenthèses ni « - 2014 Remaster »
export const norm = (text) =>
  String(text ?? "")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/ - .*(remaster|version|mix|edit|mono|stereo).*$/, "")
    .replace(/[^\p{L}\p{N}]/gu, "");

// Sert de clé dans state.json : ne pas changer
export const songKey = (artist, title) => `${norm(artist)}|${norm(title)}`;

export const nonLatin = (text) => /[^\p{Script=Latin}\p{N}\p{P}\p{S}\s]/u.test(text);

// Versions sans intérêt dans une session, où que soit le mot dans le titre
const JUNK =
  /karaoke|originally performed|music box|orgel|tribute|lullaby|8-?bit|sped up|slowed|nightcore|commentary|piano version|\bskit\b|interlude|medley|previously unreleased|outtake/i;
// Seulement entre parenthèses ou après « - » : « Live and Let Die » est un vrai titre
const JUNK_ASIDE =
  /\b(live|cover|instrumental|demo|session|remix|mix|edit|alternate|acoustic|piano version|re-?recorded|intro|outro|ao vivo|en vivo|en directo|en concert)\b/i;
export const CHRISTMAS = /christmas|xmas|santa claus|no[eë]l|jingle|new year'?s eve/i;
// Usines à reprises et compilations sans vrai artiste
export const JUNK_ARTIST =
  /\bcovers?\b|karaoke|tribute|^just (kids|disney|superheroes)|geek music|gaming world|anime zing|various artists|\bplaylist\b|\bhits\b|all-?stars? band|lullaby|music box|8-?bit/i;

// Ce qui est entre parenthèses, entre crochets ou après « - »
const asides = (title) => [
  ...[...title.matchAll(/\(([^)]*)\)?|\[([^\]]*)\]?/g)].map((match) => match[1] ?? match[2]),
  ...title.split(/ [-–—] /).slice(1),
];

export const SONG_SECONDS = 120;
export const SHORT_SONG_SECONDS = 90; // pour un artiste qui a peu de titres
/**
 * Un titre a-t-il sa place dans une session ?
 * @param {{ title: string, artist?: string, seconds: number }} song
 * @param {{ minimum?: number, christmas?: boolean }} [options] `christmas` : la demande parle de Noël
 */
export const usable = ({ title, artist, seconds }, { minimum = SONG_SECONDS, christmas = false } = {}) =>
  Boolean(artist && title) &&
  seconds >= minimum &&
  seconds <= 540 &&
  (christmas || !CHRISTMAS.test(title)) &&
  !JUNK.test(title) &&
  !asides(title).some((aside) => JUNK_ASIDE.test(aside)) &&
  !JUNK_ARTIST.test(artist);
