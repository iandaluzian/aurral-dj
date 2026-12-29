// Construit une session et la transforme en playlist.
import { randomInt } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  askPreview,
  createPlaylist,
  deletePlaylist,
  excludedSongs,
  openLibrary,
  PLAYLIST_NAME,
  playEvents,
  waitForPlaylist,
} from "./aurral.js";
import {
  artistScore,
  besideScore,
  blockText,
  chooseFour,
  fitOf,
  leanOf,
  linkBlocks,
  listScore,
  matesScore,
  orderBlocks,
  proven,
  smoothOrder,
  themeBlock,
} from "./blocks.js";
import {
  ANCHOR_LISTS,
  ANCHORS,
  AWAY_DAYS,
  BACK_DAYS,
  BLOCK_SIZE,
  BUILD_BUDGET_MS,
  CACHE_BYTES,
  CACHE_DAYS,
  DAY,
  DETAILED,
  DIRECTIONS,
  ECHO_DAYS,
  ECHO_WEIGHT,
  FAVOURITE_PLAYS,
  FOUND_PER_BLOCK,
  FULL_PLAY_MS,
  GENRE_NAMES,
  LIBRARY_BONUS,
  LIBRARY_BONUS_OFF,
  LIBRARY_PER_BLOCK,
  LOOSE_FIT,
  MOOD_ANCHOR,
  MOOD_LEAN,
  MOOD_SEEDS,
  MOOD_SONGS,
  NEXT_HOURS,
  OTHER_SONGS,
  PLANNED_SEEDS,
  RADIO_FIT,
  REFERENCES,
  REPLACEMENTS,
  REST_SESSIONS,
  SERVED_KEPT,
  SESSION_BLOCKS,
  SESSION_SEEDS,
  SHARE,
  SHARE_STEP,
  SIMILAR_DAYS,
  SIMILAR_WAIT_MS,
  SONGS_PER_ARTIST,
  SOUND_AHEAD,
  SOUND_DAYS,
  SPENT_KEPT,
  TIRED_MALUS,
  VERSION,
} from "./config.js";
import { createDeezer, yearOf } from "./deezer.js";
import { keepSessions, loadHistory } from "./history.js";
import { createListenBrainz } from "./listenbrainz.js";
import { awaySongs, kindRates, loadListening, tiredArtists } from "./listening.js";
import { createChecker, loadPlayable, savePlayable, whyStopped } from "./playability.js";
import { shuffleOff } from "./player.js";
import { mulberry32 } from "./random.js";
import { createReccoBeats } from "./reccobeats.js";
import { loadState, readJson, readObject, sweep, update, updateState, userFile, writeJson } from "./state.js";
import {
  artistKey,
  buildTaste,
  chooseSeeds,
  chooseStarts,
  findToReplay,
  knows,
  linkNames,
  loadSpotify,
  pastYears,
  pickWeighted,
  playsIn,
  sampleTitle,
  seedsOfYear,
} from "./taste.js";
import { CHRISTMAS, composedBy, composerOf, nonLatin, norm, sameWork, songKey } from "./text.js";

const keyOf = (song) => songKey(song.artist, song.title);

// Un seul titre par artiste : en classique, par compositeur aussi (deux extraits du « Requiem » de Mozart)
const sameComposer = (one, other) => composerOf(one) !== "" && composerOf(one) === composerOf(other);

// Un titre déjà vérifié reste dans le bloc quand on remplace les autres
const VERIFIED = 100;
const isVerified = (verdict) => verdict === "full" || verdict === "library";

/**
 * Vérifie des titres et remplace ceux qui n'ont pas de version entière.
 * `choose()` propose des titres sans ceux de `rejected`, et null si c'est impossible.
 * Renvoie la dernière proposition ; un titre qui manque encore est dans `rejected`.
 */
async function verified({ choose, songsOf, checker, verdicts, rejected, until }) {
  let choice = await choose();
  for (let round = 0; checker && choice; round += 1) {
    const songs = songsOf(choice);
    const answers = await Promise.all(
      songs.map((song) => Promise.race([checker.check(song), until.then(() => "unknown")])),
    );
    songs.forEach((song, i) => {
      verdicts.set(keyOf(song), answers[i]);
      if (answers[i] === "none") rejected.add(keyOf(song));
    });
    if (!answers.includes("none") || round === REPLACEMENTS) break;
    choice = await choose();
  }
  return choice;
}

const never = new Promise(() => {});
const libraryBonus = (library, checker, song) => {
  if (!library?.has(song)) return 0;
  return checker?.stopped() ? LIBRARY_BONUS_OFF : LIBRARY_BONUS;
};
// Une copie : les titres viennent du cache Deezer, qui est enregistré
const withStatus = (song, verdicts) => ({ ...song, status: verdicts.get(keyOf(song)) ?? "unknown" });

/** Combien de playlists contiennent à la fois ce titre et l'ancrage ? */
const sharedLists = (mixes, song, anchor) => {
  const own = (anchor && mixes.get(keyOf(anchor))) ?? [];
  return (mixes.get(keyOf(song)) ?? []).filter((number) => own.includes(number)).length;
};

/** Tout ce que Deezer dit autour d'un artiste de départ. */
async function profileOf(deezer, seed) {
  const [top, related, lists, ...radios] = await Promise.all([
    deezer.top(seed.id),
    deezer.related(seed.id),
    deezer.lists(seed),
    deezer.radio(seed.id, 0),
    deezer.radio(seed.id, 1),
  ]);
  return { top, related, lists, radios };
}

/**
 * Prépare un artiste de départ : son profil, 3 titres d'ancrage tirés dans l'ordre et les titres
 * dont ListenBrainz cherchera les voisins (ses titres connus sur Deezer, jamais tes écoutes).
 */
export async function planBlock({
  deezer,
  taste,
  seed,
  year = null,
  prepared = null, // titres d'ancrage déjà tirés, avec leurs voisins ListenBrainz en cache
  avoid,
  random,
  library = null,
  checker = null,
  again = null, // découverte à rejouer : c'est elle, le titre d'ancrage
  sound = null,
  mood = 0, // -1 : plus calme, 1 : plus animé
}) {
  const profile = await profileOf(deezer, seed);
  await library?.load([seed.name], 1);
  const counts = new Map(profile.lists.songs.map((song) => [keyOf(song), song.n]));
  // Un titre connu de l'artiste, mais pas celui qui tourne en boucle,
  // et plutôt un titre que les playlists mettent à côté d'autres artistes
  const own = profile.top
    .filter((song) => song.artistId === seed.id || composedBy(song.title, seed.name))
    .filter((song) => !avoid.has(keyOf(song)) && !checker?.refuses(song))
    .slice(0, 15);
  // `top` ne donne pas les codes ISRC, les playlists si : sans eux il faudrait une fiche par titre
  const codes = new Map(profile.lists.songs.map((song) => [keyOf(song), song.isrc]));
  // ReccoBeats en panne : les fiches Deezer, une par titre, ne disent rien de l'énergie
  const energies =
    mood && !sound?.down?.()
      ? await described(
          { deezer, sound },
          own.slice(0, MOOD_SONGS).map((song) => ({ ...song, isrc: codes.get(keyOf(song)) })),
        )
      : [];
  const moods = new Map(energies.map((song) => [keyOf(song), Math.exp(MOOD_ANCHOR * leanOf(song, mood))]));
  const weight = (song) => {
    const played = taste.songs.get(keyOf(song));
    const then = year ? playedIn(taste, song, year) : 0;
    const known = played ? 2 + Math.sqrt(played.full) + (played.liked ? 2 : 0) : 0.6;
    const base = taste.artists.size ? (then ? 10 + then : known) : 1 - own.indexOf(song) / 24;
    const tired = then ? 1 : 1 + (played?.recent ?? 0) / 3;
    return (
      ((base + libraryBonus(library, checker, song)) *
        (moods.get(keyOf(song)) ?? 1) *
        (1 + ANCHOR_LISTS * Math.min(3, counts.get(keyOf(song)) ?? 0))) /
      tired
    );
  };
  const anchors = again ? [again] : own.filter((song) => prepared?.includes(keyOf(song)));
  while (!again && anchors.length < ANCHORS) {
    const anchor = pickWeighted(
      own.filter((song) => !anchors.includes(song)),
      weight,
      random,
    );
    if (!anchor) break;
    anchors.push(anchor);
  }
  const references = [...anchors, ...own.filter((song) => !anchors.includes(song))].slice(0, REFERENCES);
  const mixes = new Map(profile.lists.songs.map((song) => [keyOf(song), song.in ?? []]));
  const composer = profile.top.filter((song) => composedBy(song.title, seed.name)).length >= ANCHORS;
  return { profile, counts, mixes, anchors, references, composer };
}

