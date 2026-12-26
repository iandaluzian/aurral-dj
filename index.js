// DJ pour Aurral : construit une session en blocs de 5 titres qui vont ensemble.
// Un bloc = un thème, un titre d'ancrage connu, puis surtout des découvertes.
// La session devient une playlist créée SANS téléchargement : Aurral lit les titres
// absents de la bibliothèque en aperçu (selon ses réglages).

import { askPreview } from "./lib/aurral.js";
import { DIAGNOSIS_SONGS, MEASURED_MINIMUM, MISFIT_REASONS, MISFITS_KEPT } from "./lib/config.js";
import { createDeezer } from "./lib/deezer.js";
import { createListenBrainz } from "./lib/listenbrainz.js";
import { fullRate, loadListening, recordPlayback, saveCheck } from "./lib/listening.js";
import { diagnose } from "./lib/playability.js";
import { nextBlock } from "./lib/player.js";
import { createReccoBeats } from "./lib/reccobeats.js";
import { runSession, spotifyFolder } from "./lib/session.js";
import { loadState, updateState } from "./lib/state.js";
import { spotifyFiles } from "./lib/taste.js";
import { norm } from "./lib/text.js";

export { createDeezer } from "./lib/deezer.js";
export { createListenBrainz } from "./lib/listenbrainz.js";
export { createReccoBeats } from "./lib/reccobeats.js";
export { buildBlock, buildSession } from "./lib/session.js";
export { buildTaste, readSpotifyRows } from "./lib/taste.js";
export { norm } from "./lib/text.js";

// ---------- Textes ----------

const day = (at) => new Date(at).toISOString().slice(0, 10);
const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;

function rateText(listening) {
  const { songs, full, blocked } = fullRate(listening);
  if (!listening.status)
    return {
      title: "Not measured",
      detail: "DJ counts full songs and short clips while a session plays in Aurral's own player.",
    };
  if (songs < MEASURED_MINIMUM)
    return { title: "Not enough songs yet", detail: `${songs} of ${MEASURED_MINIMUM} counted.` };
  return {
    title: `Last ${songs} songs`,
    detail: `${full} played in full, ${songs - full} as short clips${blocked ? `, ${blocked} of them in long runs, when YouTube was probably refusing everything` : ""}.`,
  };
}

// Pourquoi la dernière session n'a pas pu vérifier ses titres
const PREVIEWS_TEXT = {
  blocked:
    "YouTube is refusing your server's searches or not answering them, so songs you don't own may play as short clips. If it lasts, check the server's network.",
  paused: "YouTube is probably limiting your server. Try again in 15 minutes.",
  off: "Songs you don't own play as short clips. Check Settings > Downloads > yt-dlp in Aurral.",
};

// Moins de 300 caractères, à recopier tel quel
export function checkText(result) {
  return [
    `${result.songs} songs: ${result.full} full, ${result.none} no match, ${result.slow} slow`,
    `(${result.slowThenFull} full on the second try), ${result.refused} refused, ${result.notReached} not reached.`,
    result.unknown ? `${result.unknown} other answers.` : "",
    result.medianMs === null ? "" : `Median ${seconds(result.medianMs)}.`,
    result.fastestNoMatchMs === null ? "" : `Fastest no match ${Math.round(result.fastestNoMatchMs)} ms.`,
    result.slowestRefusalMs === null
      ? "No refusals."
      : `Refused at once after ${result.refusedAfter} lookups (${Math.round(result.slowestRefusalMs)} ms): ${
          result.slow
            ? "stalled searches filled Aurral's 2 places, or it paused YouTube"
            : "Aurral paused YouTube, or yt-dlp is off"
        }.`,
  ]
    .filter(Boolean)
    .join(" ");
}

function misfitText({ at, title, why, note, songs }, index) {
  const list = songs.map((song) => `${song.artist} - ${song.title}`).join("; ");
  return {
    id: `marked-${index}`,
    label: `${day(at)}, ${MISFIT_REASONS[why] ?? "No reason given"}`,
    value: `${title}. ${note ? `Note: ${note}. ` : ""}${list}`.slice(0, 500),
  };
}

// ---------- Contrôle des saisies ----------

function artistName(payload) {
  const name = String(payload?.name ?? "").trim();
  if (!name || name.length > 200) throw new Error("Unknown artist. Reload the page and try again.");
  return name;
}

