// Pannes et cas limites : une panne, un test. Tout est faux ici : ni réseau, ni vrai Aurral.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import plugin from "../../index.js";
import * as aurral from "../../lib/aurral.js";
import { createDeezer } from "../../lib/deezer.js";
import * as listening from "../../lib/listening.js";
import * as sessions from "../../lib/session.js";
import * as states from "../../lib/state.js";
import * as tastes from "../../lib/taste.js";
import { songKey } from "../../lib/text.js";

// Une vraie milliseconde par pas d'horloge : le disque, lui, ne va pas plus vite
const wait = setTimeout;
const breathe = () => new Promise((resolve) => wait(resolve, 1));

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const QUOTA = { error: { code: 4, message: "Quota limit exceeded" } };

// Un Deezer inventé : 40 artistes voisins, 10 titres chacun, 8 playlists où ils se suivent
const ARTISTS = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, name: `Artiste ${i + 1}`, nb_fan: 50_000 }));
const songOf = (artist, n) => ({
  id: artist.id * 100 + n,
  title: `Titre ${artist.id} ${n}`,
  artist,
  album: { title: "Album" },
  duration: 200,
  rank: 1000 - n,
  gain: -8,
  release_date: "2000-01-01",
});
const every = (n) => ARTISTS.map((artist) => songOf(artist, n % 10));
function deezerAnswer(url) {
  const [, kind, id, what] = url.pathname.split("/");
  const q = url.searchParams.get("q") ?? "";
  if (url.pathname === "/search/artist") return { data: ARTISTS.filter(({ name }) => name === q) };
  if (url.pathname === "/search/playlist")
    return {
      data: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, title: q, nb_tracks: 40, user: { id: i, name: "x" } })),
    };
  if (kind === "playlist") return { data: every(Number(id)) };
  if (kind === "track") return songOf(ARTISTS[Math.floor(Number(id) / 100) - 1], Number(id) % 100);
  if (what === "related") return { data: ARTISTS.filter((artist) => artist.id !== Number(id)).slice(0, 25) };
  if (what === "top") return { data: Array.from({ length: 10 }, (_, n) => songOf(ARTISTS[Number(id) - 1], n)) };
  if (what === "radio") return { data: every(9) };
  return { data: [] };
}

// Chaque test part une heure plus tard : la cadence de Deezer est commune à tout le plugin
let clock = Date.now();

/**
 * Un auditeur, un faux Aurral et de faux services, à l'horloge accélérée. `answer(route, options)` remplace
 * une réponse d'Aurral, `deezer(url, numéro)` une réponse de Deezer ; rien : la réponse normale.
 */
async function fakeWorld(t, { answer = null, deezer = null } = {}) {
  clock += 3_600_000;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: clock });
  // Les appels encore en file finissent, sinon ils bloqueraient le test suivant
  t.after(async () => {
    for (let i = 0; i < 600; i += 1) {
      t.mock.timers.tick(500);
      await new Promise((resolve) => setImmediate(resolve));
    }
  });
  const dataFolder = await mkdtemp(path.join(tmpdir(), "dj-"));
  // Réessayé : la préparation de la session suivante peut finir d'écrire à ce moment-là
  t.after(async () => {
    for (let left = 20; left; left -= 1)
      try {
        return await rm(dataFolder, { recursive: true, force: true });
      } catch {
        await breathe();
      }
  });
  const sent = [];
  let calls = 0;
  let created = 0;
  t.mock.method(globalThis, "fetch", async (input, options = {}) => {
    const url = new URL(input);
    if (url.hostname === "api.deezer.com") return json((await deezer?.(url, ++calls)) ?? deezerAnswer(url));
    if (url.hostname !== "aurral.test") return json({}, 500);
    const route = `${options.method ?? "GET"} ${url.pathname.slice(4)}`;
    sent.push(route);
    const special = await answer?.(route, options);
    if (special) return special;
    if (route === "GET /previews") return new Response(null, { status: 204 });
    if (route === "POST /playlists/static-playlists") return json({ playlistId: `p${++created}` });
    return json(route === "GET /library/artists" ? [] : {});
  });
  const input = {
    dataFolder,
    user: { id: 1, username: "ian" },
    userApi: { url: "http://aurral.test/api", key: "k" },
  };
  /** @template T @param {Promise<T>} work */
  const fast = async (work) => {
    let over = false;
    const done = () => {
      over = true;
    };
    work.then(done, done);
    while (!over) {
      t.mock.timers.tick(50);
      await breathe();
    }
    return work;
  };
  return { input, sent, fast };
}