/**
 * Tempo, tonalité, volume et année de ces titres. ReccoBeats répond en un appel pour tous ;
 * la fiche Deezer, un appel par titre, ne sert qu'à ceux qui lui manquent.
 */
async function described({ deezer, sound }, songs) {
  const complete = (song) => {
    const known = sound?.of(song);
    return known && { ...song, year: song.year ?? yearOf(song), ...known, gain: known.gain ?? song.gain ?? null };
  };
  await sound?.prepare(songs);
  const cards = await Promise.all(
    songs.map(async (song) => (complete(song) ? song : { ...song, ...(await deezer.track(song.id)) })),
  );
  await sound?.prepare(cards);
  return cards.map((song) => ({ ...(complete(song) ?? song), ballad: deezer.balladLists?.(song) ?? 0 }));
}

/**
 * Prend de l'avance pendant que ListenBrainz répond : les fiches des meilleurs candidats sont lues.
 * Rien n'est attendu : tout finit en cache. Aucune recherche YouTube ici : les premiers blocs en ont besoin.
 */
function headStart({ deezer, sound, taste }, { profile, counts, mixes, anchors }) {
  const { related, lists, radios } = profile;
  const positions = new Map(related.map((item, index) => [item.id, index]));
  const radioArtists = radios.map((list) => new Set(list.map((song) => song.artistId)));
  const best = new Map();
  const ranked = [...lists.songs, ...radios.flat()]
    .map((song) => {
      const evidence = {
        position: positions.get(song.artistId) ?? -1,
        radios: radioArtists.filter((ids) => ids.has(song.artistId)).length,
        lists: lists.artists[song.artistId] ?? 0,
      };
      return {
        song,
        evidence,
        score: artistScore(evidence) + besideScore(counts.get(keyOf(song)) ?? 0, sharedLists(mixes, song, anchors[0])),
      };
    })
    .filter(({ evidence }) => proven(evidence))
    .sort((a, b) => b.score - a.score);
  for (const { song } of ranked) {
    const artist = artistKey(taste, song.artist);
    if (best.size < DETAILED && !best.has(artist)) best.set(artist, song);
  }
  sound?.prepare(ranked.slice(0, SOUND_AHEAD).map(({ song }) => song));
  return described({ deezer, sound }, [...anchors.slice(0, 1), ...best.values()]).catch(() => []);
}

// Nombre d'écoutes d'un titre une année donnée
const playedIn = (taste, song, year) =>
  taste.songs
    .get(songKey(taste.artists.get(artistKey(taste, song.artist))?.name ?? song.artist, song.title))
    ?.years.get(year) ?? 0;

/**
 * Les 4 titres qui suivent un titre d'ancrage : choisis, vérifiés, remplacés au besoin, puis ordonnés.
 * `closeness(candidat)` dit s'il va avec l'ancrage, `tasteOf(candidat)` ajoute les goûts.
 */
async function fillBlock({
  deezer,
  sound,
  anchor,
  candidates,
  closeness,
  tasteOf,
  wantFresh,
  minimum = null, // proximité qui suffit, sans tenir compte de l'ambiance, du volume ni de l'époque
  sharedBy = (_a, _b) => 0, // playlists qui contiennent les deux titres
  mood = 0,
  isSeed = async (_song) => false,
  checker,
  verdicts,
  rejected,
  until,
}) {
  const [reference] = await described({ deezer, sound }, [anchor]);
  const leaning = (song) => MOOD_LEAN * leanOf(song, mood);
  const choose = async () => {
    const artists = new Set();
    const best = [];
    const order = candidates
      .filter(
        ({ song }) =>
          !rejected.has(keyOf(song)) &&
          song.artistId !== anchor.artistId &&
          norm(song.title) !== norm(anchor.title) &&
          !sameWork(song.title, anchor.title),
      )
      .map((item) => ({ ...item, first: closeness(item) + tasteOf(item) + leaning(sound?.of(item.song)) }))
      .sort((a, b) => b.first - a.first);
    for (const item of order) {
      if (best.length >= DETAILED) break;
      if (artists.has(item.artist)) continue;
      artists.add(item.artist);
      best.push(item);
    }
    // D'autres titres des mêmes artistes : le plus partagé n'a pas toujours l'ambiance de l'ancrage.
    // Seulement ceux que ReccoBeats connaît, pour ne pas ajouter d'appels à Deezer.
    const others = [];
    if (sound) {
      const count = new Map();
      for (const item of order) {
        const n = count.get(item.artist) ?? 0;
        count.set(item.artist, n + 1);
        if (artists.has(item.artist) && n > 0 && n < SONGS_PER_ARTIST) others.push(item);
      }
      await sound.prepare(others.map((item) => item.song));
    }
    const pool = [...best, ...others.filter(({ song }) => sound.of(song))];
    const songs = await described(
      { deezer, sound },
      pool.map((item) => item.song),
    );
    const ranked = await Promise.all(
      pool.map(async (item, index) => {
        const song = songs[index];
        const same = await isSeed(item.song);
        const fit = fitOf(closeness(item), tasteOf(item) + leaning(song), song, reference);
        return { ...item, same, song, ...fit, enough: fit.enough || (minimum !== null && closeness(item) >= minimum) };
      }),
    );
    const usable = ranked.filter(({ same, enough }) => enough && !same);
    const four = (apart) =>
      chooseFour(usable, wantFresh, (a, b) =>
        sameWork(a.song.title, b.song.title) || (apart && sameComposer(a.song.title, b.song.title))
          ? Number.NEGATIVE_INFINITY
          : matesScore(a.song, b.song, sharedBy(a.song, b.song)),
      );
    // Deux titres du même compositeur valent mieux qu'un bloc court
    let picks = four(true);
    if (picks.length < BLOCK_SIZE - 1) picks = four(false);
    return picks.length < BLOCK_SIZE - 2 ? null : picks;
  };
  const choice = await verified({
    choose,
    songsOf: (found) => found.map((item) => item.song),
    checker,
    verdicts,
    rejected,
    until,
  });
  const picks = (choice ?? []).filter((item) => !rejected.has(keyOf(item.song)));
  if (picks.length < BLOCK_SIZE - 2) return null;
  const ordered = smoothOrder(
    reference,
    picks.map((item) => item.song),
  );
  return { picks, tracks: checker ? ordered.map((song) => withStatus(song, verdicts)) : ordered };
}

/**
 * @param {any} options `library` : titres de la bibliothèque, `checker` : vérifie qu'un titre
 * se lit en entier, `until` : promesse tenue à l'heure limite. Tous facultatifs.
 */
export async function buildBlock(options) {
  let best = null;
  // Un bloc de 4 titres est déjà utilisable : l'essai suivant ne doit pas le faire perdre à l'heure limite
  const stop = options.until?.then(() => ({ block: null, rest: null, ready: null }));
  const attempt = async (more) => {
    const work = blockFrom({ ...options, ...more });
    const found = await (best && stop ? Promise.race([work, stop]) : work);
    if (found.block && found.block.tracks.length > (best?.tracks.length ?? 0)) best = found.block;
    return found;
  };
  // Trop peu de titres vont avec ce titre d'ancrage : essayer les suivants et garder le bloc le plus long
  const first = await attempt({ plan: options.plan ?? null });
  for (let { rest } = first; rest && best?.tracks.length !== BLOCK_SIZE; ) ({ rest } = await attempt({ plan: rest }));
  // Aucun ne suffit, surtout en classique : volume et époque des enregistrements y varient beaucoup,
  // et les fiches sont celles des interprètes. Les plus proches, alors, même différents
  if (first.ready && best?.tracks.length !== BLOCK_SIZE) await attempt({ plan: first.ready, minimum: LOOSE_FIT });
  // Un compositeur sans playlist à son nom (Liszt) : seules ses radios en parlent
  if (first.ready && !best && (options.seed.sure || first.ready.composer))
    await attempt({ plan: first.ready, minimum: RADIO_FIT });
  return best;
}

