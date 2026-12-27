# Journal des versions

## 0.6.0

- DJ lit plus de playlists publiques par artiste : la moitié des titres d'ancrage n'étaient dans aucune.
- Les 4 titres d'un bloc doivent aussi aller entre eux, et pas seulement avec le premier. Le côté dansant des titres compte dans l'ambiance.
- Un bloc finit par le titre qui mène le mieux au bloc suivant.
- « Next block » fait d'abord chercher le titre d'arrivée. Les titres traversés occupaient les 2 recherches d'Aurral, et ce titre passait souvent en extrait.
- La page prévient quand 3 titres de suite passent en extrait.
- DJ demande beaucoup moins à YouTube : 10 titres vérifiés par session au lieu de 35, un par seconde, et sans charger leur début. Aurral oublie ces réponses après 5 minutes, donc la plupart étaient cherchées deux fois. Les titres suivants sont cherchés par Aurral quand leur tour arrive ; ceux qui ne donnent qu'un extrait sont évités ensuite.
- Des titres peuvent encore passer en extrait quand YouTube refuse les recherches du serveur : DJ ne peut pas l'empêcher.

## 0.5.0

- DJ lit tout l'historique d'Aurral (2 100 écoutes), et plus seulement les 100 dernières. Une écoute que DJ a lui-même proposée compte moins, pour qu'il ne tourne pas en rond.
- Un artiste qui a ouvert un bloc revient moins pendant 4 sessions.
- « Too familiar » et « Too much I don't know » changent la part de nouveautés des sessions suivantes. Les artistes passés ou mal notés n'ouvrent plus la session préparée d'avance.
- Un titre bien connu n'est écarté qu'au deuxième passage.
- Les titres marqués « Exclude from taste profile » dans Aurral ne comptent plus dans les goûts.
- Tchaïkovski, Liszt, Grieg, Schumann, Haendel, Pachelbel et d'autres compositeurs partent de leur vraie fiche Deezer. The Dixie Chicks sont trouvées (The Chicks).
- Un bloc de musique classique évite de reprendre deux fois la même œuvre.
- **Quick starts** : un artiste du moment, une année passée, ou presque que du nouveau, en un geste.
- **Past sessions** : les 10 dernières sessions, et **Save block** pour garder un bloc comme playlist normale. Rien n'est téléchargé.
- Une playlist DJ renommée ou partagée n'est plus supprimée au Start suivant.
- Un nouvel auditeur a une session complète dès ses premières écoutes.
- Un fichier Spotify abîmé, une panne de l'historique d'Aurral ou un Deezer qui se tait n'empêchent plus tout Start, et le message dit la vraie raison. Un second Start pendant qu'une session se construit est refusé.
- « Next block » sur un lecteur lent ne note plus les titres traversés comme passés, ni un titre en boucle.
- Les caches ont une taille limite : ils finissaient par dépasser la mémoire du plugin.
- « emo », « swing » et « electronic » sont des genres, pas des artistes.
- Musique classique : Vivaldi, Beethoven, Dvořák et d'autres compositeurs ne donnaient aucun bloc, et une session autour de Chopin était courte et lente. Quand volume et époque écartent tout, DJ garde les titres les plus proches.
- Les artistes que Deezer écrit autrement sont trouvés : Korn (KoЯn), The Black Eyed Peas, Ke$ha, Belle & Sebastian, et des compositeurs demandés par leur seul nom.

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
