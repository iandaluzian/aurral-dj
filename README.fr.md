# DJ pour Aurral

_[English version](README.md)_

DJ joue de petits blocs de titres qui vont ensemble : un titre que tu connais, surtout des découvertes, puis un nom familier. Une session compte 5 blocs de 5 titres, et chaque bloc dit pourquoi il a été choisi. C'est le DJ de Spotify, sans la voix.

Rien n'est téléchargé. Les titres que tu n'as pas sont lus en aperçu par Aurral, en entier quand il les trouve sur YouTube. DJ vérifie les premiers titres d'une session avant de les ajouter, et remplace ceux qui ne donneraient qu'un court extrait. Il ne les vérifie pas tous : trop de recherches d'un coup, et YouTube refuse ton serveur.

## Ce qu'il faut

- Aurral 3.5.2 ou plus récent, sous Docker, avec un compte admin
- Facultatif mais conseillé : ton historique Spotify (étape 2)

Les commandes supposent que le conteneur s'appelle `aurral`. À vérifier avec `docker ps`.

## 1. Installer

1. Dans Aurral, ouvre **Settings > Plugins** (sous **Server**, pas **My plugins**) et choisis **Install from link**.
2. Colle `https://github.com/iandaluzian/aurral-dj`, clique sur **Check**, puis installe.
3. Ouvre **DJ**, active-le et clique sur **Test**. Il doit répondre « connected » pour Deezer, ListenBrainz et ReccoBeats. Seul Deezer est obligatoire..

## 2. Ajouter ton historique Spotify

Sans lui, DJ ne connaît que tes écoutes dans Aurral. Tu peux quand même taper un artiste ou un genre.

1. Sur <https://www.spotify.com/account/privacy>, demande l'**historique de streaming étendu**. Spotify l'envoie par e-mail, sous 30 jours au plus. Le petit export **Données du compte** arrive plus vite, couvre la dernière année et marche aussi.
2. Décompresse ce que Spotify envoie. Il te faut le dossier qui contient les `Streaming_History_Audio_….json` (ou `StreamingHistory_music_….json` pour le petit export).
3. Lance ceci, en remplaçant `NOM` par ton nom d'utilisateur Aurral et le chemin par ton dossier :

```bash
docker exec aurral mkdir -p /config/plugin-data/aurral-dj/spotify/NOM
docker cp "Spotify Extended Streaming History" aurral:/config/plugin-data/aurral-dj/spotify/NOM/
docker restart aurral
```

Le redémarrage donne à Aurral les droits sur les fichiers. La page DJ indique alors combien de fichiers elle a trouvés. Si tu as aussi `YourLibrary.json` (dans **Données du compte**), copie-le au même endroit pour que DJ connaisse tes titres likés.

Chaque utilisateur d'Aurral a son propre dossier : on peut être plusieurs sur le même serveur.

## 3. Écouter

Ouvre **Library > DJ** et clique sur **Start**. DJ ouvre une playlist : lance la lecture là. DJ coupe le mode aléatoire, pour garder les blocs dans l'ordre.

- **Artist, genre or mood** : laisse vide pour une surprise, ou tape `Steely Dan` ou `reggae`.
- **New music** : la part de découvertes.
- **Next block** : passe au premier titre du bloc suivant.
- **Change direction** : plus calme (Calmer), plus animé (Livelier), plus familier (More familiar) ou autre chose (Something else). DJ crée une nouvelle playlist : lance la lecture dessus.
- **Once more** : une découverte que tu as écoutée revient dans une autre session, après 5 jours, puis 14, puis 30.
- **Quick starts** : un artiste du moment, une année passée ou presque que du nouveau, en un geste.
- **Past sessions** : tes 10 dernières sessions. **Save block** garde un bloc comme playlist normale, sans rien télécharger.
- **More like this** / **Never this artist** / **Bad mix** : sur chaque bloc. Les titres d'un bloc raté, et ceux que tu passes vite, ne reviennent pas avant 60 jours. Un titre que tu connais bien demande deux passages. Les raisons « Too familiar » et « Too much I don't know » changent la part de découvertes ensuite.
- **Playback** : combien de titres récents sont passés en entier. **Check playback** teste 24 titres et explique ce qui ne va pas.

Une nouvelle session remplace la playlist DJ précédente, sauf si tu l'as renommée ou partagée. Pour la garder, renomme-la.

## Vie privée

Tes fichiers Spotify restent sur ton serveur. DJ n'envoie à la recherche publique de Deezer que des noms d'artistes, des titres et ce que tu tapes, et à ListenBrainz que des noms d'artistes et de titres populaires, pour savoir quels titres s'écoutent ensemble. ReccoBeats ne reçoit que des codes publics de titres (ISRC), pour donner leur tempo, leur tonalité et leur énergie. Aucun des trois ne sait quand ni combien de fois tu écoutes un titre. Pour vérifier que les titres se lisent en entier, DJ demande aussi à Aurral d'en chercher jusqu'à 10 par session sur YouTube (24 pour **Check playback**) : YouTube voit donc ces noms d'artistes, ces titres et l'adresse de ton serveur. Ce que tu passes et ce qui se lit en entier reste sur ton serveur. Les fichiers de Spotify contiennent aussi tes adresses IP ; DJ ne s'en sert jamais.

## En cas de problème

| Problème                                       | Solution                                                                                                                                                                                                                                                              |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Aurral n'arrive pas à installer depuis le lien | Le conteneur doit pouvoir joindre `github.com`.                                                                                                                                                                                                                       |
| « Not added » sous l'historique Spotify        | Le nom du dossier doit être exactement ton nom d'utilisateur Aurral.                                                                                                                                                                                                  |
| Seulement de courts extraits                   | Dans Aurral, vérifie que yt-dlp est activé dans **Settings > Downloads**. Ouvre ensuite DJ et clique sur **Check playback**. Si la plupart des titres sont refusés ou lents, YouTube limite ton serveur ou son VPN : attends 15 minutes, puis essaie un autre réseau. |
| Next block ne fait rien                        | Lance d'abord la playlist DJ. Dans **Settings > Plugins > DJ**, DJ doit avoir le droit de commander la lecture.                                                                                                                                                       |
| « Couldn't reach Deezer »                      | Le conteneur n'a pas accès à Internet, ou un VPN ou pare-feu bloque `api.deezer.com`.                                                                                                                                                                                 |

Aurral cherche les mises à jour une fois par jour et les propose dans **Settings > Plugins**. Pour enlever DJ, utilise **Remove** sur sa page dans **Settings > Plugins** ; cela supprime aussi les fichiers Spotify copiés.

## Licence

[MIT](LICENSE). Projet personnel et non commercial, sans lien avec Spotify, Deezer ou Aurral. Leurs noms appartiennent à leurs propriétaires. Les recommandations viennent de l'API publique de Deezer, dont les conditions s'appliquent à ton usage.
