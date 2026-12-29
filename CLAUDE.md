# DJ pour Aurral

Plugin pour [Aurral](https://github.com/lklynet/aurral) inspiré du DJ de Spotify, sans la voix : des sessions en blocs de 5 titres qui vont ensemble, avec la raison de chaque choix. Il doit faire découvrir des titres hors de la bibliothèque, sans rien télécharger.

Le dépôt est **public** : aucune donnée personnelle, aucun export Spotify, aucun secret, ni dans les fichiers ni dans les messages de commit.

## Fichiers

- `index.js` : la page, les actions et l'événement du lecteur. Aucune logique de choix ici.
- `lib/session.js` : construit une session. `lib/blocks.js` : notes et ordre des titres. `lib/config.js` : tous les réglages.
- `lib/aurral.js` : seul fichier qui appelle Aurral. `lib/deezer.js`, `lib/listenbrainz.js`, `lib/reccobeats.js` : un fichier par service.
- `lib/playability.js` : un titre se lit-il en entier ? `lib/listening.js` : ce qui a été joué ou passé. `lib/player.js` : bloc suivant, lecture aléatoire.
- `lib/history.js` : sessions passées et « Save block ».
- `lib/taste.js`, `lib/text.js`, `lib/state.js` : goûts, noms et titres, fichiers enregistrés.
- `manifest.json` : à la racine, car Aurral installe depuis le lien GitHub. Aucune dépendance (Aurral n'installe aucun paquet).
- `README.md` / `README.fr.md` : à garder identiques sur le fond. `CHANGELOG.md` : une section par version.

Textes affichés en anglais ; commentaires et commits en français.

## Tester

Node >= 26.15. Lancer les suites une par une : ensemble, elles se gênent.

- `npm run check` : style, types et tests unitaires.
- `npm run e2e` : un vrai Aurral 3.5.2 jetable. `STUB_PREVIEWS=1` remplace YouTube ; un dossier d'historique en argument teste aussi les goûts ; `AURRAL_VERSION=v3.x.y` teste une autre version.
- `npm run player` : le vrai lecteur, dans un navigateur.
- `npm run upgrade` : de 0.3.1 à cette version, et retour.
- `npm run eval` : mesures E1 à E5 sur 12 artistes. `-- --record` enregistre les réponses manquantes. E3 : au moins 2 playlists que DJ ne lit jamais mettent l'artiste à côté ; la mesure échoue s'il en lit une. Ses notes ne se comparent pas à celles d'avant la 0.7.
- `npm run eval -- --tastes` : les mêmes mesures sur 36 artistes de 12 genres qui n’ont pas servi aux réglages. Sans seuil ; `--version 0.3.1` pour comparer.
- `npm run blind` : page de comparaison à l'aveugle avec 0.3.1. Ne pas ouvrir la clé avant les réponses.
- `npm run release-check` : tout, avant une publication.
- `node test/preview.mjs <dossier export> ["bossa nova"]` : une session à lire à l'œil, sans Aurral.

Derrière un proxy, ajouter `NODE_USE_ENV_PROXY=1`. Seul l'utilisateur peut juger l'enchaînement à l'écoute.

## Publier une version

Augmenter `version` dans `manifest.json`, `package.json` et `package-lock.json`, ajouter une section à `CHANGELOG.md`, passer `npm run release-check`, puis pousser sur `main`. Sans release GitHub, Aurral installe la branche par défaut ; il cherche les mises à jour une fois par jour. Ne pas pousser sans demande explicite.

## Règles d'Aurral à connaître

La référence est `backend/services/plugins/plugin-api.md` dans le dépôt d'Aurral (API 2, en bêta : elle peut changer).

- `page` a 5 s et un accès en lecture seule ; une action a 2 minutes, d'où `BUILD_BUDGET_MS`.
- `playerControl` : commander le lecteur. Les événements `playback.changed` n'ont pas de jeton d'auditeur, et la durée annoncée au début d'un titre est fausse.
- Trois plantages, délais dépassés ou réponses illisibles de suite désactivent le plugin. Une `Error` levée est normale : son message s'affiche.
- 256 Mo de mémoire par plugin. 13 ans d'historique (100 Mo de JSON) passent, fichier par fichier.
- Le plugin ne peut lancer que des titres de la bibliothèque. Les découvertes passent donc par une playlist créée avec `downloadMissing: false`, qu'Aurral lit en aperçu.
- **Ne jamais modifier les titres de cette playlist avec `PUT` ou `POST …/tracks`** : ces routes lancent des téléchargements. On en crée une nouvelle et on supprime l'ancienne, sans `deleteTracks`.
- La création passe par une file d'attente : `waitForPlaylist` attend qu'elle existe.
- Un dossier de plugin en lien symbolique est ignoré.
- `dataFolder` (`/config/plugin-data/aurral-dj`) survit aux mises à jour : état par utilisateur, cache Deezer, exports Spotify dans `spotify/<utilisateur>/`.

## Comment une session est construite

1. **Goûts** (`buildTaste`) : écoutes Spotify et Aurral, plus titres likés. Chaque écoute complète (90 s) s'estompe seule, de moitié en 120 jours. Racine carrée par titre, pour que les titres en boucle n'écrasent pas le reste.
2. **Artistes de départ** (`chooseSeeds`) : `recent`, `taste`, `throwback` (une année passée), `new`, `forgotten` (plus de 180 jours).
3. **Bloc** (`buildBlock`) : un titre d'ancrage, puis des titres que des playlists publiques, les radios Deezer ou ListenBrainz mettent à côté. Un titre par artiste. Énergie et époque peuvent écarter un titre ; tempo et tonalité ne font que départager.
4. **Ordre** : `smoothOrder` dans un bloc, `orderBlocks` entre les blocs. `calm` sépare le calme du fort mieux que l'énergie seule. Un bloc vérifié ouvre la session ; ne pas grouper tous les blocs vérifiés devant : une session sur deux sautait alors du très calme au très fort.
5. **Direction** (`changeDirection`) : `session.from` garde ce qui était demandé. `mood` (-1 ou 1) choisit parmi 24 artistes (`inMood`), puis pèse sur l'ancrage et les titres. `away` écarte les artistes de la session et leurs voisins.
6. **Découvertes qui reviennent** (`findToReplay`, `withFind`) : un bloc `again`, construit en deuxième puis placé comme les autres. `served-before.json` garde les dates d'avant, sinon leur écoute passerait pour un choix.
7. **Vérification** : les titres des premiers blocs (`CHECK_MAX` recherches) sont cherchés comme le lecteur le fera. Sans version entière, ils sont remplacés. Aurral oublie la réponse après 5 minutes, et une rafale peut faire refuser le serveur par YouTube (page « Sorry… », 403 après 6 s) : ne pas remonter ce nombre sans compter les requêtes.
8. **Mémoire** : `served.json` (titres proposés : leur écoute dans les 2 jours compte 0,6), `openers` dans `state.json` (4 sessions, poids 0,1), motifs des « Bad mix » (`shareFor`).
9. **Écartés 60 jours** : titres passés (2 à 35 s, puis titre suivant de la session) et blocs « Bad mix ».
10. **Demande** : artiste précis si connu ou suivi (20 000 fans), sinon titres des playlists des rédacteurs de Deezer (`themeLists`), qui n'arrivent qu'après 20 playlists d'inconnus dans la recherche ; à défaut, titres communs à plusieurs playlists publiques. Un genre qui n'a plus assez de titres reprend les titres récents (`SPENT_KEPT`) : les essais se font sans recherche YouTube, sinon le premier bloc n'est plus vérifié.

Pièges déjà rencontrés :

- Deezer romanise les noms japonais (ヨルシカ = Yorushika) : toujours comparer avec `artistKey`, pas `norm`.
- La recherche Deezer `artist:"X"` seule ne trouve presque rien ; avec `track:"Y"`, elle marche.
- Homonymes : un titre écouté confirme l'artiste.
- Noms écrits autrement (KoЯn, The Black Eyed Peas) : `looseName` ; autre nom : `deezerName` ; compositeurs que la recherche ne donne pas : `composerId`, par identifiant.
- Classique : les fiches sont celles des interprètes, volume et époque varient beaucoup. Sans bloc entier, `LOOSE_FIT` les ignore.
- Classique : le compositeur n'est souvent que dans le titre (« Mozart: Requiem »), lu par `composerOf`. Un bloc varie les compositeurs quand il le peut.
- Karaoké, reprises, live et « usines à reprises » : `JUNK` et `JUNK_ARTIST`.
- L'historique garde le titre original, Deezer parfois le titre anglais : la correspondance par titre en rate.
- Deezer n'a pas de radio par titre, et `bpm` manque souvent : tempo, tonalité et volume viennent de ReccoBeats, par code ISRC. Ses tonalités sont moyennement fiables (47 sur 65 à un pas ou moins), d'où leur poids faible.
- Les conditions de Deezer interdisent d'analyser ses extraits audio.
- Après la réponse de Start, le plugin tourne encore 60 s sans accès à Aurral : `startBackground` prépare la session suivante, sans vérification YouTube.
- Les dates Deezer sont souvent celles des rééditions.
- Limite Deezer : 50 appels par 5 s, d'où `slot()`, commun à tout le plugin.

## Pistes

- Régler les blocs selon les retours d'écoute et les « Bad mix ».
- Sessions plus longues.