test("Deezer se tait en cours de route : on cesse de l'appeler, et on le dit", async (t) => {
  const { fast } = await fakeWorld(t);
  let calls = 0;
  const fetchImpl = /** @type {any} */ (
    async (url) => {
      calls += 1;
      if (calls > 3) throw new Error("silence");
      return json(deezerAnswer(new URL(url)));
    }
  );
  const deezer = createDeezer({ fetchImpl });
  for (let id = 1; id <= 30; id += 1) await fast(deezer.top(id));
  assert.ok(calls < 30, String(calls));
  assert.equal(deezer.failure(), "silence");
});

test("recherche d'artiste perdue : la demande reste un artiste", async (t) => {
  const { input, fast } = await fakeWorld(t, { deezer: (_url, n) => (n <= 2 ? QUOTA : null) });
  await fast(sessions.runSession(input, { request: "Artiste 1" }));
  const { session } = await states.loadState(input);
  assert.equal(session?.blocks[0].title, "Around Artiste 1");
});

test("une réponse partielle n'est pas gardée 14 jours", async (t) => {
  const { fast } = await fakeWorld(t);
  const answer = (broken) =>
    /** @type {any} */ (
      async (input) => {
        const url = new URL(input);
        return json(broken && url.pathname === "/playlist/3/tracks" ? QUOTA : deezerAnswer(url));
      }
    );
  const partial = createDeezer({ fetchImpl: answer(true) });
  assert.ok((await fast(partial.lists(ARTISTS[0]))).lists > 0);
  assert.equal(partial.cache["beside:1"], undefined);
  const whole = createDeezer({ fetchImpl: answer(false) });
  await fast(whole.lists(ARTISTS[0]));
  assert.ok(whole.cache["beside:1"]);
});

test("un second Start pendant le premier est refusé, puis de nouveau possible", async (t) => {
  const { input, sent, fast } = await fakeWorld(t);
  const first = sessions.runSession(input, { request: "Artiste 1" });
  await assert.rejects(fast(sessions.runSession(input, { request: "Artiste 2" })), /already building/);
  await fast(first);
  assert.equal(sent.filter((route) => route.startsWith("POST /playlists")).length, 1);
  await fast(sessions.runSession(input, { request: "Artiste 2" }));
});

test("ListenBrainz ne répond pas : 5 s d'attente pour le premier bloc, 5 s pour tous les autres", async (t) => {
  const { fast } = await fakeWorld(t);
  const similar = { prepare: () => new Promise(() => {}), around: () => [], ok: () => true, calls: () => 0 };
  const deezer = createDeezer({ fetchImpl: /** @type {any} */ (async (url) => json(deezerAnswer(new URL(url)))) });
  const taste = tastes.buildTaste({ plays: [] });
  const build = async (options) => {
    const began = Date.now();
    await fast(sessions.buildSession({ deezer, taste, request: "Artiste 1", ...options }));
    return Date.now() - began;
  };
  await build({}); // remplit le cache : seule l'attente de ListenBrainz compte ensuite
  const waited = (await build({ similar })) - (await build({}));
  assert.ok(waited < 13_000, String(waited));
});

