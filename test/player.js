// Vérifie avec le vrai lecteur d'Aurral, dans un navigateur, ce que disent les événements et ce
// que font les commandes. Usage : npm run player [-- <partie>]
// Chaque partie a son propre Aurral jetable. Celles qui construisent une session se suivent : ensemble,
// elles dépasseraient le quota de Deezer, qu'un vrai serveur ne partage pas. Les autres tournent en même temps.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import manifest from "../manifest.json" with { type: "json" };

const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
// Même règle que test/stub-preview.ts : ces titres-là n'ont pas de version entière
const isClip = (title) => [...title].reduce((sum, letter) => sum + letter.codePointAt(0), 0) % 5 === 0;
const ok = (label) => console.log("ok  ", label);

// ---------- Aurral et le navigateur ----------

// Extension témoin : note chaque événement reçu, sans rien interpréter
async function prepare(data) {
  const folder = `${data}/plugins/dj-probe`;
  await mkdir(folder, { recursive: true });
  await writeFile(
    `${folder}/manifest.json`,
    JSON.stringify({
      id: "dj-probe",
      name: "Probe",
      version: "1.0.0",
      api: 2,
      description: "Test",
      events: ["playback.changed"],
      uses: [],
    }),
  );
  await writeFile(
    `${folder}/index.js`,
    `import { appendFile, mkdir } from "node:fs/promises";
export default { events: { async "playback.changed"({ dataFolder, status, track, position, duration, isShuffleEnabled }) {
  await mkdir(dataFolder, { recursive: true });
  const line = { at: Date.now(), status, title: track?.title, expected: track?.durationMs / 1000, isPreview: track?.isPreview, position, duration, shuffle: isShuffleEnabled };
  await appendFile(dataFolder + "/events.jsonl", JSON.stringify(line) + "\\n");
} } };`,
  );
}

