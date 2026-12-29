// Types partagés, en JSDoc : rien à exécuter ici.

/**
 * @typedef {object} Song
 * @property {number} [id] Identifiant Deezer
 * @property {string} title
 * @property {string} artist
 * @property {number} [artistId]
 * @property {string} [album]
 * @property {number} [seconds]
 * @property {number} [rank] Popularité Deezer
 * @property {number} [n] Playlists publiques qui contiennent ce titre
 * @property {number | null} [gain] Volume moyen en dB, qui tient lieu d'énergie
 * @property {number | null} [year]
 * @property {"library" | "full" | "none" | "unknown"} [status] Se lit-il en entier ?
 */

/**
 * @typedef {object} Sound Ce que ReccoBeats dit d'un titre ; null : inconnu
 * @property {number} bpm
 * @property {number | null} key
 * @property {number | null} mode
 * @property {number | null} gain
 * @property {number | null} energy De 0 (calme) à 1
 * @property {number | null} acoustic De 0 à 1
 * @property {number | null} bright De 0 (sombre) à 1 (joyeux)
 * @property {number | null} dance De 0 à 1 (dansant)
 */

/**
 * @typedef {object} Block
 * @property {{ id: number, name: string } | null} seed
 * @property {string} [kind]
 * @property {string} title
 * @property {string} detail
 * @property {Song[]} tracks
 * @property {number} [fresh] Titres d'artistes nouveaux pour l'auditeur
 */

/**
 * @typedef {object} Session
 * @property {number} at
 * @property {number} [id]
 * @property {"blocked" | "paused" | "off" | null} [previews] Pourquoi les titres entiers n'étaient pas disponibles
 * @property {string} request Ce qui était demandé, à afficher
 * @property {{ request: string, seedId: { id: number, name: string } | null, year: number | null, fresh: boolean, mood: number, familiar: boolean }} [from] Pour la refaire dans une autre direction
 * @property {{ seed: { id: number, name: string } | null, kind?: string, title: string, detail: string, tracks: { artist: string, title: string, album?: string, ms?: number, status?: "library" | "full" | "unknown" }[], saved?: boolean }[]} blocks
 */

/**
 * @typedef {object} State
 * @property {{ name: string }[]} blocked
 * @property {string[]} recent Clés de titres déjà joués
 * @property {string | number | null} playlistId
 * @property {Session | null} session
 * @property {string} discovery
 * @property {{ artist: { id: number, name: string } | null, year: number | null, fresh: boolean }} [starts] Départs en un geste
 * @property {string[][]} [openers] Artistes qui ont ouvert un bloc, par session, la dernière d'abord
 * @property {number} [unread] Fichiers Spotify illisibles à la dernière session
 * @property {{ at: number, title: string, why: string | null, note: string, songs: { artist: string, title: string }[] }[]} [misfits]
 */

/**
 * @typedef {object} Taste
 * @property {Map<string, any>} artists
 * @property {Map<string, any>} songs
 * @property {Map<number, number>} years Année et nombre d'écoutes complètes
 * @property {Map<string, string>} aliases Autre écriture d'un nom d'artiste
 */

/**
 * @typedef {object} Listening
 * @property {number} v
 * @property {any} current Titre en cours, pas encore classé
 * @property {number | null} jumpAt Dernier « Next block »
 * @property {boolean} shuffle
 * @property {string | null} status Dernier état du lecteur
 * @property {{ k: string, at: number, r: "full" | "clip" | "skip", v: string, b?: string }[]} plays
 * @property {Record<string, number>} skips
 * @property {{ at: number, text: string }} [check] Dernier diagnostic
 */

/**
 * @typedef {object} Playable
 * @property {"full" | "none"} v
 * @property {number} at
 * @property {number} n Réponses identiques de suite
 */

export {};
