# Journal des versions

## 0.4.0

Ce qui change à l'écoute :

- Presque tous les titres se lisent en entier : chacun est vérifié avant d'entrer dans la session, et remplacé s'il ne donnerait qu'un extrait. La page compte les titres entiers, et « Check playback » explique ce qui ne va pas.
- Les titres d'un bloc vont mieux ensemble : même entourage dans les playlists publiques et sur ListenBrainz, ambiance, volume, époque, tempo et tonalité proches. Les blocs de genres proches se suivent.
- Un genre ou une ambiance (« country », « techno ») donne des titres qui en sont vraiment : DJ lit d'abord les playlists des rédacteurs de Deezer.
- Remix, versions trop courtes, chansons de Noël et versions piano sont mieux écartés.
- Une session compte 5 blocs de 5 titres au lieu de 12.
- « Next block » passe au bloc suivant. Start et « Next block » coupent la lecture aléatoire.
- Un titre passé entre 2 et 35 s ne revient pas avant 60 jours. Un artiste souvent passé revient moins.
- « Bad mix » écarte 60 jours les titres d'un bloc raté.
- Une session sans demande est préparée d'avance, donc plus rapide.

Autorisations et services en plus :

- DJ voit ce qui se joue pendant une session, et commande le lecteur pour changer de bloc et couper la lecture aléatoire. Refusées, le reste marche quand même.
- ListenBrainz reçoit des noms d'artistes et de titres populaires. ReccoBeats reçoit des codes publics de titres (ISRC). Sans eux, DJ marche quand même.

Les données de 0.3.1 sont gardées, et restent lisibles en cas de retour.
