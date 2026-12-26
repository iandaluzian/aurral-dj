// Construit une session et la transforme en playlist.
import { randomInt } from "node:crypto";
import path from "node:path";
import { askPreview, createPlaylist, deletePlaylist, openLibrary, playEvents, waitForPlaylist } from "./aurral.js";
import {
  artistScore,
  besideScore,
  blockText,
  chooseFour,
  fitOf,
  listScore,
  orderBlocks,
  proven,
  smoothOrder,
  themeBlock,
} from "./blocks.js";
import {
  ANCHOR_LISTS,
  ANCHORS,
  BLOCK_SIZE,
  BUILD_BUDGET_MS,
  CACHE_DAYS,
  DAY,
  DETAILED,
  FOUND_PER_BLOCK,
  FULL_PLAY_MS,
  LIBRARY_BONUS,
  LIBRARY_BONUS_OFF,
  LIBRARY_PER_BLOCK,
  NEXT_HOURS,
  OTHER_SONGS,
  PLANNED_SEEDS,
  REFERENCES,
  REPLACEMENTS,
  SESSION_BLOCKS,
  SESSION_SEEDS,
  SHARE,
  SIMILAR_DAYS,
  SIMILAR_WAIT_MS,
  SONGS_PER_ARTIST,
  SOUND_AHEAD,
  SOUND_DAYS,
  TIRED_MALUS,
  VERSION,
} from "./config.js";
import { createDeezer, yearOf } from "./deezer.js";
import { createListenBrainz } from "./listenbrainz.js";
import { awaySongs, loadListening, tiredArtists } from "./listening.js";
import { createChecker, loadPlayable, savePlayable, whyStopped } from "./playability.js";
import { shuffleOff } from "./player.js";
import { mulberry32 } from "./random.js";
import { createReccoBeats } from "./reccobeats.js";
import { loadState, readJson, updateState, userFile, writeJson } from "./state.js";
import {
  artistKey,
  buildTaste,
  chooseSeeds,
  knows,
  linkNames,
  loadSpotify,
  pickWeighted,
  playsIn,
  sampleTitle,
} from "./taste.js";
import { CHRISTMAS, nonLatin, norm, songKey } from "./text.js";