async function open(port, data) {
  const base = `http://127.0.0.1:${port}`;
  let token;
  async function call(method, route, body = undefined) {
    const response = await fetch(`${base}/api${route}`, {
      method,
      headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  }
  for (let i = 0; i < 120; i += 1) {
    if (await call("GET", "/health").catch(() => null)) break;
    await sleep(0.5);
  }
  const password = `Test-${crypto.randomUUID()}`;
  await call("POST", "/onboarding/complete", { authUser: "tester", authPassword: password });
  token = (await call("POST", "/auth/login", { username: "tester", password })).body.token;
  assert.equal((await call("PUT", "/plugins/dj-probe", { enabled: true })).status, 200);

  const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript((value) => localStorage.setItem("auth_token", value), token);
  let loaded = false;
  const player = {
    call,
    data,
    page,
    close: () => browser.close(),
    async command(type, extra = {}) {
      const { status, body } = await call("POST", "/player/commands", { command: { type, ...extra } });
      assert.equal(status, 200, `${type}: ${JSON.stringify(body)}`);
    },
    state: async () => (await call("GET", "/player/state")).body.state,
    // Attend que le lecteur soit sur ce titre, dans cet état
    plays: (title, seconds = 8) => player.reaches(title, "playing", seconds),
    async reaches(title, status, seconds = 8) {
      let last;
      for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(0.15)) {
        last = await player.state();
        if (last.track?.title === title && last.status === status) return last;
      }
      throw new Error(`« ${title} » (${status}) attendu, « ${last?.track?.title} » (${last?.status}) obtenu`);
    },
    events: async () =>
      (await readFile(`${data}/plugin-data/dj-probe/events.jsonl`, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
    async playlist(name, songs) {
      const tracks = songs.map((song) => ({
        artistName: song.artist.name,
        trackName: song.title,
        albumName: song.album.title,
        durationMs: song.duration * 1000,
      }));
      const { body } = await call("POST", "/playlists/static-playlists", { name, tracks, downloadMissing: false });
      for (let i = 0; i < 40; i += 1) {
        if ((await call("GET", `/playlists/jobs/${body.playlistId}?limit=1`)).status === 200) return body.playlistId;
        await sleep(0.25);
      }
      throw new Error("playlist absente");
    },
    // Navigue sans recharger, comme un clic : le lecteur garde ses réglages
    async playPlaylist(name, id) {
      const route = `/library/playlists/${id}`;
      if (loaded)
        await page.evaluate((url) => {
          history.pushState({}, "", url);
          dispatchEvent(new PopStateEvent("popstate"));
        }, route);
      else await page.goto(base + route);
      loaded = true;
      await page.getByRole("button", { name: `Preview ${name}`, exact: true }).click();
    },
  };
  return player;
}

async function deezerSongs() {
  const { data } = await (await fetch("https://api.deezer.com/artist/1156/top?limit=40")).json();
  const unique = [...new Map(data.map((song) => [song.title, song])).values()].filter((song) => song.duration > 100);
  return { clips: unique.filter((song) => isClip(song.title)), fulls: unique.filter((song) => !isClip(song.title)) };
}

const dataFile = (player, name) => `${player.data}/plugin-data/aurral-dj/${name}`;

// Lance une vraie session du plugin
async function buildSession(player) {
  assert.equal((await player.call("PUT", "/plugins/aurral-dj", { enabled: true })).status, 200);
  const values = { request: "Steely Dan", discovery: "balanced" };
  const { status, body } = await player.call("POST", "/plugins/aurral-dj/actions/start", { page: "home", values });
  assert.equal(status, 200, JSON.stringify(body));
  const [user] = await readdir(dataFile(player, "users"));
  const file = dataFile(player, `users/${user}/state.json`);
  const listening = async () => JSON.parse(await readFile(dataFile(player, `users/${user}/listening.json`), "utf8"));
  return { file, listening, state: JSON.parse(await readFile(file, "utf8")), playlistId: body.destination.playlistId };
}

async function startSession(player) {
  const { state, listening, playlistId } = await buildSession(player);
  const { session } = state;
  const titles = session.blocks.flatMap((block) => block.tracks.map((song) => song.title));
  await player.playPlaylist("DJ", playlistId);
  await player.plays(titles[0]);
  return { titles, session, listening };
}

// Traverse les titres en moins de 2 s chacun : rien ne doit être noté
async function goTo(player, titles, index) {
  for (let i = 0; i < index; i += 1) await player.command("next");
  await player.plays(titles[index]);
}

// ---------- Parties ----------

const parts = {
  // Section 13.1 de la spécification : durées fausses, extraits de 30 s
  async events(player) {
    const { clips, fulls } = await deezerSongs();
    const list = [clips[0], fulls[0], fulls[1], clips[1], fulls[2]];
    await player.playPlaylist("Proof", await player.playlist("Proof", list));
    await player.plays(list[0].title);
    await player.plays(list[1].title, 40);
    await sleep(1);
    const seen = await player.events();
    const clip = seen.filter((event) => event.title === list[0].title);
    const next = seen.find((event) => event.title === list[1].title);
    const heard = (next.at - clip[0].at) / 1000;
    assert.ok(heard > 28 && heard < 34, `extrait de ${heard} s`);
    assert.ok(clip.every((event) => event.duration !== 30));
    ok(`un extrait laisse la place au titre suivant après ${heard.toFixed(1)} s, sans jamais annoncer sa durée`);

    await player.command("next");
    await player.plays(list[2].title);
    await sleep(1);
    const [first] = (await player.events()).filter((event) => event.title === list[2].title);
    assert.notEqual(Math.round(first.duration), list[2].duration);
    assert.equal(Math.round(first.duration), list[1].duration);
    ok("le premier événement d'un titre porte la durée du titre précédent");

    await player.command("next");
    await player.plays(list[3].title);
    await sleep(3);
    await player.command("pause");
    await sleep(1);
    const paused = (await player.events()).at(-1);
    assert.equal(paused.status, "paused");
    assert.equal(paused.title, list[3].title);
    assert.ok(paused.duration <= 31 && paused.expected >= 45, JSON.stringify(paused));
    ok("une pause pendant un extrait annonce 30 s");
    await player.command("play");
    await player.command("next");
    await player.plays(list[4].title);
    await sleep(1);
    await player.command("pause");
    await sleep(1);
    assert.equal(Math.round((await player.events()).at(-1).duration), list[4].duration);
    ok("une pause pendant un titre entier annonce sa vraie durée");
    assert.ok((await player.events()).filter((event) => event.title).every((event) => event.isPreview === true));
    ok("isPreview est vrai pour les titres hors bibliothèque");
  },

  // Section 4.7 : « next » envoyé plusieurs fois, lecture aléatoire
  async commands(player) {
    const { fulls } = await deezerSongs();
    const list = fulls.slice(0, 10);
    const titles = list.map((song) => song.title);
    const id = await player.playlist("Proof", list);
    await player.playPlaylist("Proof", id);
    await player.plays(titles[0]);
    for (let i = 0; i < 3; i += 1) await player.command("next");
    await player.plays(titles[3]);
    ok("3 commandes next avancent d'exactement 3 titres");
    for (let i = 0; i < 6; i += 1) await player.command("next");
    await player.plays(titles[9]);
    await player.command("next");
    await player.reaches(titles[0], "paused");
    ok("next après le dernier titre revient au premier, en pause");

    await player.command("set_shuffle", { enabled: true });
    await sleep(0.5);
    assert.equal((await player.state()).isShuffleEnabled, true);
    await player.playPlaylist("Again", await player.playlist("Again", list));
    await sleep(2);
    const order = [(await player.state()).track.title];
    for (let i = 0; i < 6; i += 1) {
      await player.command("next");
      await sleep(0.4);
      order.push((await player.state()).track.title);
    }
    assert.notDeepEqual(order, titles.slice(0, 7), "ordre inchangé");
    ok("la lecture aléatoire laissée active mélange aussi la playlist suivante");

    await player.command("set_shuffle", { enabled: false });
    await sleep(0.5);
    const now = await player.state();
    assert.equal(now.isShuffleEnabled, false);
    const at = titles.indexOf(now.track.title);
    await player.command("next");
    // Du dernier titre, « next » revient au premier, en pause (vérifié plus haut)
    await player.reaches(titles[(at + 1) % titles.length], at === titles.length - 1 ? "paused" : "playing");
    ok("lecture aléatoire coupée : le titre suivant est celui de la playlist");
    assert.equal((await player.events()).at(-1).shuffle, false);
  },

  // Le plugin lui-même : un titre entier, puis un passage
  async full(player) {
    const { titles, listening } = await startSession(player);
    const first = titles.findIndex((title) => !isClip(title));
    await goTo(player, titles, first);
    await sleep(36.5);
    await player.command("next");
    await sleep(4);
    await player.command("next");
    await sleep(1.5);
    const { plays, skips } = await listening();
    assert.deepEqual(
      plays.map((play) => play.r),
      ["full", "skip"],
    );
    ok("un titre écouté 36 s est noté entier, le suivant passé après 4 s est noté passé");
    assert.equal(Object.keys(skips).length, 1);
    assert.equal(Object.keys(skips)[0], plays[1].k);
    assert.ok(plays.every((play) => play.v === manifest.version));
    ok("le passage et la version sont gardés");
  },

  // Cliquer un autre titre ne dit rien de celui qu'on quitte
  async click(player) {
    const { titles, listening } = await startSession(player);
    const click = async (title) => {
      await player.page
        .getByRole("button", { name: `Preview ${title}`, exact: true })
        .first()
        .click();
      await player.plays(title);
    };
    await sleep(5);
    await click(titles[3]);
    await sleep(5);
    await click(titles[1]);
    await sleep(1.5);
    assert.deepEqual((await listening()).plays, []);
    assert.deepEqual((await listening()).skips, {});
    ok("lancer un titre plus loin, puis un titre plus haut : rien n'est noté");
    await sleep(3);
    await player.command("next");
    await player.plays(titles[2]);
    await sleep(1.5);
    assert.deepEqual(
      (await listening()).plays.map((play) => play.r),
      ["skip"],
    );
    ok("passer au titre suivant compte encore comme un passage");
  },

  // Section 4.7 : « Next block », et la lecture aléatoire coupée par Start
  async next(player) {
    const act = (id) =>
      player.call("POST", `/plugins/aurral-dj/actions/${id}`, {
        page: "home",
        ...(id === "start" && { values: { request: "Steely Dan" } }),
      });
    const page = async () => (await player.call("GET", "/plugins/aurral-dj/page?key=home")).body;
    const { titles, session, listening } = await startSession(player);
    const starts = session.blocks.map((_, i) =>
      session.blocks.slice(0, i).reduce((sum, block) => sum + block.tracks.length, 0),
    );
    await goTo(player, titles, 1);
    await sleep(3);
    assert.ok((await page()).header.actions.some((action) => action.id === "next"));
    assert.equal((await act("next")).status, 200);
    await player.plays(titles[starts[1]]);
    ok(`du titre 2, Next block mène au titre ${starts[1] + 1}`);
    await sleep(1.5);
    assert.deepEqual((await listening()).plays, []);
    assert.deepEqual((await listening()).skips, {});
    ok("les titres traversés ne sont pas notés passés");

    await player.command("set_shuffle", { enabled: true });
    await sleep(1.5);
    assert.ok((await page()).sections.some((section) => section.id === "shuffle"));
    ok("la page signale la lecture aléatoire");
    assert.equal((await act("next")).status, 200);
    await player.plays(titles[starts[2]]);
    assert.equal((await player.state()).isShuffleEnabled, false);
    await sleep(1);
    assert.ok(!(await page()).sections.some((section) => section.id === "shuffle"));
    ok("Next block coupe la lecture aléatoire et mène au bon bloc");

    await act("next");
    await player.plays(titles[starts[3]]);
    await act("next");
    await player.plays(titles[starts[4]]);
    const { body } = await act("next");
    assert.match(body.message, /last block/);
    await sleep(1);
    assert.equal((await player.state()).track.title, titles[starts[4]]);
    ok("dans le dernier bloc, rien ne bouge");

    await player.command("set_shuffle", { enabled: true });
    await sleep(0.5);
    const again = await startSession(player);
    for (const title of again.titles.slice(1, 4)) {
      await player.command("next");
      await player.plays(title);
    }
    ok("lecture aléatoire laissée active, puis Start : les titres 1 à 4 se suivent");
  },

  // Le plugin lui-même : un extrait lu jusqu'au bout. Une session ne contient plus que des titres
  // vérifiés : on met donc dans la session un titre devenu introuvable depuis sa vérification.
  async clip(player) {
    const { file, state, listening } = await buildSession(player);
    const { clips, fulls } = await deezerSongs();
    const songs = [clips[0], fulls[0]];
    state.session.blocks[0].tracks = songs.map((song) => ({ artist: song.artist.name, title: song.title }));
    await writeFile(file, JSON.stringify(state));
    await player.playPlaylist("Clip", await player.playlist("Clip", songs));
    await player.plays(clips[0].title);
    await player.reaches(fulls[0].title, "playing", 40);
    await sleep(1.5);
    const { plays, current } = await listening();
    assert.deepEqual(
      plays.map((play) => play.r),
      ["clip"],
    );
    ok("un extrait lu jusqu'au bout est noté extrait");
    const memory = JSON.parse(await readFile(dataFile(player, "playable.json"), "utf8"));
    assert.equal(memory[plays[0].k].v, "none");
    ok("la prochaine session évitera ce titre");
    assert.ok(current, "titre suivant non suivi");
    const { body } = await player.call("GET", "/plugins/aurral-dj/page?key=home");
    const rate = body.sections.find((section) => section.id === "playback").items[0];
    assert.equal(rate.title, "Not enough songs yet");
    assert.match(rate.detail, /^1 of 20/);
    ok("la page affiche le nombre de titres mesurés");
  },
};

// ---------- Lancement ----------

function run(part, index) {
  return new Promise((resolve) => {
    let output = "";
    const child = spawn("test/aurral.sh", {
      env: {
        ...process.env,
        STUB_PREVIEWS: "1",
        BUILD_UI: "1",
        PORT: String(3060 + index),
        PREPARE: "node test/player.js --prepare",
        DRIVER: `node test/player.js --part ${part}`,
      },
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => {
        output += chunk;
      });
    child.on("close", (code) => {
      console.log(`\n## ${part}\n${output.trim()}`);
      resolve(code);
    });
  });
}

const [flag, ...rest] = process.argv.slice(2);
if (flag === "--prepare") await prepare(rest[0]);
else if (flag === "--part") {
  const [part, port, data] = rest;
  const player = await open(port, data);
  try {
    await parts[part](player);
  } catch (error) {
    // Les faits bruts, pour comprendre sans tout relancer
    for (const event of await player.events().catch(() => [])) console.log(JSON.stringify(event));
    throw error;
  } finally {
    await player.close();
  }
} else {
  const chosen = flag ? [flag] : Object.keys(parts);
  const codes = [];
  let line = Promise.resolve();
  await Promise.all(
    chosen.map((part, index) => {
      const work = async () => {
        codes[index] = await run(part, index);
      };
      if (part === "events" || part === "commands") return work();
      line = line.then(work);
      return line;
    }),
  );
  const failed = chosen.filter((_, index) => codes[index] !== 0);
  console.log(failed.length ? `\nFAIL ${failed.join(", ")}` : "\nOK");
  process.exitCode = failed.length ? 1 : 0;
}