export default {
  async test() {
    const deezer = createDeezer();
    const artist = await deezer.artist("Daft Punk");
    if (!artist) throw new Error(`Couldn't reach Deezer: ${deezer.failure() ?? "no result"}`);
    // Les deux autres ne sont qu'un bonus : absents, tout marche
    const similar = createListenBrainz();
    const sound = createReccoBeats();
    await Promise.all([
      similar.prepare([{ artist: "Daft Punk", title: "Get Lucky" }]),
      sound.prepare([{ isrc: "USSM19902991" }]),
    ]);
    const says = (name, ok) => `${name}: ${ok ? "connected" : "not reachable, DJ works without it"}.`;
    return {
      message: `Deezer: connected. ${says("ListenBrainz", similar.ok())} ${says("ReccoBeats", sound.ok())}`,
    };
  },

  async page(input) {
    if (input.page !== "home") return null;
    const state = await loadState(input);
    const listening = await loadListening(input);
    const active = listening.status === "playing" || listening.status === "paused";
    /** @type {any[]} */
    const sections = [
      ...(state.session && active && listening.shuffle
        ? [
            {
              type: "text",
              id: "shuffle",
              title: "Shuffle is on",
              body: "The blocks are mixed up. Press Next block, or turn shuffle off in the player.",
            },
          ]
        : []),
      {
        type: "form",
        id: "start",
        title: "New session",
        actionId: "start",
        submitLabel: "Start",
        fields: [
          {
            key: "request",
            label: "Artist, genre or mood",
            type: "text",
            placeholder: "Leave empty for a surprise",
            maxLength: 80,
          },
          {
            key: "discovery",
            label: "New music",
            type: "select",
            options: [
              { value: "familiar", label: "A little" },
              { value: "balanced", label: "About half" },
              { value: "adventurous", label: "Nearly all" },
            ],
          },
        ],
        values: { discovery: state.discovery },
      },
    ];
    if (state.session) {
      sections.push({
        type: "links",
        id: "session",
        title: "Current session",
        items: state.session.blocks.map((block, index) => ({
          id: `block-${index}`,
          title: block.title,
          detail: `${block.detail} ${block.tracks.map((song) => song.artist).join(", ")}`.slice(0, 300),
          destination: { type: "playlist", playlistId: state.playlistId },
          actions: [
            ...(block.seed
              ? [
                  { id: "more", label: "More like this", payload: { id: block.seed.id, name: block.seed.name } },
                  { id: "never", label: "Never this artist", payload: { name: block.seed.name } },
                ]
              : []),
            { id: "misfit", label: "Bad mix", payload: { at: state.session.at, block: index } },
          ],
        })),
      });
    }
    sections.push({
      type: "links",
      id: "playback",
      title: "Playback",
      items: [
        {
          id: "rate",
          ...rateText(listening),
          actions: [{ id: "check", label: "Check playback" }],
        },
        ...(state.session?.previews
          ? [{ id: "previews", title: "Full songs weren't available", detail: PREVIEWS_TEXT[state.session.previews] }]
          : []),
        ...(listening.check
          ? [{ id: "last-check", title: `Last check, ${day(listening.check.at)}`, detail: listening.check.text }]
          : []),
      ],
    });
    const files = (await spotifyFiles(spotifyFolder(input))).length;
    sections.push({
      type: "text",
      id: "taste",
      title: "Your Spotify history",
      body: files
        ? `${files} ${files === 1 ? "file" : "files"} found. DJ uses them with your plays in Aurral.`
        : `Not added, so DJ only knows your plays in Aurral. Put your Spotify files in /config/plugin-data/aurral-dj/spotify/${input.user.username} (see the README).`,
    });
    if (state.misfits?.length) {
      sections.push({
        type: "text",
        id: "marked",
        title: "Blocks you marked",
        detail: "Copy this list to send it to the plugin's maintainer.",
        items: state.misfits.slice(0, MISFITS_KEPT).map(misfitText),
      });
    }
    if (state.blocked.length) {
      sections.push({
        type: "links",
        id: "blocked",
        title: "Artists you turned off",
        items: state.blocked.slice(0, 50).map((item, index) => ({
          id: `blocked-${index}`,
          title: item.name,
          actions: [{ id: "allow", label: "Allow again", payload: { name: item.name } }],
        })),
      });
    }
    return {
      header: {
        title: "DJ",
        detail: "Short blocks of songs that fit together. Nothing is downloaded.",
        ...(state.session && { actions: [{ id: "next", label: "Next block" }] }),
        ...(state.playlistId && { destination: { type: "playlist", playlistId: state.playlistId } }),
      },
      sections,
    };
  },

  actions: {
    next: (input) => nextBlock(input),
    start: (input) =>
      runSession(input, {
        request: String(input.values?.request ?? "")
          .trim()
          .slice(0, 80),
        discovery: input.values?.discovery,
      }),
    more(input) {
      const name = artistName(input.payload);
      const id = Number(input.payload?.id);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error("Unknown artist. Reload the page and try again.");
      return runSession(input, { request: name, seedId: { id, name } });
    },
    async never(input) {
      const name = artistName(input.payload);
      await updateState(input, (state) => {
        if (!state.blocked.some((item) => norm(item.name) === norm(name))) state.blocked.unshift({ name });
      });
      return { message: `DJ won't play ${name} from the next session on.`, refresh: "page" };
    },
    async allow(input) {
      const name = artistName(input.payload);
      await updateState(input, (state) => {
        state.blocked = state.blocked.filter((item) => norm(item.name) !== norm(name));
      });
      return { message: `${name} can play again.`, refresh: "page" };
    },
    // Note un bloc raté : ses titres ne reviennent pas avant 60 jours
    async misfit(input) {
      const why = String(input.values?.why ?? "");
      const note = String(input.values?.note ?? "")
        .trim()
        .slice(0, 200);
      await updateState(input, (state) => {
        const block = state.session?.blocks[Number(input.payload?.block)];
        if (!block || state.session.at !== Number(input.payload?.at))
          throw new Error("That block is from an older session. Reload the page.");
        const mark = {
          at: Date.now(),
          title: block.title,
          why: Object.hasOwn(MISFIT_REASONS, why) ? why : null,
          note,
          songs: block.tracks.map(({ artist, title }) => ({ artist, title })),
        };
        state.misfits = [mark, ...(state.misfits ?? [])].slice(0, MISFITS_KEPT);
      });
      return { message: "Noted. These songs won't come back for 60 days.", refresh: "page" };
    },
    async check(input) {
      const songs = DIAGNOSIS_SONGS.map(([artist, title, album, length]) => ({
        artist,
        title,
        album,
        seconds: length,
      }));
      const text = checkText(await diagnose({ ask: (song) => askPreview(input, song), songs }));
      await saveCheck(input, { at: Date.now(), text });
      return { message: text, refresh: "page" };
    },
  },

  events: {
    "playback.changed": (input) => recordPlayback(input),
  },
};
