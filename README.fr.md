# DJ pour Aurral

*[English version](README.md)*

DJ joue de petits blocs de titres qui vont ensemble : un titre que tu connais, surtout des découvertes, puis un nom familier. Une session compte 12 blocs de 5 titres, et chaque bloc dit pourquoi il a été choisi. C'est le DJ de Spotify, sans la voix.

Rien n'est téléchargé. Les titres que tu n'as pas sont lus en aperçu par Aurral : extraits ou titres complets, selon tes réglages Aurral.

## Ce qu'il faut

- Aurral 3.5.2 ou plus récent, sous Docker, avec un compte admin
- Facultatif mais conseillé : ton historique Spotify (étape 2)

Les commandes supposent que le conteneur s'appelle `aurral`. À vérifier avec `docker ps`.

## 1. Installer

1. Dans Aurral, ouvre **Settings > Plugins** (sous **Server**, pas **My plugins**) et choisis **Install from link**.
2. Colle `https://github.com/iandaluzian/aurral-dj`, clique sur **Check**, puis installe.
3. Ouvre **DJ**, active-le et clique sur **Test**. Il doit répondre « Connected to Deezer ».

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

Ouvre **Library > DJ** et clique sur **Start**. DJ ouvre une playlist : lance la lecture là, sans mode aléatoire, sinon les blocs se mélangent.

- **Artist, genre or mood** : laisse vide pour une surprise, ou tape `Steely Dan` ou `reggae`.
- **New music** : la part de découvertes.
- **More like this** / **Never this artist** : sur chaque bloc.

Une nouvelle session remplace la playlist DJ précédente : enregistre d'abord les titres que tu aimes.

## Vie privée

Tes fichiers Spotify restent sur ton serveur. DJ n'envoie à la recherche publique de Deezer que des noms d'artistes, des titres et ce que tu tapes. Les fichiers de Spotify contiennent aussi tes adresses IP ; DJ ne s'en sert jamais.

## En cas de problème

| Problème | Solution |
|---|---|
| Aurral n'arrive pas à installer depuis le lien | Le conteneur doit pouvoir joindre `github.com`. |
| « Not added » sous l'historique Spotify | Le nom du dossier doit être exactement ton nom d'utilisateur Aurral. |
| Seulement de courts extraits | Cela dépend des réglages d'aperçu d'Aurral, pas de DJ. |
| « Couldn't reach Deezer » | Le conteneur n'a pas accès à Internet, ou un VPN ou pare-feu bloque `api.deezer.com`. |

Aurral cherche les mises à jour une fois par jour et les propose dans **Settings > Plugins**. Pour enlever DJ, utilise **Remove** sur sa page dans **Settings > Plugins** ; cela supprime aussi les fichiers Spotify copiés.

## Licence

[MIT](LICENSE). Projet personnel et non commercial, sans lien avec Spotify, Deezer ou Aurral. Leurs noms appartiennent à leurs propriétaires. Les recommandations viennent de l'API publique de Deezer, dont les conditions s'appliquent à ton usage.
