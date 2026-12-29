import assert from "node:assert/strict";
import { test } from "node:test";
import { aboutArtist, createDeezer, eligibleLists, gainOf, themeLists, yearOf } from "../../lib/deezer.js";

const list = (id, options = {}) => ({ id, nb_tracks: 50, user: { id }, ...options });
/** Une playlist : nombre de titres par artiste. */
const tracks = (counts) =>
  Object.entries(counts).flatMap(([id, count]) => Array.from({ length: count }, () => ({ artistId: Number(id) })));

test("playlists : 15 à 300 titres, une par compte, 20 au plus", () => {
  const found = [
    list(1, { nb_tracks: 14 }),
    list(2, { nb_tracks: 301 }),
    list(3, { nb_tracks: 15 }),
    list(4, { nb_tracks: 300 }),
    list(5, { user: { id: 3 } }),
  ];
  assert.deepEqual(
    eligibleLists(found).map(({ id }) => id),
    [3, 4],
  );
  assert.equal(eligibleLists(Array.from({ length: 30 }, (_, i) => list(i))).length, 20);
});

test("playlist gardée : l'artiste y est, sans la remplir", () => {
  const others = { 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 };
  assert.equal(aboutArtist(tracks({ 1: 1, ...others }), 1), true);
  assert.equal(aboutArtist(tracks(others), 1), false, "artiste absent");
  const played = [...tracks(others), { artistId: 9, title: "Symphony No. 5 : Mahler: Symphony No. 5 - IV" }];
  assert.equal(aboutArtist(played, 1, "Gustav Mahler"), true, "joué par un orchestre");
  assert.equal(aboutArtist(tracks({ 1: 10, ...others }), 1), true, "la moitié");
  assert.equal(aboutArtist(tracks({ 1: 11, ...others }), 1), false, "plus de la moitié");
});

test("playlist gardée : 6 artistes au moins, aucun autre au-dessus de 34 %", () => {
  assert.equal(aboutArtist(tracks({ 1: 2, 2: 2, 3: 2, 4: 2, 5: 2 }), 1), false);
  assert.equal(aboutArtist(tracks({ 1: 10, 2: 34, 3: 14, 4: 14, 5: 14, 6: 14 }), 1), true);
  assert.equal(aboutArtist(tracks({ 1: 9, 2: 35, 3: 14, 4: 14, 5: 14, 6: 14 }), 1), false);
});

test("année et énergie : la plus ancienne date, rien d'absurde", () => {
  assert.equal(yearOf({ release_date: "2023-09-29", isrc: "USMC17647230" }), 1976);
  assert.equal(yearOf({ release_date: "1973-01-01", isrc: "USAT20614606" }), 1973);
  assert.equal(yearOf({ release_date: "2024-01-01", isrc: "" }), 2024);
  assert.equal(yearOf({ release_date: "", isrc: "USMC12747230" }), 2027);
  assert.equal(yearOf({ release_date: "0000-00-00", isrc: undefined }), null);
  assert.equal(gainOf({ gain: -9.5 }), -9.5);
  for (const gain of [0, -3.9, undefined, null]) assert.equal(gainOf({ gain }), null);
});

/** Un Deezer inventé : `routes` donne la réponse de chaque chemin. */
function fakeDeezer(routes, options = {}) {
  /** @type {string[]} */
  const calls = [];
  const fetchImpl = /** @type {any} */ (
    async (url) => {
      calls.push(url.pathname);
      const body = routes[url.pathname];
      return new Response(JSON.stringify(body ?? { error: { message: "absent" } }));
    }
  );
  return { calls, deezer: createDeezer({ fetchImpl, ...options }) };
}
const track = (id, artist, title, duration = 200) => ({
  id,
  title,
  duration,
  rank: 1,
  artist: { id: artist, name: `A${artist}` },
});

test("lists : titres comptés une fois par playlist, sans versions live, puis mis en cache", async () => {
  const content = [
    track(1, 1, "Peg"),
    track(2, 2, "Commun"),
    track(3, 2, "Commun"),
    track(4, 3, "Seul (Live)"),
    track(5, 4, "D"),
    track(6, 5, "E"),
    track(7, 6, "F"),
    track(8, 7, "G"),
  ];
  const { deezer, calls } = fakeDeezer({
    "/search/playlist": { data: [list(10), list(11), list(12)] },
    "/playlist/10/tracks": { data: content },
    "/playlist/11/tracks": { data: content.slice(0, 7) },
    "/playlist/12/tracks": { data: content.slice(1) },
  });
  const found = await deezer.lists({ id: 1, name: "A1" });
  assert.equal(found.lists, 2);
  assert.equal(found.songs.find((song) => song.title === "Commun").n, 2);
  assert.equal(found.songs.find((song) => song.title === "G").n, 1);
  assert.equal(
    found.songs.some((song) => song.title.includes("Live")),
    false,
  );
  assert.equal(found.artists[3], 2);
  const before = calls.length;
  assert.deepEqual(await deezer.lists({ id: 1, name: "A1" }), found);
  assert.equal(calls.length, before);
});

test("aucune playlist : liste vide, jamais retenue", async () => {
  const cache = {};
  const { deezer } = fakeDeezer({ "/search/playlist": { data: [] } }, { cache });
  assert.deepEqual(await deezer.lists({ id: 1, name: "A1" }), { lists: 0, songs: [], artists: {} });
  assert.deepEqual(cache, {});
});

test("titres d'un artiste : filtrés à la lecture, 90 s s'il en a peu", async () => {
  const data = [track(1, 1, "Un"), track(2, 1, "Court", 100), track(3, 1, "Deux (Live)"), track(4, 1, "Noël blanc")];
  const { deezer } = fakeDeezer({ "/artist/1/top": { data } });
  assert.deepEqual(
    (await deezer.top(1)).map((song) => song.title),
    ["Un", "Court"],
  );
  assert.equal(deezer.cache["songs:1"].value.length, 4);
});

