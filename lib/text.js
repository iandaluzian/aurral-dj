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
// « Requiem, K. 626 : Mozart: Requiem » → « Mozart ». Les fiches de classique sont celles des interprètes :
// le compositeur n'est que dans le titre, un seul nom suivi de deux-points
const COMPOSED =
  /(?:^|: ?)(?:\p{Lu}\. ?)*(\p{Lu}[\p{L}'’-]{2,})(?:, \p{Lu}{1,3})?(?: \/ (?:Orch|Arr|Trans)[^:]{1,25})?: /u;
/** Le compositeur écrit dans un titre de classique, ou "". */
export const composerOf = (title) => norm(COMPOSED.exec(String(title ?? ""))?.[1]);
/** Une œuvre de ce compositeur, jouée par un autre ? Rachmaninoff et Rachmaninov : le même. */
export function composedBy(title, name) {
  const written = composerOf(title).slice(0, 8);
  const last = norm(
    String(name ?? "")
      .split(/\s+/)
      .at(-1),
  ).slice(0, 8);
  return last.length >= 4 && written === last;
}
// « Act II » et « Act 2 »
const ROMAN = ["i", "ii", "iii", "iv", "v", "vi", "vii", "viii"];

// Les mots de l'œuvre : sans compositeur, numéro d'opus, parenthèses ni pluriel (« Trois Gymnopédies: No. 1 »)
const workWords = (title) => {
  const found = COMPOSED.exec(title);
  const words = String(title)
    .slice(found ? found.index + found[0].length : 0)
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\(.*?(\)|$)|\[.*?(\]|$)/g, "")
    .replace(/\b(op|bwv|kv?|rv|hwv|woo|cd|d|r|z|l|m|s|p|th|b)\.? ?\d+[a-z]?\b/g, "")
    .replace(/\bn(o\.?|\.|°|º) ?(?=\d)/g, "no ")
    .split(/[^\p{L}\p{N}]+/u);
  const plain = (word) => String(ROMAN.indexOf(word) + 1 || word.replace(/(?<=\p{L}{4})s$/u, ""));
  return new Set(words.filter((word) => word && word !== "and").map(plain));
};

// Titres de classique seulement : « I Want You » et « I Want You Back » n'ont rien à voir
const CLASSICAL =
  /\b(op|bwv|kv?|rv|hwv|woo)\.? ?\d|\bn(o\.?|[.°º]) ?\d|\bin [a-g]\b|\b(major|minor|majeur|mineur|dur|moll)\b/i;
export function sameWork(one, other) {
  if (![one, other].some((title) => CLASSICAL.test(title) || composerOf(title))) return false;
  const within = (a, b) => {
    const [few, many] = [a, b].sort((x, y) => x.size - y.size);
    const least = few.size === many.size ? 2 : 3;
    return few.size >= least && [...few].every((word) => many.has(word));
  };
  const [first, second] = [wordsOf(one), wordsOf(other)];
  if (Math.min(first.size, second.size) >= 3 && within(first, second)) return true;
  return within(workWords(one), workWords(other));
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
  { id: 191347, name: /^(serge[iy]? \S*\s?)?ra[ck]hmanino(v|ff?|w)$/ },
  { id: 10523, name: /^(richard )?wagner$/ },
  { id: 14725, name: /^(gustav )?holst$/ },
  { id: 4225, name: /^(carl )?orff$/ },
  { id: 437166, name: /^(ni[ck]ola[iïy] )?rimsk[iy][- ]korsakov$/ },
  { id: 7692, name: /^(camille )?saint[- ]sa[eë]ns$/ },
];
export const composerId = (name) => {
  const written = String(name ?? "")
    .normalize("NFC")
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
// Au mot « Noël » s'ajoutent les chants qui ne le disent pas : les plus présents dans des playlists publiques de Noël.
// Santa Monica, Santa Maria et « Mi Santa » (« ma sainte ») n'en sont pas.
export const CHRISTMAS = new RegExp(
  [
    /christmas|xmas|no[eë]l|jingle|new year.?s eve|navidad|weihnacht|(?<!\b(pueblo|ciudad|tierra|cidade|terra) )\bnatale?\b|december 25/,
    /(?<!\b(la|mi|tu|una|esa|de|mala|sou) )(?!^santa *($|\())\bsanta\b(?! (de|y|agnes|monica|catarina|fe|mar[ií]a|ana|anna|cruz|clara|barbara|luc[ií]a|rosa|esmeralda|marta|teresa|cecilia|catalina|elena|isabel|rita))/,
    /holy night|silent night|angels we have heard|herald angels|minuit,? chr[eé]tiens|douce nuit|stille nacht|noche de paz|adeste fidel[ei]s/,
    /o come,? (all ye|o come)|joy to the world|bethlehem|away in a manger|god rest y[eo]|midnight clear|what child is this|when a child is born/,
    /boy child|mary,? did you know|bleak mid-?winter|king wenceslas|first nowell|royal david|dulci jubilo|divin enfant|anges dans nos/,
    /drummer boy|carol of the bells|ceremony of carols|coventry carol|do you hear what i hear|merrily on high|holly and the ivy|deck the hall/,
    /sleigh ride|let it snow|winter wonderland|wonderful time of the year|rudolph|frosty the|silver bells|mistletoe|tannenbaum|mon beau sapin/,
    /vive le vent|it.?s cold outside|saint nick|marshmallow world|candy cane|auld lang syne|happy holiday|holidays are coming|home for the holidays/,
    /underneath the tree|fairytale of new york|my only wish|stop the cavalry|burrito (sabanero|de bel)|snowman$|one more sleep|we three kings|saw three ships|on the house ?top/,
  ]
    .map((part) => part.source)
    .join("|"),
  "i",
);
// « Joy To The World » est aussi un tube de rock de 1971, sans rapport avec Noël
const NOT_CHRISTMAS = /^(three dog night|hoyt axton)$/i;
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
  (christmas || !CHRISTMAS.test(title) || (/^joy to the world/i.test(title) && NOT_CHRISTMAS.test(artist ?? ""))) &&
  !JUNK.test(title) &&
  !asides(title).some((aside) => JUNK_ASIDE.test(aside)) &&
  !JUNK_ARTIST.test(artist);
