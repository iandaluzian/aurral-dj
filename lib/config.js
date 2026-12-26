// Toutes les constantes du plugin, sans aucune logique.
import manifest from "../manifest.json" with { type: "json" };

export const DAY = 86_400_000;
export const FULL_PLAY_MS = 90_000; // au-delà, le titre compte comme écouté
export const SKIP_MS = 30_000; // en dessous, il compte comme passé
export const BLOCK_SIZE = 5;
export const LIBRARY_ARTISTS = 10; // artistes de la bibliothèque dont on lit les titres, par session
export const LIBRARY_PER_BLOCK = 2;
export const LIBRARY_BONUS_OFF = 1; // quand les titres entiers ne sont pas disponibles
export const LIBRARY_BONUS = 0.3; // un titre de la bibliothèque se lit toujours en entier
export const SESSION_BLOCKS = 5; // assez court pour vérifier chaque titre
export const CACHE_DAYS = 14;
// Deezer accepte 50 appels par 5 s : une marge pour Aurral, qui l'interroge aussi
export const DEEZER_CALLS = 42;
export const DEEZER_WINDOW_MS = 5000;
export const NEXT_HOURS = 24; // les artistes préparés pour la prochaine session ne servent plus après
export const BUILD_BUDGET_MS = 75_000; // ensuite, 15 s pour créer la playlist : 90 s en tout
export const PLAYLIST_WAIT_MS = 10_000;
// Part de nouveautés selon le réglage « New music »
export const SHARE = { familiar: 0.25, balanced: 0.6, adventurous: 0.9 };

// Version installée : sépare les mesures d'une version à l'autre
export const VERSION = manifest.version;

// ---------- Aperçus entiers : une recherche YouTube par titre, faite par Aurral ----------

export const CHECK_MAX = 35; // recherches par session : 25 titres, et de quoi en remplacer 10
export const CHECK_PARALLEL = 2; // Aurral n'en accepte pas plus
export const CHECK_GAP_MS = 300; // entre deux départs, tant que YouTube répond bien
export const CHECK_CAREFUL_MS = 1500; // après un premier titre lent ou refusé, jusqu'à la fin de la session
export const CHECK_TIMEOUT_MS = 9000;
export const INSTANT_MS = 50; // un 404 plus rapide n'a rien cherché : coupé, en pause ou occupé
export const SLOW_MS = 5500; // au-delà, Aurral a renoncé avant la fin de la recherche
export const REFUSED_WAIT_MS = 2000;
export const REFUSED_STOP = 3; // refus de suite avant d'arrêter
export const SLOW_WAIT_MS = 3000; // après un titre lent
// Une recherche sans réponse garde 20 s une des deux places d'Aurral : à deux, tout le reste est refusé
export const STALL_STOP = 2;
export const NONE_STOP = 8; // « introuvable » de suite : YouTube refuse sans le dire
export const REPLACEMENTS = 3; // essais pour remplacer un titre introuvable
export const YOUTUBE_PAUSE_MS = 15 * 60_000; // pause d'Aurral quand YouTube limite le serveur
export const FULL_DAYS = 30; // un titre entier n'est pas recherché à nouveau
export const NONE_DAYS = [1, 3, 30]; // après 1, 2 puis 3 échecs : un blocage passager ne dure pas
export const PLAYABLE_KEPT = 5000;
export const DIAGNOSIS_BUDGET_MS = 90_000;

// ---------- Choix des titres ----------