test("lists : lit les 10 playlists suivantes tant que moins de 8 parlent de l'artiste", async () => {
  // 20 playlists ; les 10 premières ne contiennent l'artiste que `about` fois
  const reads = async (about) => {
    const read = [];
    const fetchImpl = /** @type {any} */ (
      async (url) => {
        const { pathname } = new URL(url);
        if (pathname === "/search/playlist")
          return new Response(
            JSON.stringify({ data: Array.from({ length: 20 }, (_, i) => ({ id: i, nb_tracks: 50, user: { id: i } })) }),
          );
        const id = Number(pathname.split("/")[2]);
        read.push(id);
        const first = id < about ? 1 : 50;
        const data = Array.from({ length: 12 }, (_, i) => {
          const artist = i ? i + 1 : first;
          return { id: id * 100 + i, title: `T${id}.${i}`, duration: 200, artist: { id: artist, name: `A${artist}` } };
        });
        return new Response(JSON.stringify({ data }));
      }
    );
    await createDeezer({ fetchImpl }).lists({ id: 1, name: "A1" });
    return read.length;
  };
  assert.equal(await reads(5), 20);
  assert.equal(await reads(8), 10);
});

test("demande libre : les playlists des rédacteurs d'abord, sans Noël ni autre genre", () => {
  const list = (id, title, name, size = 50) => ({ id, title, nb_tracks: size, user: { id: name, name } });
  const editor = "Rod - Deezer Country Editor";
  const found = [
    list(1, "Country", "a"),
    list(2, "country", "a"),
    list(3, "Country", "b", 3),
    list(4, "New Country", editor),
    list(5, "Country Christmas", editor),
    list(6, "Country Essentials", editor),
    list(7, "Irish Folk", editor),
  ];
  const { lists, chosen } = themeLists(found, "country");
  assert.deepEqual([lists.map((item) => item.id), chosen], [[6, 4, 1], 2]);
  assert.ok(themeLists(found, "country christmas").lists.some((item) => item.id === 5));
  const count = (title, text) => themeLists([list(8, title, editor)], text).chosen;
  assert.equal(count("Trip-Hop Essentials", "trip hop"), 1);
  assert.equal(count("Top K-Pop", "kpop"), 1);
  assert.equal(count("Dubstep Essentials", "dub"), 0);
});

test("un artiste que Deezer écrit autrement est trouvé", async () => {
  const names = ["KoЯn", "Black Eyed Peas", "Kesha", "Belle and Sebastian", "The Chicks", "System of a Down"];
  const data = names.map((name, id) => ({ id: id + 1, name, nb_fan: 50_000 }));
  const { deezer } = fakeDeezer({ "/search/artist": { data } });
  const asked = ["Korn", "The Black Eyed Peas", "Ke$ha", "Belle & Sebastian", "Dixie Chicks"];
  for (const [index, name] of asked.entries()) assert.equal((await deezer.artist(name))?.id, index + 1, name);
  assert.equal(await deezer.artist("Down"), null);
});

test("un compositeur que la recherche de Deezer ne donne pas est trouvé par sa fiche", async () => {
  const card = (id, name) => ({ id, name, nb_fan: 9000 });
  const { deezer } = fakeDeezer({
    "/artist/309998": card(309998, "Pyotr Ilyich Tchaikovsky"),
    "/artist/5866": card(5866, "Johann Pachelbel"),
    "/search/artist": { data: [card(1, "Tchaikovsky Trio"), card(2, "Pachelbel Orchestra")] },
  });
  for (const name of ["Tchaikovsky", "Pyotr Ilyich Tchaikovsky", "Tchaïkovski", "Piotr Ilitch Tchaïkovski"])
    assert.equal((await deezer.artist(name))?.id, 309998, name);
  assert.equal((await deezer.artist("Pachelbel"))?.sure, true);
  assert.equal(await deezer.artist("Tchaikovsky Quartet"), null);
});

test("ballades : les titres que 2 inconnus rangent dans une playlist de ballades", async () => {
  const row = (artist, title) => ({ id: 1, title, duration: 200, artist: { id: 1, name: artist } });
  const lists = (...items) => ({ data: items.map((item) => ({ nb_tracks: 50, ...item })) });
  const routes = {
    "/search/playlist": lists(
      { id: 1, title: "Rock Ballads", user: { id: 1 } },
      { id: 2, title: "Power ballads 80s", user: { id: 2 } },
      { id: 3, title: "Rock", user: { id: 3 } },
    ),
    "/playlist/1/tracks": { data: [row("Soundgarden", "Black Hole Sun"), row("Queen", "We Will Rock You")] },
    "/playlist/2/tracks": { data: [row("Soundgarden", "Black Hole Sun (Remastered)")] },
    "/playlist/3/tracks": { data: [row("Queen", "We Will Rock You")] },
  };
  const cache = {};
  const { calls, deezer } = fakeDeezer(routes, { cache });
  const song = { artist: "Soundgarden", title: "Black Hole Sun" };
  assert.equal(deezer.balladLists(song), 0);
  assert.equal(calls.length, 0, "jamais attendu pendant une session");
  await deezer.ballads();
  assert.equal(deezer.balladLists(song), 2);
  assert.equal(deezer.balladLists({ artist: "Queen", title: "We Will Rock You" }), 0);
  assert.ok(!calls.includes("/playlist/3/tracks"));
  // Un cache abîmé ne casse rien
  cache.ballads.value = "?";
  assert.equal(deezer.balladLists(song), 0);
});