test("erreur d'Aurral juste après la création : la session est gardée, sans playlist orpheline", async (t) => {
  const { input, fast } = await fakeWorld(t, {
    answer: (route) => (route.startsWith("GET /playlists/jobs") ? json({}, 500) : null),
  });
  const { destination } = await fast(sessions.runSession(input, { request: "Artiste 1" }));
  assert.equal(destination.playlistId, "p1");
  assert.equal((await states.loadState(input)).playlistId, "p1");
});

test("écoutes d'Aurral en panne : une demande marche, une surprise sans autre historique non", async (t) => {
  const { input, fast } = await fakeWorld(t, {
    answer: (route) => (route === "GET /play-events" ? json({}, 500) : null),
  });
  assert.ok(await fast(sessions.runSession(input, { request: "Artiste 1" })));
  await assert.rejects(fast(sessions.runSession(input, {})), /500 on \/play-events/);
});

test("lignes vides ou réponse sans liste : pas d'erreur JavaScript", async (t) => {
  const { fast } = await fakeWorld(t);
  const deezer = (body) => createDeezer({ fetchImpl: /** @type {any} */ (async () => json(body)) });
  assert.equal((await fast(deezer({ data: [null, ARTISTS[0]] }).artist("Artiste 1")))?.id, 1);
  assert.deepEqual(await fast(deezer({}).related(1)), []);
});

test("bouton Test : un service muet ne le retient pas", async (t) => {
  const { fast } = await fakeWorld(t);
  const usual = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, options) =>
    String(input).includes("listenbrainz") ? new Promise(() => {}) : usual(input, options),
  );
  t.mock.method(AbortSignal, "timeout", () => new AbortController().signal);
  ARTISTS.push({ id: 41, name: "Daft Punk", nb_fan: 50_000 });
  t.after(() => ARTISTS.pop());
  const late = new Promise((resolve) => setTimeout(() => resolve({ message: "plus de 30 s" }), 30_000));
  const { message } = await fast(Promise.race([plugin.test(), late]));
  assert.match(message, /ListenBrainz: slow right now/);
});

test("Next block sur un lecteur lent : chaque titre traversé est excusé", async (t) => {
  let last = 0;
  const { input, fast } = await fakeWorld(t, {
    answer: async (route) => {
      if (route === "GET /player/state") return json({ state: { track: { artist: "A0", title: "T0" } } });
      if (route !== "POST /player/commands") return null;
      last = Date.now();
      await new Promise((resolve) => setTimeout(resolve, 4000));
      return json({});
    },
  });
  const block = (n) => ({
    seed: null,
    title: `Bloc ${n}`,
    detail: "",
    tracks: Array.from({ length: 5 }, (_, i) => ({ artist: `A${n * 5 + i}`, title: `T${n * 5 + i}` })),
  });
  await states.updateState(input, (state) => {
    state.session = { at: 1, request: "", blocks: [block(0), block(1)] };
  });
  await fast(plugin.actions.next(input));
  const { jumpAt } = await listening.loadListening(input);
  assert.ok(jumpAt !== null && last - jumpAt < 4000, String(last - Number(jumpAt)));
});

test("un fichier Spotify abîmé ou ajouté par macOS n'empêche pas de lire les autres", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "dj-"));
  t.after(() => rm(folder, { recursive: true }));
  const row = { ts: "2026-01-01T00:00:00Z", ms_played: 200_000 };
  const good = { ...row, master_metadata_album_artist_name: "A", master_metadata_track_name: "T" };
  const write = (name, text) => writeFile(path.join(folder, name), text);
  await write("Streaming_History_Audio_1.json", JSON.stringify([null, good]));
  await write("Streaming_History_Audio_2.json", '[{"ts":');
  await write("Streaming_History_Audio_3.json", "{}");
  await write("._Streaming_History_Audio_1.json", "Mac OS X");
  const { plays, unread } = await tastes.loadSpotify(folder);
  assert.equal(plays.length, 1);
  assert.equal(unread, 2);
  assert.equal((await tastes.spotifyFiles(folder)).length, 3);
});