async function blockFrom({
  deezer,
  taste,
  seed,
  kind,
  year = null,
  discovery,
  used,
  reserved = new Set(),
  blocked,
  avoid,
  tired = new Set(),
  random,
  library = null,
  checker = null,
  until = never,
  similar = null, // ListenBrainz
  sound = null, // ReccoBeats
  plan = null, // déjà préparé, sinon préparé ici
  again = null,
  mood = 0,
  minimum = null,
}) {
  const nameKey = (name) => artistKey(taste, name);
  const togetherKey = (song) => `${nameKey(song.artist)}|${norm(song.title)}`;
  const seedKey = nameKey(seed.name);
  if (used.artists.has(seedKey)) return { block: null, rest: null, ready: null };
  let ready = plan;
  if (!ready) {
    ready = await planBlock({ deezer, taste, seed, year, avoid, random, library, checker, again, sound, mood });
    await similar?.prepare(ready.references);
  }
  const { profile, counts, mixes, anchors, references } = ready;
  const { related, lists, radios } = profile;
  const titles = used.titles ?? new Set();

  const allowed = (song) => {
    const key = keyOf(song);
    return (
      !used.artists.has(nameKey(song.artist)) &&
      !reserved.has(nameKey(song.artist)) &&
      !blocked.has(nameKey(song.artist)) &&
      !used.songs.has(key) &&
      !titles.has(norm(song.title)) &&
      (!avoid.has(key) || (again !== null && key === keyOf(again))) &&
      !checker?.refuses(song)
    );
  };
  const thatYear = (song) => (year ? playedIn(taste, song, year) : 0);

  // Candidats : playlists, radios et, pour un retour en arrière, titres écoutés cette année-là
  const songs = new Map();
  const add = (song) => {
    const key = keyOf(song);
    if (!songs.has(key)) songs.set(key, song);
  };
  for (const song of [...lists.songs, ...radios.flat()]) add(song);
  if (year) {
    const peers = related
      .map((item) => ({ item, entry: taste.artists.get(nameKey(item.name)) }))
      .filter(({ entry }) => entry && playsIn(entry, year) >= 2)
      .slice(0, 5);
    for (const found of await Promise.all(peers.map(({ item }) => deezer.top(item.id))))
      for (const song of found) if (thatYear(song)) add(song);
  }

  const positions = new Map(related.map((item, index) => [nameKey(item.name), index]));
  const radioArtists = radios.map((list) => new Set(list.map((song) => nameKey(song.artist))));
  const evidenceOf = (song) => ({
    position: positions.get(nameKey(song.artist)) ?? -1,
    radios: radioArtists.filter((names) => names.has(nameKey(song.artist))).length,
    lists: lists.artists[song.artistId] ?? 0,
    n: counts.get(keyOf(song)) ?? 0,
    together: 0,
  });

  const verdicts = new Map();
  const rejected = new Set();
  const bonus = (song) => libraryBonus(library, checker, song) + (isVerified(verdicts.get(keyOf(song))) ? VERIFIED : 0);

  const candidatesFrom = (list) =>
    list
      .filter((song) => song.artistId !== seed.id && nameKey(song.artist) !== seedKey && allowed(song))
      .map((song) => ({
        song,
        artist: nameKey(song.artist),
        evidence: evidenceOf(song),
        fresh: !knows(taste, song.artist),
        noise: random() * 0.15,
      }));
  const candidates = candidatesFrom([...songs.values()]);

  // Trop peu d'artistes : inutile de chercher un titre d'ancrage
  if (new Set(candidates.map((item) => item.artist)).size < BLOCK_SIZE - 2)
    return { block: null, rest: null, ready: null };

  if (library) {
    const strongest = candidates
      .filter(({ evidence }) => proven(evidence))
      .sort((a, b) => artistScore(b.evidence) - artistScore(a.evidence));
    await library.load(new Set(strongest.map(({ song }) => song.artist)), LIBRARY_PER_BLOCK - 1);
  }

  const left = anchors.filter(allowed);
  const anchor = await verified({
    choose: () => left.find((song) => !rejected.has(keyOf(song))) ?? null,
    songsOf: (song) => [song],
    checker,
    verdicts,
    rejected,
    until,
  });
  if (!anchor || rejected.has(keyOf(anchor))) return { block: null, rest: null, ready: null };

  // Titres écoutés à la suite de l'ancrage (ou, pour beaucoup moins, d'un autre titre de l'artiste)
  const together = new Map();
  if (similar) {
    const names = new Map(
      [...related.map((item) => item.name), ...[...songs.values()].map((song) => song.artist)].map((name) => [
        nameKey(name),
        name,
      ]),
    );
    for (const reference of references)
      for (const { artist, title, s: strength } of similar.around(reference)) {
        // « A feat. B » : l'artiste principal, sauf si le nom entier est connu (« Earth, Wind & Fire »)
        const name = names.has(nameKey(artist)) ? artist : artist.split(/,|\s(?:feat\.?|ft\.?|featuring)\s/i)[0].trim();
        const key = `${nameKey(name)}|${norm(title)}`;
        const value = strength * (reference === anchor ? 1 : OTHER_SONGS);
        if (value > (together.get(key)?.value ?? 0)) together.set(key, { value, artist: name, title });
      }
    // Titres que Deezer n'a pas proposés : les mieux placés, d'artistes déjà reliés à celui-ci
    const seen = new Set(candidates.map(({ song }) => togetherKey(song)));
    const extra = [...together]
      .filter(([key, item]) => {
        const artist = nameKey(item.artist);
        return !seen.has(key) && artist !== seedKey && names.has(artist) && allowed(item);
      })
      .sort(([, a], [, b]) => b.value - a.value)
      .slice(0, FOUND_PER_BLOCK);
    const found = await Promise.all(extra.map(([, item]) => deezer.find(names.get(nameKey(item.artist)), item.title)));
    candidates.push(...candidatesFrom(found.filter(Boolean)));
    for (const item of candidates) item.evidence.together = together.get(togetherKey(item.song))?.value ?? 0;
  }

  const wantFresh = kind === "new" ? BLOCK_SIZE - 1 : year ? 1 : Math.ceil((BLOCK_SIZE - 1) * discovery);
  const tasteOf = ({ song, fresh, noise }) =>
    noise +
    bonus(song) +
    (!fresh && wantFresh < BLOCK_SIZE - 1 ? 0.2 : 0) +
    (year && thatYear(song) ? 0.6 : 0) -
    (tired.has(norm(song.artist)) ? TIRED_MALUS : 0);
  // Une autre écriture de l'artiste de départ : ヨルシカ et Yorushika sont deux fiches Deezer
  const isSeed = async (song) => nonLatin(song.artist) && (await deezer.artist(song.artist))?.id === seed.id;
  const filled = await fillBlock({
    deezer,
    sound,
    anchor,
    candidates: minimum === RADIO_FIT ? candidates : candidates.filter(({ evidence }) => proven(evidence)),
    closeness: ({ song, evidence }) =>
      artistScore(evidence) + besideScore(evidence.n, sharedLists(mixes, song, anchor)) + evidence.together,
    tasteOf,
    wantFresh,
    minimum,
    sharedBy: (a, b) => sharedLists(mixes, a, b),
    mood,
    isSeed,
    checker,
    verdicts,
    rejected,
    until,
  });
  const others = left.filter((song) => song !== anchor && !rejected.has(keyOf(song)));
  const rest = others.length ? { ...ready, anchors: others } : null;
  if (!filled) return { block: null, rest, ready };
  const { picks, tracks } = filled;
  const fresh = picks.filter((item) => item.fresh).length;
  // Voisins que tu écoutes déjà, présents dans le bloc
  const mates = picks
    .filter((item) => !item.fresh && item.evidence.position >= 0)
    .sort((a, b) => a.evidence.position - b.evidence.position)
    .map((item) => item.song.artist);
  return {
    rest,
    ready,
    block: {
      seed: { id: seed.id, name: seed.name },
      kind,
      ...blockText(kind, seed.name, mates, fresh, year, again?.title),
      tracks,
      fresh,
      // Pour placer ce bloc à côté d'un bloc du même genre ; pas enregistré
      around: new Set([seed.id, ...related.map((item) => item.id), ...Object.keys(lists.artists).map(Number)]),
    },
  };
}

