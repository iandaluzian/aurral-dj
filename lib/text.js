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

// Un même nom écrit autrement : « The Black Eyed Peas », « KoЯn », « Ke$ha », « Belle & Sebastian »
export const looseName = (name) =>
  norm(
    String(name ?? "")
      .toLowerCase()
      .replace(/^the\s+/, "")
      .replace(/я/g, "r")
      .replace(/\$/g, "s")
      .replace(/&/g, " and "),
  );

// « Canon in D » et « Canon & Gigue in D Major, P. 37 » : la même œuvre, par deux interprètes
const wordsOf = (title) =>
  new Set(
    String(title)
      .toLowerCase()
      .split(/[([,:]| for /)[0]
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word && word !== "and"),
  );
// Titres de classique seulement : « I Want You » et « I Want You Back » n'ont rien à voir
const CLASSICAL = /\b(op|bwv|kv?|rv|hwv|woo)\.? ?\d|\bin [a-g]\b|\b(major|minor|majeur|mineur|dur|moll)\b/i;
export function sameWork(one, other) {
  if (!CLASSICAL.test(one) && !CLASSICAL.test(other)) return false;
  const [few, many] = [wordsOf(one), wordsOf(other)].sort((a, b) => a.size - b.size);
  return few.size >= 3 && [...few].every((word) => many.has(word));
}

// Ce qu'on écrit → le nom de la fiche Deezer
const OTHER_NAMES = {
  bach: "Johann Sebastian Bach",
  beethoven: "Ludwig van Beethoven",
  dixiechicks: "The Chicks",
  dvorak: "Antonín Dvořák",
  mozart: "Wolfgang Amadeus Mozart",
};
export const deezerName = (name) => OTHER_NAMES[norm(name)] ?? name;

// Compositeurs dont la recherche de Deezer ne donne pas la vraie fiche, seulement des homonymes
const COMPOSERS = [
  { id: 309998, name: /^(p[iy]\w+ )?(il\S+ )?t(ch|sch)a[iï]kov?w?sk[iy]$/ },
  { id: 289768, name: /^(george? \S+ )?h(ae|ä|a)ndel$/ },
  { id: 11472, name: /^(fran[zc] )?liszt$/ },
  { id: 14981, name: /^(robert )?schumann$/ },
  { id: 13214, name: /^(gabriel )?faur[eé]$/ },
  { id: 6139, name: /^(edvard )?(hagerup )?grieg$/ },
  { id: 10718, name: /^johann strauss( ii| jr\.?)?$/ },
  { id: 8762, name: /^(georges )?bizet$/ },
  { id: 303712, name: /^(serge[iy]? )?proko[fv]iev$/ },
  { id: 6801, name: /^samuel barber$/ },
  { id: 5866, name: /^(johann )?pachelbel$/ },
  { id: 13777, name: /^(jules )?massenet$/ },
  { id: 159192, name: /^(francis )?poulenc$/ },
  { id: 13338, name: /^(charles )?gounod$/ },
];
export const composerId = (name) => {
  const written = String(name ?? "")
    .trim()
    .toLowerCase();
  return COMPOSERS.find((item) => item.name.test(written))?.id ?? null;
};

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