test("cache : les réponses les plus récentes, dans la limite de taille", () => {
  const now = Date.now();
  const cache = Object.fromEntries(
    [3, 1, 2].map((age) => [`k${age}`, { at: now - age * 1000, value: "x".repeat(100) }]),
  );
  assert.deepEqual(Object.keys(sessions.freshest(cache, 14, 300)), ["k1", "k2"]);
  assert.deepEqual(Object.keys(sessions.freshest({ old: { at: 0, value: "x" } }, 14)), []);
});

test("goûts : les écritures d'un même nom restent réunies", () => {
  const at = Date.now();
  const plays = [
    ["Beyoncé", "Halo"],
    ["BEYONCE", "Halo (Remastered)"],
    ["Beyoncé", "Halo"],
  ].map(([artist, title]) => ({ artist, title, at, ms: 200_000 }));
  const { artists, songs } = tastes.buildTaste({ plays });
  assert.deepEqual([...artists.keys()], ["beyonce"]);
  assert.equal(songs.get("beyonce|halo").full, 3);
});

for (const [what, playlist, deleted] of /** @type {[string, any, boolean][]} */ ([
  ["intacte", { name: "DJ" }, true],
  ["renommée", { name: "Road trip" }, false],
  ["partagée", { name: "DJ", memberUserIds: [2] }, false],
]))
  test(`ancienne playlist ${what} : ${deleted ? "supprimée" : "gardée"}`, async (t) => {
    const { input, sent } = await fakeWorld(t, {
      answer: (route) =>
        route === "GET /playlists/status" ? json({ staticPlaylists: [{ id: "p1", ...playlist }] }) : null,
    });
    await aurral.deletePlaylist(input, "p1");
    assert.equal(sent.includes("DELETE /playlists/static-playlists/p1"), deleted);
  });

test("un titre en boucle, puis « suivant » : écouté, pas passé", () => {
  const heard = listening.emptyListening();
  const keys = new Set(["a|un", "b|deux"]);
  const event = (artist, title) => ({
    status: "playing",
    position: 0,
    duration: 200,
    track: { artist, title, durationMs: 200_000 },
  });
  listening.applyEvent(heard, event("A", "Un"), { keys, now: 1000 });
  listening.applyEvent(heard, event("A", "Un"), { keys, now: 201_000 });
  listening.applyEvent(heard, event("B", "Deux"), { keys, now: 206_000 });
  assert.deepEqual(
    heard.plays.map(({ r }) => r),
    ["full"],
  );
  assert.deepEqual(heard.skips, {});
});

test("dossier Spotify : majuscules acceptées, jamais celui de tout le monde", async (t) => {
  const dataFolder = await mkdtemp(path.join(tmpdir(), "dj-"));
  t.after(() => rm(dataFolder, { recursive: true }));
  await mkdir(path.join(dataFolder, "spotify", "Alice"), { recursive: true });
  const folder = (username) => sessions.spotifyFolder(/** @type {any} */ ({ dataFolder, user: { username } }));
  assert.equal(await folder("alice"), path.join(dataFolder, "spotify", "Alice"));
  assert.equal(await folder("bob"), path.join(dataFolder, "spotify", "bob"));
  for (const name of [".", "", "..", "a/b", "a\\b"]) assert.equal(await folder(name), null, name);
});

test("YouTube figure dans la liste des accès", async () => {
  const { default: manifest } = await import("../../manifest.json", { with: { type: "json" } });
  assert.ok(manifest.uses.some((line) => line.includes("YouTube")));
  assert.ok(manifest.uses.length <= 10);
});