// Demande libre (« reggae ») : les titres viennent des playlists publiques sur ce sujet.
// Chaque bloc part du titre le plus partagé qui reste, avec des titres des mêmes playlists.
async function buildTheme({
  request,
  theme, // les titres de cette demande
  count,
  discovery,
  deezer,
  sound,
  taste,
  blocked,
  avoid,
  tired,
  random,
  library,
  checker,
  similar,
  until,
  over,
  inTime,
  mood = 0,
}) {
  const nameKey = (name) => artistKey(taste, name);
  const pool = (await inTime(theme, []))
    .filter((song) => !blocked.has(nameKey(song.artist)) && !avoid.has(keyOf(song)) && !checker?.refuses(song))
    .map((song) => ({ song, artist: nameKey(song.artist), fresh: !knows(taste, song.artist), noise: random() * 0.15 }));
  const artistLists = new Map();
  for (const { song, artist } of pool)
    artistLists.set(artist, new Set([...(artistLists.get(artist) ?? []), ...song.lists]));
  if (mood) await inTime(sound?.prepare(pool.slice(0, MOOD_SEEDS * MOOD_SONGS).map(({ song }) => song)), null);
  // Départage au hasard les titres présents dans autant de playlists
  const rank = ({ song, noise }) => song.lists.length + noise * 6 + MOOD_ANCHOR * leanOf(sound?.of(song), mood);
  const popular = [...pool].sort((a, b) => rank(b) - rank(a));
  // De l'avance pendant ce temps : les titres les plus partagés ouvriront les blocs
  const openers = new Map();
  for (const { song, artist } of popular) if (!openers.has(artist)) openers.set(artist, song);
  for (const song of [...openers.values()].slice(0, 2)) checker?.check(song);
  sound?.prepare(popular.slice(0, 2 * SOUND_AHEAD).map(({ song }) => song));
  await inTime(
    Promise.all([
      library?.load(new Set(popular.map(({ song }) => song.artist))),
      notLong(similar?.prepare(popular.slice(0, REFERENCES * 2).map(({ song }) => song))),
    ]),
    null,
  );

  const verdicts = new Map();
  const rejected = new Set();
  const artists = new Set(); // un seul titre par artiste sur toute la session
  const titles = new Set();
  const bonus = (song) => libraryBonus(library, checker, song) + (isVerified(verdicts.get(keyOf(song))) ? VERIFIED : 0);
  const wantFresh = Math.ceil((BLOCK_SIZE - 1) * discovery);
  const free = ({ song, artist }) =>
    !artists.has(artist) && !titles.has(norm(song.title)) && !rejected.has(keyOf(song));
  const session = [];
  const failed = new Set(); // ancrages sans assez de titres autour d'eux
  while (session.length < count && !over()) {
    const anchorItem = await verified({
      choose: () => popular.find((item) => free(item) && !failed.has(item)) ?? null,
      songsOf: (item) => [item.song],
      checker,
      verdicts,
      rejected,
      until,
    });
    if (!anchorItem) break;
    if (!free(anchorItem)) continue;
    const anchor = anchorItem.song;
    const together = new Map(
      (similar?.around(anchor) ?? []).map(({ artist, title, s: strength }) => [
        `${nameKey(artist)}|${norm(title)}`,
        strength,
      ]),
    );
    const candidates = pool
      .filter((item) => free(item) && item.artist !== anchorItem.artist)
      .map((item) => ({ ...item, shared: item.song.lists.filter((list) => anchor.lists.includes(list)).length }))
      .filter(({ shared }) => shared > 0);
    const filled = await inTime(
      fillBlock({
        deezer,
        sound,
        anchor,
        candidates,
        closeness: ({ song, artist, shared }) =>
          Math.min(1, artistLists.get(artist).size / 4) +
          listScore(shared) +
          (together.get(`${artist}|${norm(song.title)}`) ?? 0),
        tasteOf: ({ song, fresh, noise }) =>
          noise +
          bonus(song) +
          (!fresh && wantFresh < BLOCK_SIZE - 1 ? 0.2 : 0) -
          (tired.has(norm(song.artist)) ? TIRED_MALUS : 0),
        wantFresh,
        mood,
        checker,
        verdicts,
        rejected,
        until,
      }),
      null,
    );
    if (!filled) {
      failed.add(anchorItem);
      continue;
    }
    for (const song of filled.tracks) {
      artists.add(nameKey(song.artist));
      titles.add(norm(song.title));
    }
    session.push(filled.tracks);
  }
  const blocks = session.map((tracks) => ({
    tracks,
    around: new Set(tracks.flatMap((song) => song.lists)),
  }));
  return arranged(blocks).map(({ tracks }, index) => themeBlock(tracks, request, index + 1, taste));
}

// Un bloc dont chaque titre est vérifié ouvre la session ; ensuite, les blocs proches se suivent. Avant, tous les
// blocs vérifiés passaient devant : avec 2 blocs vérifiés sur 5, il restait peu de choix, et une session sur deux
// sautait du très calme au très fort. Aurral oublie de toute façon ses recherches avant le deuxième bloc.
// Pour une demande d'artiste, le bloc de cet artiste reste le premier, ou suit les blocs vérifiés s'il ne l'est pas.
function arranged(blocks) {
  const around = (block) => block.around;
  const sure = (block) => block.tracks.every((song) => song.status !== "unknown");
  const start = blocks[0]?.kind === "request" ? blocks[0] : null;
  const rest = blocks.filter((block) => block !== start);
  if (!start) return linkBlocks(orderBlocks(rest, around, null, sure));
  const before = sure(start) ? [] : orderBlocks(rest.filter(sure), around);
  const after = rest.filter((block) => !before.includes(block));
  return linkBlocks([...before, start, ...orderBlocks(after, around, start)]);
}

// ListenBrainz met parfois 10 s : son travail continue, mais on ne l'attend plus
async function notLong(work) {
  const limit = timer(SIMILAR_WAIT_MS);
  await Promise.race([work, limit.done]);
  limit.cancel();
}

/** Une promesse tenue après `ms`, à annuler avec `cancel`. */
function timer(ms) {
  let id;
  const done = new Promise((resolve) => {
    id = setTimeout(resolve, Math.min(Math.max(0, ms), 2 ** 31 - 1));
  });
  return { done, cancel: () => clearTimeout(id) };
}

/**
 * @param {any} options comme `buildBlock`, plus la demande et l'heure limite
 */
