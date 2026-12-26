# DJ pour Aurral

Plugin pour [Aurral](https://github.com/lklynet/aurral) inspiré du DJ de Spotify, sans la voix : des sessions en blocs de 5 titres qui vont ensemble, avec la raison de chaque choix. Il doit faire découvrir des titres hors de la bibliothèque, sans rien télécharger.

Le dépôt est **public** : aucune donnée personnelle, aucun export Spotify, aucun secret, ni dans les fichiers ni dans les messages de commit.

## Fichiers

- `index.js` : tout le plugin. Un seul module, sans dépendance (Aurral n'installe aucun paquet).
- `manifest.json` : à la racine, car Aurral installe depuis le lien GitHub.
- `README.md` / `README.fr.md` : à garder identiques sur le fond.
- `test/` : voir plus bas.

Textes affichés en anglais ; commentaires et commits en français.

## Tester

- `node test/preview.mjs <dossier export> ["bossa nova"]` affiche une session, sans Aurral. À lire à l'œil : les titres vont-ils ensemble ?
- `test/aurral.sh [dossier export]` lance un vrai Aurral 3.5.2 jetable et vérifie toutes les actions. À passer avant chaque version. Demande Node >= 26.15 ; `AURRAL_VERSION=v3.x.y` teste une autre version.

Derrière un proxy, ajouter `NODE_USE_ENV_PROXY=1` devant `node test/preview.mjs`. `api.deezer.com` doit être joignable.

Aucun test ne vérifie le son : seul l'utilisateur peut juger l'enchaînement à l'écoute.

## Publier une version

Augmenter `version` dans `manifest.json`, puis pousser sur `main`. Sans release GitHub, Aurral installe la branche par défaut ; il cherche les mises à jour une fois par jour. Ne pas pousser sans demande explicite.

## Règles d'Aurral à connaître

La référence est `backend/services/plugins/plugin-api.md` dans le dépôt d'Aurral (API 2, en bêta : elle peut changer).

- `page` a 5 s et un accès en lecture seule ; une action a 2 minutes, d'où `BUILD_BUDGET_MS`.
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
3. **Bloc** (`buildBlock`) : un titre d'ancrage de l'artiste, puis des titres dont l'artiste est à la fois proche (`related`) et confirmé par les radios Deezer. Un titre par artiste. Ordre : connu, découvertes, connu.
4. **Demande** : artiste précis si connu ou suivi (20 000 fans), sinon titres communs à plusieurs playlists publiques Deezer.

Pièges déjà rencontrés :

- Deezer romanise les noms japonais (ヨルシカ = Yorushika) : toujours comparer avec `artistKey`, pas `norm`.
- Homonymes : un titre écouté confirme l'artiste.
- Karaoké, reprises, live et « usines à reprises » : `JUNK` et `JUNK_ARTIST`.
- L'historique garde le titre original, Deezer parfois le titre anglais : la correspondance par titre en rate.
- Deezer n'a pas de radio par titre, et `bpm` manque souvent : inutilisables pour enchaîner.
- Les dates Deezer sont souvent celles des rééditions.
- Limite Deezer : 50 appels par 5 s, d'où `slot()`.

## Pistes

- Apprendre des titres passés dans Aurral. Reste à vérifier si les aperçus passés sont signalés (`playback.changed`).
- Moins de reprises pop dans les demandes de genre (« bossa nova »).
- Régler les blocs selon les retours d'écoute.