test("seuls les vieux fichiers temporaires sont effacés", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "dj-"));
  t.after(() => rm(folder, { recursive: true }));
  const names = ["deezer-cache.json.12.abc.tmp", "deezer-cache.json.13.abc.tmp", "deezer-cache.json"];
  for (const name of names) await writeFile(path.join(folder, name), "{}");
  await utimes(path.join(folder, names[0]), 1, 1);
  await utimes(path.join(folder, names[2]), 1, 1);
  await states.sweep(folder);
  assert.deepEqual((await readdir(folder)).sort(), [names[2], names[1]]);
});

test("un nom d'artiste interminable ne casse pas la page", async (t) => {
  const { input } = await fakeWorld(t);
  await states.updateState(input, (state) => {
    const title = `Your ${"x".repeat(250)} streak`;
    state.session = { at: 1, request: "", blocks: [{ seed: null, title, detail: "d", tracks: [] }] };
  });
  const page = await plugin.page(/** @type {any} */ ({ ...input, page: "home" }));
  const titles = page?.sections.find(({ id }) => id === "session").items.map(({ title }) => title.length);
  assert.deepEqual(titles, [200]);
});

test("un nouvel auditeur a une session dès ses premières écoutes", async (t) => {
  const { fast } = await fakeWorld(t);
  const deezer = createDeezer({ fetchImpl: /** @type {any} */ (async (url) => json(deezerAnswer(new URL(url)))) });
  const taste = tastes.buildTaste({
    plays: [{ artist: "Artiste 1", title: "Titre 1 1", at: Date.now(), ms: 200_000 }],
  });
  const blocks = await fast(sessions.buildSession({ deezer, taste }));
  assert.equal(blocks.length, 5);
  assert.ok(blocks.some((block) => block.seed?.name === "Artiste 1"));
});

test("« en lecture » resté d'avant un redémarrage : deux vérifications à la fois quand même", async (t) => {
  let running = 0;
  let most = 0;
  const { input, fast } = await fakeWorld(t, {
    answer: async (route) => {
      if (route !== "GET /previews") return null;
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      running -= 1;
      return new Response(null, { status: 204 });
    },
  });
  await listening.markJump(input);
  await states.update(states.userFile(input, "listening.json"), {}, (saved) => ({ ...saved, status: "playing" }));
  await fast(sessions.runSession(input, { request: "Artiste 1" }));
  assert.equal(most, 2);
});

test("« emo » est un genre, pas l'artiste du même nom", async (t) => {
  const { input, fast } = await fakeWorld(t);
  ARTISTS.push({ id: 41, name: "emo", nb_fan: 60_000 });
  t.after(() => ARTISTS.pop());
  await fast(sessions.runSession(input, { request: "emo" }));
  assert.match((await states.loadState(input)).session?.blocks[0].title ?? "", /^Emo, part/);
});

test("découverte : un favori écrit en japonais dans l'historique n'en est pas une", async (t) => {
  const day = 86_400_000;
  const known = { id: 40, name: "Artiste 40", nb_fan: 50_000 };
  const { input, fast } = await fakeWorld(t, {
    // Deezer romanise : ヨルシカ est la fiche « Artiste 40 »
    deezer: (url) =>
      url.pathname === "/search/artist" && url.searchParams.get("q") === "ヨルシカ"
        ? { data: [known] }
        : url.pathname === "/search" && /Artiste 40/.test(url.searchParams.get("q") ?? "")
          ? { data: [songOf(known, 3)] }
          : null,
    answer: (route) =>
      route === "GET /play-events"
        ? json({
            events: [
              { id: "dj", artist: "Artiste 40", title: "Titre 40 3", playedAt: clock - 8 * day + 1000 },
              ...Array.from({ length: 30 }, (_, i) => ({
                id: i,
                artist: i < 5 ? "ヨルシカ" : `Artiste ${1 + (i % 9)}`,
                title: i < 5 ? "Titre 40 3" : `Titre ${1 + (i % 9)} 1`,
                playedAt: clock - (20 + i) * day,
              })),
            ],
          })
        : null,
  });
  await sessions.saveServed(input, [songKey("Artiste 40", "Titre 40 3")], clock - 8 * day);
  await fast(sessions.runSession(input, {}));
  const { session } = await states.loadState(input);
  assert.ok(session?.blocks.length);
  assert.ok(session.blocks.every(({ kind }) => kind !== "again"));
});