export async function buildSession({
  deezer,
  taste,
  request = "",
  seedId = null,
  discovery = 0.6,
  blocked = new Set(),
  avoid = new Set(),
  spent = [], // ceux de `avoid` qui sont seulement récents, du plus récent au plus ancien
  tired = new Set(), // artistes souvent passés
  rested = new Set(), // artistes qui ont ouvert un bloc dans les dernières sessions
  blocks = SESSION_BLOCKS,
  now = Date.now(),
  deadline = Date.now() + BUILD_BUDGET_MS,
  library = null,
  checker = null,
  similar = null,
  sound = null,
  year = null, // tous les blocs dans cette année d'écoute
  next = null, // session préparée après la précédente
  findNow = undefined, // donne la découverte à rejouer, ou null ; appelée quand les noms sont reliés
  find = undefined, // la même, déjà connue
  mood = 0, // « Change direction » : -1 plus calme, 1 plus animé
  familiar = false, // surtout des artistes connus
  away = [], // artistes de la session en cours, dont il faut s'éloigner
  random = next?.draw ? mulberry32(next.draw) : Math.random,
}) {
  // À l'heure limite, un bloc choisi est gardé tel quel ; un peu après, on abandonne ce qui reste
  const limit = timer(deadline - Date.now());
  const late = timer(deadline - Date.now() + 500);
  const inTime = (work, otherwise) => Promise.race([work, late.done.then(() => otherwise)]);
  try {
    await inTime(linkNames(deezer, taste), null);
    if (findNow) find = findNow();
    const blockedKeys = new Set([...blocked].map((key) => taste.aliases.get(key) ?? key));
    const used = { artists: new Set(), songs: new Set(), titles: new Set() };
    const session = [];
    const short = []; // 4 titres : seulement s'il manque des blocs à la fin
    const context = {
      deezer,
      sound,
      taste,
      blocked: blockedKeys,
      avoid,
      // « Something else » : les artistes qu'on vient de quitter peuvent revenir, mais passent après les autres
      tired: new Set([...tired, ...away.map(({ name }) => norm(name))]),
      random,
      library,
      checker,
      mood,
      until: limit.done,
    };
    const over = () => session.length >= blocks || Date.now() >= deadline;
    // Les premiers artistes sont préparés ensemble, et le premier bloc commence dès que le sien est prêt.
    // ListenBrainz est interrogé deux fois : pour ce premier bloc, puis pour tous les autres.
    const buildAll = async (seeds) => {
      const plans = seeds.slice(0, PLANNED_SEEDS).map(async (item) => {
        const plan = await planBlock({ ...context, ...item });
        headStart(context, plan);
        return plan;
      });
      const around = (list) => Promise.all(list).then((ready) => similar?.prepare(ready.flatMap((p) => p.references)));
      const neighbours = [around(plans.slice(0, 1)), around(plans.slice(1))];
      for (const work of [...plans, ...neighbours]) work.catch(() => {});
      const awaited = new Set();
      for (const [index, item] of seeds.entries()) {
        if (over()) break;
        if (used.artists.has(artistKey(taste, item.seed.name))) continue;
        const plan = await inTime(plans[index] ?? planBlock({ ...context, ...item }), null);
        if (!plan) break;
        // Attendu une seule fois : une réponse en retard servira aux blocs suivants
        const turn = Math.min(index, 1);
        if (!awaited.has(turn)) await inTime(notLong(neighbours[turn]), null);
        awaited.add(turn);
        // Les artistes des blocs suivants leur sont gardés : sinon il faudrait en préparer d'autres
        const reserved = new Set(seeds.slice(index + 1, blocks).map(({ seed }) => artistKey(taste, seed.name)));
        const built = await inTime(buildBlock({ ...context, ...item, discovery, used, reserved, similar, plan }), null);
        if (!built) continue;
        // L'artiste demandé reste dans la session, même avec 4 titres
        (built.tracks.length < BLOCK_SIZE && item.kind !== "request" ? short : session).push(built);
        for (const song of built.tracks) {
          used.artists.add(artistKey(taste, song.artist));
          used.songs.add(keyOf(song));
          used.titles.add(norm(song.title));
        }
      }
    };

    // Demande : un artiste précis, sinon un genre ou une ambiance
    const genre = GENRE_NAMES.includes(norm(request));
    let asked = seedId ?? (request && !genre ? await inTime(deezer.artist(request), null) : null);
    // Recherche perdue (quota, panne) : chercher encore, sinon un artiste serait pris pour un genre
    const lost = deezer.lost?.() ?? 0;
    if (request && !genre && !asked && lost && !over()) {
      asked = await inTime(deezer.artist(request), null);
      if (!asked && deezer.lost() > lost) throw new Error(`Couldn't reach Deezer: ${deezer.failure() ?? "no answer"}`);
    }
    if (asked && (seedId || asked.sure || knows(taste, asked.name) || asked.fans >= 20_000)) {
      const near = await inTime(deezer.related(asked.id), []);
      // Les 3 plus proches restent pour le premier bloc ; les blocs suivants s'éloignent un peu
      const others = [...near.slice(3), ...near.slice(0, 3)].map((seed) => ({
        seed,
        kind: knows(taste, seed.name) ? "taste" : "new",
      }));
      if (familiar) others.sort((a, b) => Number(a.kind === "new") - Number(b.kind === "new"));
      const kept = await inTime(inMood({ deezer, sound }, others, mood), others);
      await buildAll([{ seed: asked, kind: "request" }, ...kept]);
    } else if (request) {
      const theme = deezer.theme(request);
      const attempt = (without, more = {}) =>
        buildTheme({
          ...{ ...context, avoid: without, request, theme, count: blocks, discovery, similar, over, inTime },
          ...more,
        });
      // Un genre s'épuise vite : « Calmer » après « trip-hop » ne trouvait déjà plus rien. Les titres récents
      // reviennent alors, les plus anciens d'abord, ceux de la dernière session en dernier. Jamais un titre passé
      const choices = [avoid];
      for (const kept of SPENT_KEPT) {
        const again = new Set(spent.slice(kept));
        if (again.size) choices.push(new Set([...avoid].filter((key) => !again.has(key))));
      }
      // Chaque essai raté prenait des recherches YouTube : le premier bloc n'était plus vérifié. On cherche donc
      // d'abord, sans aucune recherche, de quoi remplir la session
      const quiet = { checker: checker && { ...checker, check: async () => "unknown" } };
      let best = [];
      let unchecked = []; // seulement si le temps manque pour une vraie session
      for (const [index, without] of choices.entries()) {
        if (index < choices.length - 1) {
          const trial = await attempt(without, quiet);
          if (trial.length > unchecked.length) unchecked = trial;
          if (trial.length < blocks && !over()) continue;
        }
        const session = await attempt(without);
        if (session.length > best.length) best = session;
        if (best.length >= blocks || over()) break;
      }
      return best.length ? best : unchecked;
    } else if (year) {
      const count = mood ? MOOD_SEEDS : SESSION_SEEDS;
      const drawn = seedsOfYear(taste, { year, count, blocked: blockedKeys, random });
      const seeds = await inTime(resolveSeeds(deezer, drawn), []);
      await buildAll(await inTime(inMood({ deezer, sound }, seeds, mood), seeds));
    } else {
      // Une autre session a pu rejouer la découverte depuis la préparation : elle reviendrait deux fois de suite
      const due = ({ kind, again }) =>
        kind !== "again" ||
        find === undefined ||
        (find && songKey(again.artist, again.title) === songKey(find.artist, find.title));
      const ready = readySeeds(taste, blockedKeys, next).filter(due);
      // Les titres choisis d'avance sont vérifiés tout de suite, pendant que les blocs se refont
      if (ready.length >= blocks)
        for (const song of likelySongs(next))
          if (!avoid.has(keyOf(song)) && !checker?.refuses(song)) checker?.check(song);
      const near = new Set(away.map(({ name }) => artistKey(taste, name)));
      const far = away.length ? await inTime(neighbourhood(deezer, taste, away), near) : new Set();
      const draw = (without) =>
        chooseSeeds(taste, { count: mood ? MOOD_SEEDS : SESSION_SEEDS, blocked: without, rested, random, now });
      let drawn = draw(new Set([...blockedKeys, ...far]));
      // Trop peu de goûts ailleurs : mieux vaut une session proche que pas de session
      if (drawn.length < blocks) drawn = draw(blockedKeys);
      // Les voisins qui complètent la session restent, eux, d'autres artistes que ceux qu'on vient de quitter
      const others = new Set([...blockedKeys, ...near]);
      const fits = async (song) => {
        if (far.has(artistKey(taste, song.artist))) return false;
        if (mood) await sound?.prepare([song]);
        return leanOf(sound?.of(song), mood) >= 0;
      };
      if (familiar) drawn = drawn.map((item) => (item.kind === "new" ? { ...item, kind: "taste" } : item));
      const found = async () =>
        withFind(
          deezer,
          await withNeighbours(deezer, await resolveSeeds(deezer, drawn), { blocked: others, taste }),
          find,
          fits,
        );
      const seeds = ready.length >= blocks ? ready : await inTime(found(), []);
      await buildAll(await inTime(inMood({ deezer, sound }, seeds, mood), seeds));
    }
    return arranged([...session, ...short].slice(0, blocks));
  } finally {
    limit.cancel();
    late.cancel();
  }
}

const resolveSeeds = async (deezer, drawn) =>
  (
    await Promise.all(
      drawn.map(async ({ kind, entry, year }) => ({
        seed: await deezer.artist(entry.name, sampleTitle(entry)),
        kind,
        year,
      })),
    )
  ).filter(({ seed }) => seed);

/**
 * Garde les artistes qui ont le plus de titres calmes, ou animés, dans l'ordre où ils étaient.
 * Un artiste dont l'énergie est inconnue passe après les autres.
 */
export async function inMood({ deezer, sound }, seeds, mood) {
  if (!mood || !sound || seeds.length <= SESSION_BLOCKS) return seeds;
  const songs = await Promise.all(
    seeds.map(async ({ seed }) => (await deezer.known(seed).catch(() => [])).slice(0, MOOD_SONGS)),
  );
  await sound.prepare(songs.flat());
  const scores = new Map(
    seeds.map((item, i) => {
      const best = songs[i]
        .map((song) => sound.of(song))
        .filter((found) => typeof found?.energy === "number")
        .map((found) => leanOf(found, mood))
        .sort((a, b) => b - a);
      // Le troisième : il lui faut plusieurs titres dans ce sens, pas une exception
      return [item, best[2] ?? -1];
    }),
  );
  const kept = new Set([...seeds].sort((a, b) => scores.get(b) - scores.get(a)).slice(0, SESSION_SEEDS));
  return seeds.filter((item) => kept.has(item));
}