export const LISTS_SEEN = 20; // playlists publiques acceptables par artiste de départ
export const LISTS_READ = 10; // lues d'abord ; les autres seulement si trop peu parlent de l'artiste
export const LISTS_WANTED = 3;
export const LIST_SONGS_KEPT = 200;
export const DETAILED = 14; // meilleurs candidats dont on lit la fiche (énergie, année)
export const SONGS_PER_ARTIST = 4; // titres comparés par artiste, avant d'en garder un
export const MINIMUM_FIT = 0.7;
export const GAIN_MALUS = 0.5; // le plus que peut coûter un écart de volume
export const MOOD_WEIGHT = 0.8; // un titre calme après un titre énergique perd jusqu'à 0,8 point environ
export const THEME_LISTS = 8; // playlists lues par demande libre : autant de rédacteurs de Deezer, autant d'inconnus
export const THEME_ARTISTS = 40; // artistes qu'il faut pour s'en tenir aux playlists les plus sûres
export const OTHER_SONGS = 0.2; // ce qui s'écoute avec un autre titre du même artiste ne dit presque rien de l'ancrage
export const SIMILAR_DAYS = 30;
export const SIMILAR_WAIT_MS = 5000; // ensuite la session avance, et les blocs suivants profitent de la réponse
export const SOUND_DAYS = 30; // tempo et tonalité gardés
export const SOUND_AHEAD = 60; // titres décrits d'avance par bloc
export const SOUND_WAIT_MS = 8000; // attente totale de ReccoBeats par session : au-delà, on continue sans
export const SOUND_BATCH = 30; // codes par appel à ReccoBeats
export const PLANNED_SEEDS = 5; // artistes préparés d'un coup ; un autre seulement si l'un d'eux échoue
export const ANCHORS = 3; // titres d'ancrage essayés par artiste
export const ANCHOR_LISTS = 2; // préférence pour un titre d'ancrage que des playlists mettent à côté d'autres artistes
export const REFERENCES = 8; // titres par artiste demandés à ListenBrainz
export const LOUDNESS_SHIFT = -2.3; // volume ReccoBeats → Deezer, mesuré sur 93 titres (corrélation 0,91)
export const FOUND_PER_BLOCK = 5; // titres de ListenBrainz cherchés sur Deezer, par bloc
export const SESSION_SEEDS = 8; // artistes de départ tirés pour obtenir 5 blocs

// ---------- Mesure de ce qui joue ----------

export const PLAYS_KEPT = 500;
export const SKIP_DAYS = 90;
export const AWAY_DAYS = 60; // un titre passé, ou d'un bloc raté, ne revient pas avant
export const TIRED_SKIPS = 3; // titres différents passés, sans aucune écoute entière : l'artiste revient moins
export const TIRED_MALUS = 0.5;
export const MEASURED_SONGS = 100;
export const MEASURED_MINIMUM = 20;
export const BLOCKED_RUN = 3; // extraits de suite : YouTube refuse tout
export const MISFITS_KEPT = 20;

export const MISFIT_REASONS = {
  mismatch: "Songs don't belong together",
  odd: "One song doesn't fit",
  unknown: "Too much I don't know",
  familiar: "Too familiar",
};

// Titres du diagnostic « Check playback » : artiste, titre, album et durée comme sur Deezer
/** @type {[string, string, string, number][]} */
export const DIAGNOSIS_SONGS = [
  ["Vulfpeck", "Dean Town", "The Beautiful Game", 213],
  ["Vulfpeck", "Back Pocket", "Thrill of the Arts", 181],
  ["Casiopea", "Time Limit", "CASIOPEA", 187],
  ["Casiopea", "Midnight Rendezvous", "CASIOPEA", 323],
  ["Steely Dan", "Peg", "Aja", 236],
  ["Steely Dan", "Do It Again", "Can't Buy A Thrill", 354],
  ["Extreme", "More Than Words", "Love Songs #1's", 333],
  ["Extreme", "Hole Hearted", "Extreme II: Pornograffitti (Deluxe)", 219],
  ["Steel Pulse", "Steppin' Out", "Earth Crisis", 245],
  ["Steel Pulse", "Roller Skates", "Earth Crisis", 299],
  ["King Tubby", "King Tubby Meets Rockers Uptown", "King Tubbys Meets Rockers Uptown", 152],
  ["King Tubby", "Dub Fever", "King", 205],
  ["MF DOOM", "Doomsday", "Best of Mf", 298],
  ["MF DOOM", "Rapp Snitch Knishes", "MM..FOOD", 173],
  ["IAM", "Petit frère", "L'école du micro d'argent", 285],
  ["IAM", "Demain, c'est loin", "L'école du micro d'argent", 540],
  ["Massive Attack", "Teardrop", "Mezzanine", 327],
  ["Massive Attack", "Angel", "Mezzanine", 378],
  ["Evan Call", "Zoltraak", "Frieren: Beyond Journey's End (Original Soundtrack)", 140],
  ["Evan Call", "Time Flows Ever Onward", "Frieren: Beyond Journey's End (Original Soundtrack)", 140],
  ["Borislav Slavov", "Down by the River", "Baldur's Gate 3 (Original Game Soundtrack)", 141],
  ["Borislav Slavov", "I Want to Live", "Baldur's Gate 3 (Original Game Soundtrack)", 233],
  ["Yorushika", "Ghost In A Flower", "Ghost In A Flower", 239],
  ["Yorushika", "Shura", "Shura", 236],
];