const keyOf = (song) => songKey(song.artist, song.title);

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
}) {
  const profile = await profileOf(deezer, seed);
  await library?.load([seed.name], 1);
  const counts = new Map(profile.lists.songs.map((song) => [keyOf(song), song.n]));
  // Un titre connu de l'artiste, mais pas celui qui tourne en boucle,
  // et plutôt un titre que les playlists mettent à côté d'autres artistes
  const own = profile.top
    .filter((song) => song.artistId === seed.id && !avoid.has(keyOf(song)) && !checker?.refuses(song))
    .slice(0, 15);
  const weight = (song) => {
    const played = taste.songs.get(keyOf(song));
    const then = year ? playedIn(taste, song, year) : 0;
    const known = played ? 2 + Math.sqrt(played.full) + (played.liked ? 2 : 0) : 0.6;
    const base = taste.artists.size ? (then ? 10 + then : known) : 1 - own.indexOf(song) / 24;
    const tired = then ? 1 : 1 + (played?.recent ?? 0) / 3;
    return (
      ((base + libraryBonus(library, checker, song)) * (1 + ANCHOR_LISTS * Math.min(3, counts.get(keyOf(song)) ?? 0))) /
      tired
    );
  };
  const anchors = own.filter((song) => prepared?.includes(keyOf(song)));
  while (anchors.length < ANCHORS) {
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
  return { profile, counts, mixes, anchors, references };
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
  return cards.map((song) => complete(song) ?? song);
}

/**
 * Prend de l'avance pendant que ListenBrainz répond : le premier titre d'ancrage est vérifié,
 * et les fiches des meilleurs candidats sont lues. Rien n'est attendu : tout finit en cache.
 */
function headStart({ deezer, sound, taste, checker }, { profile, counts, mixes, anchors }) {
  if (anchors[0]) checker?.check(anchors[0]);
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
  isSeed = async (_song) => false,
  checker,
  verdicts,
  rejected,
  until,
}) {
  const [reference] = await described({ deezer, sound }, [anchor]);
  const choose = async () => {
    const artists = new Set();
    const best = [];
    const order = candidates
      .filter(({ song }) => !rejected.has(keyOf(song)) && norm(song.title) !== norm(anchor.title))
      .map((item) => ({ ...item, first: closeness(item) + tasteOf(item) }))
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
        return { ...item, same, song, ...fitOf(closeness(item), tasteOf(item), song, reference) };
      }),
    );
    const picks = chooseFour(
      ranked.filter(({ same, enough }) => enough && !same),
      wantFresh,
    );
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
  let plan = options.plan ?? null;
  let best = null;
  // Trop peu de titres vont avec ce titre d'ancrage : essayer les suivants et garder le bloc le plus long
  const stop = options.until?.then(() => ({ block: null, rest: null }));
  for (;;) {
    const work = blockFrom({ ...options, plan });
    // Un bloc de 4 titres est déjà utilisable : l'essai suivant ne doit pas le faire perdre à l'heure limite
    const { block, rest } = await (best && stop ? Promise.race([work, stop]) : work);
    if (block && block.tracks.length > (best?.tracks.length ?? 0)) best = block;
    if (best?.tracks.length === BLOCK_SIZE || !rest) return best;
    plan = rest;
  }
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
}) {
  const nameKey = (name) => artistKey(taste, name);
  const togetherKey = (song) => `${nameKey(song.artist)}|${norm(song.title)}`;
  const seedKey = nameKey(seed.name);
  if (used.artists.has(seedKey)) return { block: null };
  let ready = plan;
  if (!ready) {
    ready = await planBlock({ deezer, taste, seed, year, avoid, random, library, checker });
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
      !avoid.has(key) &&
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
  if (new Set(candidates.map((item) => item.artist)).size < BLOCK_SIZE - 2) return { block: null };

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
  if (!anchor || rejected.has(keyOf(anchor))) return { block: null };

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
    candidates: candidates.filter(({ evidence }) => proven(evidence)),
    closeness: ({ song, evidence }) =>
      artistScore(evidence) + besideScore(evidence.n, sharedLists(mixes, song, anchor)) + evidence.together,
    tasteOf,
    wantFresh,
    isSeed,
    checker,
    verdicts,
    rejected,
    until,
  });
  const others = left.filter((song) => song !== anchor && !rejected.has(keyOf(song)));
  const rest = others.length ? { ...ready, anchors: others } : null;
  if (!filled) return { block: null, rest };
  const { picks, tracks } = filled;
  const fresh = picks.filter((item) => item.fresh).length;
  // Voisins que tu écoutes déjà, présents dans le bloc
  const mates = picks
    .filter((item) => !item.fresh && item.evidence.position >= 0)
    .sort((a, b) => a.evidence.position - b.evidence.position)
    .map((item) => item.song.artist);
  return {
    rest,
    block: {
      seed: { id: seed.id, name: seed.name },
      kind,
      ...blockText(kind, seed.name, mates, fresh, year),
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
}) {
  const nameKey = (name) => artistKey(taste, name);
  const pool = (await inTime(deezer.theme(request), []))
    .filter((song) => !blocked.has(nameKey(song.artist)) && !avoid.has(keyOf(song)) && !checker?.refuses(song))
    .map((song) => ({ song, artist: nameKey(song.artist), fresh: !knows(taste, song.artist), noise: random() * 0.15 }));
  const artistLists = new Map();
  for (const { song, artist } of pool)
    artistLists.set(artist, new Set([...(artistLists.get(artist) ?? []), ...song.lists]));
  // Départage au hasard les titres présents dans autant de playlists
  const popular = [...pool].sort((a, b) => b.song.lists.length + b.noise * 6 - (a.song.lists.length + a.noise * 6));
  // De l'avance pendant ce temps : les titres les plus partagés ouvriront les blocs
  const openers = new Map();
  for (const { song, artist } of popular) if (!openers.has(artist)) openers.set(artist, song);
  for (const song of [...openers.values()].slice(0, count)) checker?.check(song);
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

// Les blocs dont chaque titre est vérifié passent devant ; à part cela, les genres proches se suivent.
// Pour une demande d'artiste, le bloc de cet artiste reste le premier.
function arranged(blocks) {
  const around = (block) => block.around;
  const doubtful = (block) => block.tracks.some((song) => song.status === "unknown");
  const start = blocks[0]?.kind === "request" ? blocks[0] : null;
  const rest = blocks.filter((block) => block !== start);
  const sure = orderBlocks(
    rest.filter((block) => !doubtful(block)),
    around,
    start,
  );
  const last = orderBlocks(rest.filter(doubtful), around, sure.at(-1) ?? start);
  if (!start) return [...sure, ...last];
  return doubtful(start) ? [...sure, start, ...last] : [start, ...sure, ...last];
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
  tired = new Set(), // artistes souvent passés
  blocks = SESSION_BLOCKS,
  now = Date.now(),
  deadline = Date.now() + BUILD_BUDGET_MS,
  library = null,
  checker = null,
  similar = null,
  sound = null,
  next = null, // session préparée après la précédente
  random = next?.draw ? mulberry32(next.draw) : Math.random,
}) {
  // À l'heure limite, un bloc choisi est gardé tel quel ; un peu après, on abandonne ce qui reste
  const limit = timer(deadline - Date.now());
  const late = timer(deadline - Date.now() + 500);
  const inTime = (work, otherwise) => Promise.race([work, late.done.then(() => otherwise)]);
  try {
    await inTime(linkNames(deezer, taste), null);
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
      tired,
      random,
      library,
      checker,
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
      for (const [index, item] of seeds.entries()) {
        if (over()) break;
        if (used.artists.has(artistKey(taste, item.seed.name))) continue;
        const plan = await inTime(plans[index] ?? planBlock({ ...context, ...item }), null);
        if (!plan) break;
        await inTime(notLong(neighbours[Math.min(index, 1)]), null);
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
    const asked = seedId ?? (request ? await inTime(deezer.artist(request), null) : null);
    if (asked && (seedId || knows(taste, asked.name) || asked.fans >= 20_000)) {
      const near = await inTime(deezer.related(asked.id), []);
      // Les 3 plus proches restent pour le premier bloc ; les blocs suivants s'éloignent un peu
      await buildAll([
        { seed: asked, kind: "request" },
        ...[...near.slice(3), ...near.slice(0, 3)].map((seed) => ({
          seed,
          kind: knows(taste, seed.name) ? "taste" : "new",
        })),
      ]);
    } else if (request) {
      return await buildTheme({ ...context, request, count: blocks, discovery, similar, over, inTime });
    } else {
      const ready = readySeeds(taste, blockedKeys, next);
      // Les titres choisis d'avance sont vérifiés tout de suite, pendant que les blocs se refont
      if (ready.length >= blocks)
        for (const song of likelySongs(next))
          if (!avoid.has(keyOf(song)) && !checker?.refuses(song)) checker?.check(song);
      const drawn = chooseSeeds(taste, { count: SESSION_SEEDS, blocked: blockedKeys, random, now });
      const seeds = ready.length >= blocks ? ready : await inTime(resolveSeeds(deezer, drawn), []);
      await buildAll(seeds);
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

/** Les artistes préparés d'avance, sauf ceux refusés depuis ou lus dans un fichier abîmé. */
export function readySeeds(taste, blocked, next, now = Date.now()) {
  if (!Array.isArray(next?.seeds) || !(now - next.at < NEXT_HOURS * 3_600_000)) return [];
  return next.seeds.filter(
    (item) =>
      Number.isSafeInteger(item?.seed?.id) &&
      typeof item.seed.name === "string" &&
      Array.isArray(item.prepared) &&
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
  const drawn = chooseSeeds(taste, { count: SESSION_SEEDS, blocked: blockedKeys, random: mulberry32(draw), now });
  const seeds = await resolveSeeds(deezer, drawn);
  const planned = await Promise.all(
    seeds.map(async (item) => {
      const plan = await planBlock({ deezer, taste, random: mulberry32(draw), ...item, avoid: options.avoid });
      return { ...item, prepared: plan.anchors.map(keyOf) };
    }),
  );
  const next = { at: now, draw, seeds: planned };
  const blocks = await buildSession({ ...options, deezer, taste, blocked, next, now });
  const songs = blocks.flatMap((block) => block.tracks);
  return { ...next, songs: songs.map(({ artist, title, album, seconds }) => ({ artist, title, album, seconds })) };
}

// Un nom qui sortirait du dossier est refusé avant de former un chemin
export const spotifyFolder = ({ dataFolder, user }) =>
  /[/\\]|\.\./.test(user.username) ? null : path.join(dataFolder, "spotify", user.username);

async function loadTaste(input) {
  const spotify = await loadSpotify(spotifyFolder(input));
  const own = (await playEvents(input)).flatMap((event) => {
    const at = Number(event.playedAt) || Date.parse(event.playedAt);
    // Aurral n'enregistre que les vraies écoutes
    return event.artist && event.title && Number.isFinite(at)
      ? [{ artist: event.artist, title: event.title, at, ms: FULL_PLAY_MS }]
      : [];
  });
  return buildTaste({ plays: [...spotify.plays, ...own], liked: spotify.liked });
}

// Ce que les goûts récents écartent : déjà joué, passé, ou d'un bloc raté
const aside = (state, listening) => ({
  avoid: new Set([...state.recent, ...awaySongs(listening, state.misfits)]),
  tired: tiredArtists(listening),
});

const CACHES = {
  deezer: { file: "deezer-cache.json", days: CACHE_DAYS },
  similar: { file: "similar-cache.json", days: SIMILAR_DAYS },
  sound: { file: "sound-cache.json", days: SOUND_DAYS },
};

async function openCaches(input) {
  const read = ({ file }) => readJson(path.join(input.dataFolder, file), {}).catch(() => ({}));
  const [deezer, similar, sound] = await Promise.all([CACHES.deezer, CACHES.similar, CACHES.sound].map(read));
  return { deezer, similar, sound };
}

async function saveCaches(input, caches) {
  for (const [name, { file, days }] of Object.entries(CACHES))
    await writeJson(
      path.join(input.dataFolder, file),
      Object.fromEntries(Object.entries(caches[name]).filter(([, item]) => Date.now() - item.at < days * DAY)),
    );
}

/** La préparation en cours, ou null. Une nouvelle session l'interrompt. */
const background = { current: /** @type {object | null} */ (null) };

// Après la réponse de Start : Aurral laisse le plugin tourner encore 60 s, il en faut environ 30.
// Interrompue ou en panne, elle ne change rien : la prochaine session se prépare elle-même.
function startBackground(input, { nextFile, caches, taste }) {
  const mine = {};
  background.current = mine;
  const cancelled = () => background.current !== mine;
  const work = async () => {
    const began = Date.now();
    const state = await loadState(input);
    const deezer = createDeezer({ cache: caches.deezer, cancelled });
    const next = await prepareNext({
      deezer,
      similar: createListenBrainz({ cache: caches.similar }),
      sound: createReccoBeats({ cache: caches.sound }),
      taste,
      blocked: new Set(state.blocked.map((item) => norm(item.name))),
      ...aside(state, await loadListening(input)),
      discovery: SHARE[state.discovery],
    });
    if (cancelled()) return;
    await saveCaches(input, caches);
    await writeJson(nextFile, next);
    console.log(`next ${JSON.stringify({ ms: Date.now() - began, seeds: next.seeds.length, dz: deezer.calls() })}`);
  };
  work().catch(() => {});
}

export async function runSession(input, { request = "", seedId = null, discovery = undefined }) {
  const began = Date.now();
  background.current = null; // la préparation en cours s'arrête : cette session passe devant
  const state = await loadState(input);
  state.discovery = Object.hasOwn(SHARE, discovery ?? "") ? discovery : state.discovery;
  const caches = await openCaches(input);
  const deezer = createDeezer({
    cache: caches.deezer,
    christmas: CHRISTMAS.test(request),
  });
  const taste = await loadTaste(input);
  if (!request && !seedId && !taste.artists.size)
    throw new Error("DJ doesn't know your taste yet. Type an artist or a genre, or add your Spotify export.");
  const deadline = began + BUILD_BUDGET_MS;
  await shuffleOff(input);
  const [library, memory, listening] = await Promise.all([
    openLibrary(input),
    loadPlayable(input),
    loadListening(input),
  ]);
  const similar = createListenBrainz({ cache: caches.similar });
  const sound = createReccoBeats({ cache: caches.sound });
  const nextFile = userFile(input, "next.json");
  const surprise = !request && !seedId;
  const next = surprise ? await readJson(nextFile, null).catch(() => null) : null;
  const checker = createChecker({
    ask: (song) => askPreview(input, song),
    memory,
    isLibrary: library.has,
    playing: listening.status === "playing",
    deadline,
  });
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
    discovery: SHARE[state.discovery],
    blocked: new Set(state.blocked.map((item) => norm(item.name))),
    ...aside(state, listening),
  });
  await saveCaches(input, caches);
  if (next) await writeJson(nextFile, null); // ne sert qu'une fois
  await savePlayable(input, checker.learned);
  // Un seul bloc ne fait pas une session : garder la précédente
  if (blocks.length < 2) {
    const failure = deezer.failure();
    throw new Error(
      failure ? `Couldn't reach Deezer: ${failure}` : "Not enough matching songs. Try another artist or genre.",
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
    name: "DJ",
    description: blocks
      .map((block) => block.title)
      .join(" · ")
      .slice(0, 280),
    tracks,
  });
  await waitForPlaylist(input, playlistId);

  let previous = null;
  await updateState(input, (saved) => {
    previous = saved.playlistId;
    saved.discovery = state.discovery;
    saved.playlistId = playlistId;
    const at = Date.now();
    saved.session = {
      id: at,
      at,
      request,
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
    // Environ 5 sessions sans répétition
    saved.recent = [...tracks.map((track) => songKey(track.artistName, track.trackName)), ...saved.recent].slice(
      0,
      300,
    );
  });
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
      dz: deezer.calls(),
      lb: similar.calls(),
      lbOk: similar.ok(),
      rb: sound.calls(),
      rbOk: sound.ok(),
      ready: next !== null,
    })}`,
  );
  // Seulement si la session préparée a servi, ou s'il n'y en a pas encore
  if (taste.artists.size && (surprise || !(await readJson(nextFile, null).catch(() => null))))
    startBackground(input, { nextFile, caches, taste });
  const clips =
    checker.stopped() === "refused"
      ? " Full songs aren't available right now, so songs you don't own play as short clips."
      : " YouTube is refusing your server or not answering it, so many songs may play as short clips.";
  return {
    message: `${blocks.length} blocks, ${tracks.length} songs. Press play.${checker.stopped() ? clips : ""}`,
    destination: { type: "playlist", playlistId },
    refresh: "playlists",
  };
}