/** Clés de ces artistes et de leurs voisins. */
async function neighbourhood(deezer, taste, artists) {
  const near = await Promise.all(artists.map(({ id }) => (id ? deezer.related(id).catch(() => []) : [])));
  return new Set([...artists, ...near.flat()].map(({ name }) => artistKey(taste, name)));
}

/**
 * La découverte à rejouer ouvre le bloc construit en deuxième ; l'artiste qui y était reste en réserve.
 * `fits(titre)` : va-t-elle dans la direction demandée ?
 */
export async function withFind(deezer, seeds, find, fits = async (_song) => true) {
  const song = find && (await deezer.find(find.artist, find.title));
  if (!song || !seeds.length || !(await fits(song))) return seeds;
  const others = seeds.filter(({ seed }) => seed.id !== song.artistId);
  const item = { seed: { id: song.artistId, name: song.artist }, kind: "again", year: null, again: song };
  const [first, second, ...rest] = others;
  const kept = rest.slice(0, SESSION_BLOCKS - 2);
  return [first, item, ...kept, second, ...rest.slice(SESSION_BLOCKS - 2)].filter(Boolean);
}

/** Trop peu d'artistes connus pour une session : leurs voisins la complètent. */
async function withNeighbours(deezer, seeds, { blocked, taste }) {
  if (!seeds.length || seeds.length >= SESSION_BLOCKS) return seeds;
  const near = await Promise.all(seeds.map(({ seed }) => deezer.related(seed.id)));
  const taken = new Set(seeds.map(({ seed }) => seed.id));
  const added = [];
  // Pas les 3 plus proches : ils servent au bloc de l'artiste connu. Un voisin de chacun, tour à tour
  for (let rank = 3; rank < 25; rank += 1)
    for (const list of near) {
      const seed = list[rank];
      if (!seed || taken.has(seed.id) || blocked.has(artistKey(taste, seed.name))) continue;
      taken.add(seed.id);
      added.push({ seed, kind: "new", year: null });
    }
  return [...seeds, ...added].slice(0, SESSION_SEEDS);
}

/** Les artistes préparés d'avance, sauf ceux refusés depuis ou lus dans un fichier abîmé. */
export function readySeeds(taste, blocked, next, now = Date.now()) {
  if (!Array.isArray(next?.seeds) || !(now - next.at < NEXT_HOURS * 3_600_000)) return [];
  return next.seeds.filter(
    (item) =>
      Number.isSafeInteger(item?.seed?.id) &&
      typeof item.seed.name === "string" &&
      Array.isArray(item.prepared) &&
      (item.kind !== "again" ||
        (Number.isSafeInteger(item.again?.id) &&
          typeof item.again.title === "string" &&
          typeof item.again.artist === "string")) &&
      !blocked.has(artistKey(taste, item.seed.name)),
  );
}

/** Titres choisis d'avance ; ceux d'un fichier abîmé sont ignorés. */
const likelySongs = (next) =>
  (Array.isArray(next?.songs) ? next.songs : []).filter(
    (song) => typeof song?.artist === "string" && typeof song.title === "string" && song.seconds > 0,
  );

/**
 * Prépare la prochaine session sans demande : la construit en entier, tout en cache.
 * Rien n'est vérifié sur YouTube : Aurral n'autorise ces recherches que pendant une action.
 * Le même tirage (`draw`) refait ensuite les mêmes choix, sauf titre introuvable.
 */
export async function prepareNext({ deezer, taste, blocked, now = Date.now(), draw = randomInt(2 ** 31), ...options }) {
  await linkNames(deezer, taste);
  const blockedKeys = new Set([...blocked].map((key) => taste.aliases.get(key) ?? key));
  const drawn = chooseSeeds(taste, {
    count: SESSION_SEEDS,
    blocked: blockedKeys,
    rested: options.rested,
    random: mulberry32(draw),
    now,
  });
  const known = await withNeighbours(deezer, await resolveSeeds(deezer, drawn), { blocked: blockedKeys, taste });
  const { findNow, find = findNow?.() ?? null, ...rest } = options;
  const seeds = await withFind(deezer, known, find);
  const planned = await Promise.all(
    seeds.map(async (item) => {
      const plan = await planBlock({ deezer, taste, random: mulberry32(draw), ...item, avoid: options.avoid });
      return { ...item, prepared: plan.anchors.map(keyOf) };
    }),
  );
  const next = { at: now, draw, seeds: planned };
  const blocks = await buildSession({ ...rest, deezer, taste, blocked, next, now, find });
  const songs = blocks.flatMap((block) => block.tracks);
  return { ...next, songs: songs.map(({ artist, title, album, seconds }) => ({ artist, title, album, seconds })) };
}

// Un nom qui sortirait du dossier, ou le désignerait en entier (« . »), est refusé avant de former un chemin.
// Aurral enregistre les noms en minuscules : le dossier « Alice » est bien celui d'« alice »
export async function spotifyFolder({ dataFolder, user }) {
  const name = String(user.username ?? "");
  if (!name || /[/\\\0]|\.\.|^\.$/.test(name)) return null;
  const root = path.join(dataFolder, "spotify");
  const folders = await readdir(root).catch(() => /** @type {string[]} */ ([]));
  const same = folders.find((folder) => folder.toLowerCase() === name.toLowerCase());
  return path.join(root, folders.includes(name) ? name : (same ?? name));
}

export async function loadTaste(input, { needed }) {
  const spotify = await loadSpotify(await spotifyFolder(input));
  const [events, excluded, served, earlier] = await Promise.all([
    // Une demande, ou l'historique Spotify, suffit : une panne ici ne doit pas empêcher la session
    playEvents(input).catch((error) => {
      if (needed && !spotify.plays.length) throw error;
      console.warn(error.message);
      return [];
    }),
    excludedSongs(input),
    readObject(servedFile(input), {}),
    readObject(earlierFile(input), {}),
  ]);
  const own = events.flatMap((event) => {
    const at = Number(event.playedAt) || Date.parse(event.playedAt);
    if (!event.artist || !event.title || !Number.isFinite(at)) return [];
    const { artist, title } = event;
    // Choisi par DJ, pas par l'auditeur : compte moins, sinon DJ finit par n'écouter que lui-même
    const key = songKey(artist, title);
    const mine = [served[key], ...(Array.isArray(earlier[key]) ? earlier[key] : [])].some((then) => isEcho(then, at));
    // Aurral n'enregistre que les vraies écoutes
    return [{ artist, title, at, ms: FULL_PLAY_MS, weight: mine ? ECHO_WEIGHT : 1 }];
  });
  const wanted = ({ artist, title }) => !excluded.size || !excluded.has(songKey(artist, title));
  const taste = buildTaste({ plays: [...spotify.plays, ...own].filter(wanted), liked: spotify.liked.filter(wanted) });
  // Titres joués ou likés de lui-même, et écoutes de ceux que DJ a proposés
  const chosen = new Set(
    [
      ...spotify.plays.filter(({ ms }) => ms >= FULL_PLAY_MS),
      ...own.filter(({ weight }) => weight === 1),
      ...spotify.liked,
    ].map(keyOf),
  );
  const echoes = own.filter((play) => play.weight < 1 && wanted(play));
  return {
    ...taste,
    own: own.length,
    excluded: excluded.size,
    unread: spotify.unread,
    finds: { echoes, chosen, served },
  };
}

/** Écoute d'un titre que DJ venait de proposer ? */
export const isEcho = (servedAt, playedAt) => playedAt >= servedAt && playedAt - servedAt < ECHO_DAYS * DAY;

// Quand DJ a proposé chaque titre pour la dernière fois
const servedFile = (input) => userFile(input, "served.json");
// Les fois d'avant, à part : une version plus ancienne n'attend qu'une date par titre dans served.json.
// Sans elles, l'écoute d'une découverte revenue depuis passerait pour un choix de l'auditeur
const earlierFile = (input) => userFile(input, "served-before.json");
export async function saveServed(input, keys, at) {
  const before = await readObject(servedFile(input), {});
  const again = keys.filter((key) => Object.hasOwn(before, key));
  if (again.length)
    await update(earlierFile(input), {}, (earlier) => {
      // Une ligne abîmée est oubliée : sinon plus rien ne serait noté
      const valid = Object.fromEntries(Object.entries(earlier).filter(([, times]) => Array.isArray(times)));
      const added = again.map((key) => [key, [before[key], ...(valid[key] ?? [])].slice(0, BACK_DAYS.length)]);
      return Object.fromEntries(
        Object.entries({ ...valid, ...Object.fromEntries(added) })
          .sort(([, [a]], [, [b]]) => b - a)
          .slice(0, SERVED_KEPT),
      );
    });
  await update(servedFile(input), {}, (served) =>
    Object.fromEntries(
      Object.entries({ ...served, ...Object.fromEntries(keys.map((key) => [key, at])) })
        .sort(([, a], [, b]) => b - a)
        .slice(0, SERVED_KEPT),
    ),
  );
}