/** Quelques artistes écoutés, assez en 2015 pour une session de cette année-là. */
const plays2015 = (route) =>
  route === "GET /play-events"
    ? json({
        events: Array.from({ length: 360 }, (_, i) => ({
          id: i,
          artist: `Artiste ${1 + (i % 12)}`,
          title: `Titre ${1 + (i % 12)} ${i % 10}`,
          playedAt: Date.UTC(2015, 5, 1) + i * 3_600_000,
        })),
      })
    : null;

test("Change direction après « Never this artist » : la session ne repart pas de lui", async (t) => {
  const { input, fast } = await fakeWorld(t, { answer: plays2015 });
  const never = { ...input, payload: { name: "Artiste 1" } };
  await fast(sessions.runSession(input, { request: "Artiste 1" }));
  await plugin.actions.never(never);
  await fast(sessions.changeDirection(input, "calmer"));
  const { session } = await states.loadState(input);
  assert.equal(session?.from?.request, "");
  assert.equal(session?.from?.mood, -1);
  assert.ok(session?.blocks.every(({ tracks }) => tracks.every(({ artist }) => artist !== "Artiste 1")));
});

test("Change direction sur une session de la 0.6 : une année reste une année, un artiste reste le bon", async (t) => {
  const { input, fast } = await fakeWorld(t, { answer: plays2015 });
  const older = (options) => async () => {
    await fast(sessions.runSession(input, options));
    await states.updateState(input, (state) => {
      delete state.session?.from;
    });
    await fast(sessions.changeDirection(input, "livelier"));
    return (await states.loadState(input)).session;
  };
  const year = await older({ year: 2015 })();
  assert.equal(year?.request, "2015, livelier");
  assert.ok(year?.blocks.every(({ kind }) => kind === "year"));
  const artist = await older({ request: "Artiste 1", seedId: { id: 1, name: "Artiste 1" } })();
  assert.deepEqual(artist?.from?.seedId, { id: 1, name: "Artiste 1" });
});

test("Calmer sans ReccoBeats : la session se fait, et le message dit qu'elle n'est peut-être pas plus calme", async (t) => {
  const { input, fast } = await fakeWorld(t);
  const { message } = await fast(sessions.runSession(input, { request: "Artiste 1" }));
  assert.doesNotMatch(message, /calm/);
  const calmer = await fast(sessions.changeDirection(input, "calmer"));
  assert.match(calmer.message, /Press play\. DJ couldn't tell calm songs from lively ones/);
});

test("Past sessions : un titre de section ne dépasse jamais les 120 caractères d'Aurral", async (t) => {
  const { input } = await fakeWorld(t);
  await states.updateState(input, (state) => {
    state.session = { at: 1, request: `${"x".repeat(110)}, calmer, more familiar`, blocks: [] };
  });
  const page = await plugin.page({ ...input, page: "history" });
  assert.equal(page?.sections[0].title.length, 120);
});

test("served-before.json abîmé : les titres proposés sont quand même notés", async (t) => {
  const { input } = await fakeWorld(t);
  await states.update(states.userFile(input, "served-before.json"), {}, () => ({ "a|b": 5, "c|d": null }));
  await sessions.saveServed(input, ["a|b"], 1000);
  await sessions.saveServed(input, ["a|b"], 2000);
  assert.deepEqual(await states.readObject(states.userFile(input, "served.json"), {}), { "a|b": 2000 });
  assert.deepEqual(await states.readObject(states.userFile(input, "served-before.json"), {}), { "a|b": [1000] });
});