/** Part de nouveautés : le réglage choisi, un cran de plus ou de moins selon les « Bad mix » récents. */
export function shareFor(setting, misfits = [], now = Date.now()) {
  const said = (why) => misfits.filter((mark) => mark.why === why && now - mark.at < AWAY_DAYS * DAY).length;
  return Math.max(0.05, Math.min(1, SHARE[setting] + SHARE_STEP * Math.sign(said("familiar") - said("unknown"))));
}

/** Retire de la session préparée les artistes passés ou d'un bloc raté depuis : ils n'en ouvriront pas. */
export function withoutDisliked(next, listening, misfits = []) {
  if (!Array.isArray(next?.seeds)) return next;
  const gone = new Set([
    ...Object.entries(listening.skips)
      .filter(([, at]) => at > next.at)
      .map(([key]) => key.split("|")[0]),
    ...misfits.filter(({ at, songs }) => at > next.at && songs.length).map(({ songs }) => norm(songs[0].artist)),
  ]);
  return { ...next, seeds: next.seeds.filter((item) => !gone.has(norm(item?.seed?.name))) };
}

// Ce que les goûts récents écartent : déjà joué, passé, ou d'un bloc raté
function aside(state, listening, taste) {
  const liked = (key) => taste.songs.get(key)?.full >= FAVOURITE_PLAYS;
  const tired = tiredArtists(listening);
  const blocked = new Set([...state.blocked.map((item) => norm(item.name)), ...tired]);
  const away = awaySongs(listening, state.misfits, { liked });
  return {
    avoid: new Set([...state.recent, ...away]),
    spent: state.recent.filter((key) => !away.has(key)),
    tired,
    rested: new Set((state.openers ?? []).flat()),
    // Un seul passage suffit ici : une découverte n'est pas encore un favori
    findNow: () =>
      findToReplay({ ...taste.finds, away: awaySongs(listening, state.misfits), blocked, aliases: taste.aliases }),
  };
}

const CACHES = {
  deezer: { file: "deezer-cache.json", days: CACHE_DAYS },
  similar: { file: "similar-cache.json", days: SIMILAR_DAYS },
  sound: { file: "sound-cache.json", days: SOUND_DAYS },
};

// Un cache trop gros ferait dépasser la mémoire à chaque Start : on repart de zéro
async function openCaches(input) {
  const read = async ({ file }) => {
    try {
      const name = path.join(input.dataFolder, file);
      return (await stat(name)).size > 2 * CACHE_BYTES ? {} : await readJson(name, {});
    } catch {
      return {};
    }
  };
  const [deezer, similar, sound] = await Promise.all([CACHES.deezer, CACHES.similar, CACHES.sound].map(read));
  return { deezer, similar, sound };
}

/** Les réponses les plus récentes, dans la limite de durée et de taille. */
export function freshest(cache, days, bytes = CACHE_BYTES) {
  const kept = [];
  let size = 0;
  const recent = Object.entries(cache).filter(([, item]) => Date.now() - item.at < days * DAY);
  for (const entry of recent.sort(([, a], [, b]) => b.at - a.at)) {
    size += Buffer.byteLength(JSON.stringify(entry));
    if (size > bytes) break;
    kept.push(entry);
  }
  return Object.fromEntries(kept);
}

async function saveCaches(input, caches) {
  for (const [name, { file, days }] of Object.entries(CACHES))
    await writeJson(path.join(input.dataFolder, file), freshest(caches[name], days));
}

/** La préparation en cours, ou null. Une nouvelle session l'interrompt. */
const background = { current: /** @type {object | null} */ (null) };

// Après la réponse de Start : Aurral laisse le plugin tourner encore 60 s, il en faut environ 30.
// Interrompue ou en panne, elle ne change rien : la prochaine session se prépare elle-même.
function startBackground(input, { nextFile, caches, taste }) {
  if (building.size > 1) return; // un autre auditeur attend sa session : lui laisser Deezer
  const mine = {};
  background.current = mine;
  const cancelled = () => background.current !== mine;
  const work = async () => {
    const began = Date.now();
    const state = await loadState(input);
    const deezer = createDeezer({ cache: caches.deezer, cancelled });
    await deezer.ballads();
    const next = await prepareNext({
      deezer,
      similar: createListenBrainz({ cache: caches.similar }),
      sound: createReccoBeats({ cache: caches.sound }),
      taste,
      blocked: new Set(state.blocked.map((item) => norm(item.name))),
      ...aside(state, await loadListening(input), taste),
      discovery: shareFor(state.discovery, state.misfits),
    });
    if (cancelled()) return;
    await saveCaches(input, caches);
    await writeJson(nextFile, next);
    console.log(`next ${JSON.stringify({ ms: Date.now() - began, seeds: next.seeds.length, dz: deezer.calls() })}`);
  };
  work().catch(() => {});
}

// Les départs en un geste de la page, cherchés pendant que la session se construit
async function nextStarts(deezer, taste, state, now) {
  const { artist, year } = chooseStarts(taste, {
    blocked: new Set(state.blocked.map((item) => norm(item.name))),
    rested: new Set((state.openers ?? []).flat()),
    random: Math.random,
    now,
  });
  const found = artist && (await deezer.artist(artist.name, sampleTitle(artist)).catch(() => null));
  return { artist: found ? { id: found.id, name: found.name } : null, year, fresh: taste.artists.size > 0 };
}

/** Auditeurs dont une session se construit. */
const building = new Set();

/**
 * Une session à la fois par auditeur : la seconde supprimerait la playlist que la première vient d'ouvrir.
 * `year` : une année d'écoute passée. `fresh` : presque que du nouveau, cette fois seulement.
 * @param {any} input
 * @param {{ request?: string, seedId?: { id: number, name: string } | null, discovery?: any, year?: number | null,
 *   fresh?: boolean, mood?: number, familiar?: boolean, away?: { id: number | null, name: string }[] }} options
 */
export async function runSession(input, options) {
  const { id } = input.user;
  if (building.has(id)) throw new Error("DJ is already building a session for you. It takes about a minute.");
  building.add(id);
  try {
    return await makeSession(input, options);
  } finally {
    building.delete(id);
  }
}

/**
 * Une nouvelle session dans une autre direction : même demande que la session en cours, mais plus calme,
 * plus animée ou plus familière. `else` : ailleurs, sans la demande.
 */
export async function changeDirection(input, direction) {
  if (!DIRECTIONS.includes(direction)) throw new Error("Choose a direction first.");
  const { session, blocked } = await loadState(input);
  if (!session) throw new Error("Start a session first.");
  if (direction === "else") {
    const seeds = session.blocks.flatMap(({ seed }) => (seed ? [seed] : []));
    const songs = session.blocks.flatMap(({ tracks }) => tracks.map(({ artist }) => ({ id: null, name: artist })));
    return runSession(input, { away: [...seeds, ...songs] });
  }
  const { year = null, fresh = false, mood = 0, familiar = false, ...asked } = session.from ?? fromOlder(session);
  const name = asked.seedId?.name ?? askedArtist(session)?.name ?? asked.request;
  // « Never this artist » depuis : la nouvelle session part des goûts, pas de cet artiste
  const refused = Boolean(name) && blocked.some((item) => norm(item.name) === norm(name));
  const { request = "", seedId = null } = refused ? {} : asked;
  const more =
    direction === "familiar"
      ? { mood, fresh: false, familiar: true }
      : { mood: direction === "calmer" ? -1 : 1, fresh, familiar };
  return runSession(input, { request, seedId, year, ...more });
}

const NEARLY_NEW = "nearly all new";

/** L'artiste demandé, si la session part de lui. */
const askedArtist = (session) => session.blocks.find(({ kind }) => kind === "request")?.seed ?? null;

/**
 * Ce qui était demandé, pour une session d'avant la 0.7 : elle n'a que le texte affiché, et ses blocs.
 * @returns {Partial<NonNullable<import("./types.js").Session["from"]>>}
 */
function fromOlder(session) {
  const { request = "", blocks } = session;
  if (request === NEARLY_NEW) return { fresh: true };
  // « 2015 » venait d'un départ en un geste : ce n'est ni un artiste, ni un genre
  if (blocks.length && blocks.every(({ kind }) => kind === "year")) return { year: Number(request) };
  return { request, seedId: askedArtist(session) };
}
const MOOD_NAMES = { "-1": "calmer", 1: "livelier" };

async function makeSession(
  input,
  {
    request = "",
    seedId = null,
    discovery = undefined,
    year = null,
    fresh = false,
    mood = 0,
    familiar = false,
    away = [],
  },
) {
  const began = Date.now();
  background.current = null; // la préparation en cours s'arrête : cette session passe devant
  const state = await loadState(input);
  state.discovery = Object.hasOwn(SHARE, discovery ?? "") ? discovery : state.discovery;
  await sweep(input.dataFolder);
  const caches = await openCaches(input);
  let built = false;
  const deezer = createDeezer({
    cache: caches.deezer,
    christmas: CHRISTMAS.test(request),
    cancelled: () => built, // ce qui reste en file ne sert plus à personne
  });
  const taste = await loadTaste(input, { needed: !request && !seedId });
  if (year && !pastYears(taste, began).includes(year)) throw new Error("DJ doesn't know enough plays from that year.");
  if (!request && !seedId && !taste.artists.size)
    throw new Error(
      taste.unread
        ? "DJ can't read your Spotify files. Copy them again and restart Aurral, or type an artist or a genre."
        : "DJ doesn't know your taste yet. Type an artist or a genre, or add your Spotify export.",
    );
  const deadline = began + BUILD_BUDGET_MS;
  const [library, memory, listening, playing] = await Promise.all([
    openLibrary(input),
    loadPlayable(input),
    loadListening(input),
    shuffleOff(input),
  ]);
  const similar = createListenBrainz({ cache: caches.similar });
  const sound = createReccoBeats({ cache: caches.sound });
  const nextFile = userFile(input, "next.json");
  const surprise = !request && !seedId && !year && !fresh && !mood && !familiar && !away.length;
  const prepared = surprise ? await readJson(nextFile, null).catch(() => null) : null;
  const next = withoutDisliked(prepared, listening, state.misfits);
  const checker = createChecker({
    ask: (song) => askPreview(input, song),
    memory,
    isLibrary: library.has,
    playing, // le lecteur lui-même : le dernier événement noté peut dater d'avant un redémarrage d'Aurral
    deadline,
  });
  const starts = nextStarts(deezer, taste, state, began);
  const blocks = await buildSession({
    library,
    checker,
    similar,
    sound,
    next,
    deadline,
    deezer,
    taste,
    request,
    seedId,
    year,
    discovery: familiar
      ? shareFor("familiar", state.misfits) - (state.discovery === "familiar" ? SHARE_STEP : 0)
      : shareFor(fresh ? "adventurous" : state.discovery, state.misfits),
    mood,
    familiar,
    away,
    blocked: new Set(state.blocked.map((item) => norm(item.name))),
    ...aside(state, listening, taste),
  }).finally(() => {
    built = true;
  });
  await saveCaches(input, caches);
  if (next) await writeJson(nextFile, null); // ne sert qu'une fois
  await savePlayable(input, checker.learned);
  // Un seul bloc ne fait pas une session : garder la précédente
  if (blocks.length < 2) {
    const failure = deezer.failure();
    throw new Error(
      failure
        ? `Couldn't reach Deezer: ${failure}`
        : surprise
          ? "DJ doesn't know enough of your taste yet. Type an artist or a genre."
          : "Not enough matching songs. Try another artist or genre.",
    );
  }

  const tracks = blocks.flatMap((block) =>
    block.tracks.map((song) => ({
      artistName: song.artist,
      trackName: song.title,
      albumName: song.album,
      durationMs: song.seconds * 1000,
      reason: block.title,
    })),
  );
  const playlistId = await createPlaylist(input, {
    name: PLAYLIST_NAME,
    description: blocks
      .map((block) => block.title)
      .join(" · ")
      .slice(0, 280),
    tracks,
  });
  await waitForPlaylist(input, playlistId);

  const quick = await starts;
  let previous = null;
  let last = null;
  const { session: made } = await updateState(input, (saved) => {
    previous = saved.playlistId;
    last = saved.session;
    saved.discovery = state.discovery;
    saved.starts = quick;
    saved.playlistId = playlistId;
    saved.unread = taste.unread;
    const at = Date.now();
    saved.session = {
      id: at,
      at,
      request: [
        request || (year ? String(year) : fresh ? NEARLY_NEW : mood || familiar ? "surprise" : ""),
        MOOD_NAMES[mood],
        familiar ? "more familiar" : "",
      ]
        .filter(Boolean)
        .join(", "),
      from: { request, seedId, year, fresh, mood, familiar },
      previews: checker.stopped() ? whyStopped(checker.stopped(), { ...memory, ...checker.learned }) : null,
      blocks: blocks.map(({ seed, kind, title, detail, tracks: songs }) => ({
        seed,
        kind,
        title,
        detail,
        tracks: songs.map((song) => ({
          artist: song.artist,
          title: song.title,
          album: song.album,
          ms: song.seconds * 1000,
          status: song.status,
        })),
      })),
    };
    const openers = blocks.flatMap(({ seed }) => (seed ? [artistKey(taste, seed.name)] : []));
    saved.openers = [openers, ...(saved.openers ?? [])].slice(0, REST_SESSIONS);
    // Environ 5 sessions sans répétition
    saved.recent = [...tracks.map((track) => songKey(track.artistName, track.trackName)), ...saved.recent].slice(
      0,
      300,
    );
  });
  // La playlist existe : une erreur ici ne doit plus faire perdre la session
  try {
    // `last` : une session d'avant cette version n'est pas encore dans l'historique
    const known = (await loadHistory(input)).some(({ at }) => at === last?.at);
    await keepSessions(input, known ? [made] : [made, last]);
    await saveServed(
      input,
      tracks.map((track) => songKey(track.artistName, track.trackName)),
      Date.now(),
    );
  } catch (error) {
    console.warn(error.message);
  }
  // Remplace la session précédente
  if (previous) await deletePlaylist(input, previous);
  // Une ligne par session dans le journal d'Aurral, sans aucun nom
  const songs = blocks.flatMap((block) => block.tracks);
  const count = (status) => songs.filter((song) => song.status === status).length;
  console.log(
    `session ${JSON.stringify({
      v: VERSION,
      ms: Date.now() - began,
      blocks: blocks.length,
      songs: songs.length,
      library: count("library"),
      full: count("full"),
      unknown: count("unknown"),
      ...checker.stats,
      stopped: checker.stopped(),
      plays: taste.own,
      excluded: taste.excluded,
      dz: deezer.calls(),
      lb: similar.calls(),
      lbOk: similar.ok(),
      rb: sound.calls(),
      rbOk: sound.ok(),
      ready: next !== null,
      heard: kindRates(listening),
    })}`,
  );
  // Seulement si la session préparée a servi, ou s'il n'y en a pas encore
  if (taste.artists.size && (surprise || !(await readJson(nextFile, null).catch(() => null))))
    startBackground(input, { nextFile, caches, taste });
  const clips =
    checker.stopped() === "refused"
      ? " Full songs aren't available right now, so songs you don't own play as short clips."
      : " YouTube is refusing your server or not answering it, so many songs may play as short clips.";
  // Sans les mesures de ReccoBeats, « Calmer » donne une session comme une autre : le dire
  const read = songs.filter(({ energy }) => typeof energy === "number").length;
  const unsure =
    mood && read < songs.length / 2
      ? ` DJ couldn't tell calm songs from lively ones this time, so it may not feel ${MOOD_NAMES[mood]}.`
      : "";
  const short = blocks.length < SESSION_BLOCKS && deezer.failure() ? " Deezer stopped answering, so it's shorter." : "";
  return {
    message: `${blocks.length} blocks, ${tracks.length} songs. Press play.${unsure}${short}${checker.stopped() ? clips : ""}`,
    destination: { type: "playlist", playlistId },
    refresh: "playlists",
  };
}
