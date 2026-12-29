# Kava — Instructions du projet

Kava classe, lit et télécharge des médias sur **Windows x64 et Android**. Le panneau Chrome est réservé au PC. Chaque application fonctionne sans compte Kava et garde ses données locales. Une liaison facultative permet de partager sa bibliothèque ou une sélection par appareil sur le réseau privé. Le [guide des quatre livraisons](docs/ecosysteme.md) décrit les 80 propositions et leurs limites.

## Règles pour chaque intervention

1. **Traiter Windows et Android par défaut.** Pour toute modification, correction, amélioration ou mise à jour, examiner les deux parcours, même si le problème a été signalé sur un seul appareil. Une consigne explicite de l’utilisateur limitant la portée à une plateforme prévaut. iOS est hors périmètre.
2. **Implémenter sur les deux plateformes dans la même intervention** dès que le changement est pertinent et compatible avec les usages existants. Préserver tout comportement hors de la demande. Adapter les commandes à la souris, au clavier ou au tactile. Vérifier les deux versions avant de clore la demande.
3. **Justifier chaque exception.** Si l’autre application satisfait déjà le besoin, le vérifier. Si la fonction lui est étrangère, expliquer pourquoi. Si le portage imposerait de modifier un comportement existant sans accord, conserver ce comportement, réaliser les parties compatibles et soumettre uniquement l’arbitrage nécessaire. Une impossibilité de tester reste une limite de validation.
4. **Mettre à jour ce fichier à chaque changement**, y compris pour une seule plateforme. La mise à jour fait partie du travail demandé. Voir la [procédure de suivi](#suivi-du-document).
5. **Publier dès l’approbation explicite de l’utilisateur** les installateurs Windows et les APK Android de la livraison sur [GitHub Releases de Kava](https://github.com/PierreTrehet/Kava/releases). Préparer et tester localement avant l’accord. Une fois l’accord obtenu pour ces changements, effectuer la publication et la vérifier sans demander une seconde confirmation.

| Exemple de demande | Décision attendue |
| --- | --- |
| Un lien YouTube individuel est interprété comme une radio | Vérifier la normalisation sur les deux systèmes et corriger chaque parcours affecté. Tester aussi une vraie playlist. |
| Améliorer la recherche par artiste | Appliquer la même logique aux deux bibliothèques en conservant les interactions propres à chaque écran. |
| Corriger le redimensionnement de la fenêtre compacte Windows | Intervenir sur Windows. Conserver le mini-lecteur tactile Android. |
| Corriger les commandes quand le téléphone est verrouillé | Intervenir sur le service Android. Vérifier si le défaut concerne aussi la logique de lecture commune avant de conclure. |

## Suivi du document

**Ce fichier décrit l’état actuel de Kava et les règles à appliquer.** L’historique des changements reste dans Git et les notes de version. Le code effectivement appelé par chaque application fait foi.

- **Au début**, relire ce fichier et inspecter les changements locaux avec `git status`, y compris les fichiers non suivis. Préserver le travail de l’utilisateur et intégrer les évolutions vérifiables sur Windows et Android.
- **Réécrire sur place.** Remplacer toute description dépassée. Décrire une fonction commune une seule fois et réserver les sections Windows et Android aux particularités de chaque système. Pour un correctif qui rétablit le comportement déjà décrit, actualiser uniquement le relevé.
- **Garder le document concis.** Conserver les règles durables, les comportements à préserver et les limites encore pertinentes. Renvoyer aux guides de `docs/` pour les procédures détaillées. Écarter les récits de dépannage, les idées non réalisées et les listes successives de nouveautés. Ne jamais inclure de données personnelles ou de secrets.
- **Avant de terminer**, relire le document entier avec le diff du code. Fusionner les doublons, corriger les contradictions, retirer les consignes obsolètes et vérifier les références modifiées. Inclure `AGENTS.md` dans le même commit que les changements lorsqu’un commit est effectué.
- **Conserver un seul relevé**, même pour un changement interne. Remplacer les valeurs du tableau ci-dessous à chaque intervention, sans ajouter de ligne ni de section datée. Distinguer les sources locales, les tests réellement exécutés et la livraison. Après publication, indiquer dans la ligne Livraison le tag, les versions livrées et le lien vérifié.

### Dernier relevé

| Champ | État au 29 décembre 2026 |
| --- | --- |
| Intervention | Kava 0.5.4 local. Streaming bidirectionnel des liens publics compatibles sans copie et reprise du partage à l’ouverture de Kava Windows. |
| Windows | 0.5.4 x64. Les liens enregistrés sur le PC ou depuis Chrome apparaissent sur Android. WebView2 lit ceux du téléphone. Démarrage du partage configurable par PC. Chrome 1.2.1 inchangé. |
| Android | 0.5.4, `versionCode 19`, Room 5. Les fiches « En ligne » du PC passent par le lecteur du téléphone. Les liens partagés suivent les ajouts et retraits du catalogue actif. |
| Vérification | 218 tests JavaScript, 328 tests Rust et 33 facultatifs exécutés séparément. 19 parcours Windows avec WebView2 et mpv, Chrome, Cast simulé, 280 vues en dix langues et streaming sur trois largeurs. 321 tests JVM. Sur Android 10 et 16 émulés, 41 tests de base et 10 de lecture par version, liens dans les deux sens, retrait, miniatures, catalogue de 5 000 titres et mise à niveau depuis 0.5.3. QR par caméra virtuelle, relance de Kava Windows et lecture d’un lien avec l’APK signé sans nouveau QR. Aucun essai sur téléphone ou TV physiques. |
| Livraison | EXE et MSI contrôlés par extraction, sans installation système ni signature Windows. Deux APK signés avec le certificat précédent, ZIP Chrome et empreintes SHA-256. La 0.5.4 reste locale. La dernière publication vérifiée est [v0.4.11](https://github.com/PierreTrehet/Kava/releases/tag/v0.4.11) sur [6513da4](https://github.com/PierreTrehet/Kava/commit/6513da48370c571f7f3bbf26aa6b0294fe48d8da), avec Chrome 1.1.1. |

## Ce que les deux applications permettent

Les sources locales font foi. Le dernier relevé distingue la préparation et la publication.

- **Analyser et garder un lien.** Analyser une URL HTTP ou HTTPS avec yt-dlp. Distinguer titre, collection, piste audio et lecteur d’une page. Ne pas étendre un titre YouTube à sa radio. Une fiche peut être un lien, un fichier ou les deux. Garder la référence durable, résoudre le flux au moment de lire, réunir les pistes compatibles du même média et refuser les sources ambiguës ou protégées. Après réorganisation, suivre le lecteur identifié ou demander un nouveau choix. Ne jamais confondre le cache temporaire, la copie contrôlée et la page. Protéger l’original importé lors du retrait d’une copie. Comparer avant de réparer et conserver les classements et la reprise.
- **Stories Instagram.** Analyser la story partagée seule ou les vidéos du compte via « Toutes les stories vidéo disponibles ». Un lien « À la une » vise sa propre collection. Exclure les photos et conserver les identifiants choisis même si la liste change. Pour les stories en cours, `shared/kava_stories.py` lit la page du compte connecté. Réserver les lignes désactivées de musique ajoutée ou d’audio indisponible à l’aperçu. Proposer « Télécharger en MP4 » par défaut. Conserver le son intégré ou assembler les pistes d’origine dans un MP4 par vidéo, y compris après lecture progressive. Vérifier le signal audio avec FFmpeg avant validation. Ne jamais ajouter de son de remplacement. Voir [le guide des plateformes](docs/plateformes.md).
- **Session Instagram.** Proposer la connexion depuis une erreur d’accès ou Réglages → Comptes connectés. Réessayer le lien après connexion et réutiliser la session locale tant qu’elle est valide. Permettre sa suppression. Réserver les fichiers de session temporaires aux liens Instagram reconnus et les effacer après usage et au démarrage. Ne jamais journaliser les données de session.
- **Choisir quoi enregistrer.** Proposer audio, vidéo, formats et profils compatibles. Montrer la qualité prévue, les données manquantes et le résultat final lorsqu’il est vérifiable. Préserver le choix des titres d’une collection ou des destinations d’un lot de 50 liens maximum. Réutiliser une copie existante ou demander expressément une nouvelle version.
- **Collections et abonnements.** Créer par défaut une playlist pour la sélection. Reconnaître la source après renommage, préserver la liste personnelle homonyme et l’ordre manuel. Ne pas regrouper automatiquement des liens indépendants. Comparer les nouveautés avant réception. L’actualisation et la réception automatique limitée sont deux choix distincts.
- **Gérer les transferts.** Suivre la progression, mettre en pause, reprendre, annuler ou relancer après erreur. La poursuite au même octet dépend de la source. Distinguer téléchargement, assemblage, enregistrement final et disponibilité en bibliothèque. Un fichier temporaire ou une progression à 100 % ne suffit pas à établir la réussite.
- **Organiser.** Conserver listes et mosaïques, recherche multi-mots et filtres. Préserver les corrections personnelles, étiquettes et repères à la réanalyse. Un titre peut figurer dans plusieurs playlists. Distinguer ajout, déplacement entre listes, déplacement physique, retrait de l’index et suppression du fichier. Préserver les entrées inaccessibles et comparer avant de relier un fichier. Le titre, la durée et le poids ne suffisent pas à identifier une copie. Vérifier les changements de taille, de date ou d’empreinte connue avant de partager ou supprimer un fichier.
- **Retrouver une playlist.** Les filtres Audio, Vidéos et Mixtes sont exclusifs. Toutes inclut les listes vides. Chercher par nom, titre, artiste ou fichier sans tenir compte des accents. Ouvrir le morceau trouvé sans démarrer la lecture. Conserver le tri, les filtres et la position au retour. Les épingles précèdent les tris par modification, nom, nombre de titres et durée. L’index A–Z vise les initiales non épinglées à partir de dix résultats en tri par nom.
- **Lire une playlist.** Lancer les médias disponibles dans l’ordre des résultats visibles. Un filtre audio ou vidéo limite la nouvelle file. Indiquer la position dans le lecteur et permettre le retour au titre en cours ou en pause.
- **Lire les médias.** Garder une file audio et vidéo commune, indépendante des transferts. Préserver l’ordre manuel, la position et la pause lors des déplacements. Restaurer une session sans lecture automatique. Ne pas rétablir une ancienne position après « Repartir du début » ou « Marquer terminé ». Distinguer reprise, état terminé, repères, répétition A–B, chapitres et minuteur. Le gain et le fondu facultatifs ne modifient pas le fichier. Un geste d’écartement remplit la vidéo, le rapprochement rétablit le cadre intégral. Préserver les sous-titres externes et la préférence de piste quand elle est disponible.
- **Sauvegarder.** Distinguer la sauvegarde des classements de l’export M3U8 et de la playlist transportable avec ses fichiers. Prévisualiser les absences, les doublons et les conflits. Compter une seule fois un fichier partagé. Pour un ZIP en volumes de 1 Gio, contrôler le descripteur et toutes les parties avant l’import. Exclure les données de session et les chemins sensibles des exports. Préserver les notes privées locales. Le mode discret masque les titres et suspend les historiques facultatifs, sans effacer fichiers ni opérations en cours.
- **Relier les appareils.** Première liaison HTTPS locale sur demande, QR à usage unique ou saisie manuelle, comparaison des huit caractères du code sur les deux écrans. Privilégier le Wi-Fi ou l’Ethernet du réseau commun. Signaler les interfaces virtuelles et préserver le choix explicite du réseau. L’association seule ne donne accès à aucun média. Séparer consultation, streaming dans les deux sens, copie et synchronisation. Vérifier l’intégrité avant accusé de réception. Préserver les changements indépendants, exposer les conflits et ne jamais effacer un original à distance. Suspendre le suivi des fiches qui partagent une même copie, sans fusionner leurs reprises. Le budget hors connexion limite les copies et laisse passer les liens autorisés. Révoquer les accès lors de la dissociation. Voir [Mes appareils](docs/appareils.md).
- **Lire sur l’autre appareil.** Dans Streaming, proposer « Toute la bibliothèque » par défaut et attendre la validation pour chaque appareil. Inclure les fichiers locaux et les liens publics compatibles actuels et futurs, sauf exclusions. Préserver les sélections antérieures et le mode « Ma sélection » par titres ou playlists. Sur Android, relancer le partage après un arrêt ou une perte de liaison. Combiner les filtres d’emplacement, de type et la recherche. Privilégier la copie locale vérifiée. Préserver les lectures encore autorisées lors d’une modification.
- **Liens en streaming.** Résoudre la page HTTPS publique sur l’appareil qui la lit, avec son propre accès Internet et le lecteur choisi. Une ancienne version reste limitée aux fichiers. Exclure les adresses temporaires, privées ou masquées. Garder les titres distants hors de l’index et des sauvegardes, et les adresses de lecture hors du catalogue hors connexion. Le streaming seul ne lance ni lecture ni copie et n’autorise ni modification, ni diffusion directe vers la TV. Accès et Envoyer restent indépendants.
- **Miniatures distantes.** Charger à l’affichage les vignettes vidéo et les pochettes, y compris les images locales séparées des fichiers audio Android. Réserver le cache persistant aux profils mémorisés. Le borner par taille et nombre, isoler les appareils, revalider le droit et la version avant réutilisation. Une nouvelle image ne redémarre pas la lecture. Masquer les titres, images et références de lecture à la perte de liaison. Garder le dernier catalogue valide du profil en cas d’échec. Le PC peut récupérer la miniature publique d’un lien à la demande. Purger les images de l’appareil oublié.

## PC Windows

### Parcours et comportements à préserver

**Navigation.** La fenêtre principale s’ouvre maximisée. Le panneau latéral est réductible et redimensionnable. Les vues principales sont Téléchargements, Bibliothèque et Réglages. Après sa première visite, la bibliothèque reste montée pendant la navigation afin de conserver filtres, sélection et défilement.

**Téléchargements.** Le mode expert permet de choisir une vidéo directe, des pistes séparées ou une vidéo muette hors stories Instagram quand la source le permet. La file persistante présente l’historique, les détails, les erreurs et les actions individuelles ou groupées. Le moteur Rust pilote yt-dlp et FFmpeg. Il contrôle les sorties et évite d’écraser les fichiers existants. Pour une playlist, classer les fichiers définitifs après vérification de toute la sélection. Le transfert parent ne représente pas un titre. La vue des plateformes distingue reconnaissance du lien, incidents signalés et essais réels sur des exemples publics. Préserver les octets des logos de `public/platforms/` et leurs empreintes dans `docs/platform-logos.csv`.

**Mes appareils.** À l’ouverture de la fenêtre principale, réactiver par défaut le partage sur le réseau mémorisé avec au moins un téléphone associé durablement. Conserver l’identité du PC, les droits par appareil et si possible le port. Attendre le retour du réseau, y compris après un changement d’adresse sur la même carte. Ne jamais créer de QR ni sélectionner de réseau virtuel automatiquement. Décocher l’option ne coupe pas la session. « Arrêter » coupe le partage et désactive le démarrage automatique. Un lancement en arrière-plan par Chrome attend la fenêtre Kava.

**Chrome.** Depuis Réglages → Transferts → Chrome, relier la copie Windows choisie. Signaler une autre copie enregistrée et sauvegarder la liaison précédente lors du changement. Conserver l’identifiant de l’extension et l’origine Native Messaging autorisée. L’ouverture depuis Chrome peut démarrer Kava en arrière-plan. Dans ce mode, la croix masque la fenêtre et « Quitter Kava » arrête le moteur. Respecter le comportement d’un lancement classique.

Analyser uniquement l’onglet choisi. Quand le panneau ne s’affiche pas, notamment dans X installé comme application Chrome, réutiliser une seule fenêtre séparée liée à la fenêtre d’origine. Garder la sélection explicite par publication et par média, y compris plusieurs vidéos du même post et les stories de la seule collection ouverte. Séparer les accès facultatifs aux cadres et l’observation temporaire. Arrêter à la navigation, à la fermeture ou sur demande. Limiter à un aperçu muet. Ne pas exposer de chemin privé, de session du moteur ni d’adresse signée. Une demande acceptée continue sur le PC après fermeture du panneau. Le reçu mobile vient du téléphone. Conserver le lot et le nombre confirmé, même pour un seul titre choisi depuis son menu. Conserver le mode limité en cas d’incompatibilité. Voir le [guide Chrome](docs/chrome.md), `chrome/`, `src-tauri/src/chrome.rs` et `src-tauri/src/chrome/`.

**Bibliothèque.** Lire d’abord l’index SQLite, puis parcourir en arrière-plan les dossiers concernés. Préserver les listes virtualisées, les vignettes statiques, la sélection multiple, les menus contextuels et l’index A–Z à droite en tri par artiste. Ctrl+F cible la vue affichée. Le retrait d’un dossier conserve ses fichiers. Une suppression physique confirmée passe par la Corbeille Windows. L’ajout à une playlist conserve les autres appartenances. Toute fusion de fiches exige un choix et préserve la file active.

**Lecture.** L’audio local utilise mpv avec repli sur le lecteur HTML. WebView2 lit la vidéo et les flux audio reçus du téléphone. FFmpeg peut adapter un fichier incompatible pendant la lecture sans modifier l’original. Selon les pistes et le système, le lecteur propose sélection audio, sous-titres, vitesse, plein écran et image dans l’image. Utiliser le bouton du lecteur ou la touche Z pour alterner entre les deux cadrages. Dans la file de lecture, déplacer les titres à venir par leur poignée ou avec Alt + haut ou Alt + bas sur le titre ciblé au clavier.

- En changeant de page, la vidéo continue dans le **lecteur réduit de la barre inférieure**. Garder le média réel, sa position, son état de pause et la même file audio/vidéo. Rouvrir la vidéo sans la redémarrer. Tester Suivant et Précédent dans les deux sens entre audio et vidéo.
- Le **mini-lecteur compact Windows** transforme la fenêtre Tauri existante pour l’audio. Conserver le fond vert sans coins blancs, le déplacement par le centre non interactif, le redimensionnement horizontal par les bords et le retour à une fenêtre standard avec commandes Windows actives. L’image dans l’image vidéo est un mode distinct.

**Google Cast.** Depuis le lecteur, proposer un fichier local terminé et compatible. Le [sélecteur dans Chrome](docs/cast.md) fonctionne sans extension ni téléphone. Attendre le choix de la TV et confirmer la pause locale avant d’autoriser l’accès HTTP temporaire sur le réseau privé. Arrêter le partage au changement de titre et revenir en pause à la dernière position connue.

**Conversion et texte.** Inspecter avec FFprobe, choisir les pistes, le conteneur ou le réencodage et vérifier le résultat. Avec les chapitres MP4, contrôler aussi la piste QuickTime. Protéger l’original dans les lots et les extraits. Une taille cible reste une estimation. La file FFmpeg conserve l’historique et propose l’annulation sans pause ni reprise. Voir le [guide de conversion](docs/conversion.md). L’index de sous-titres et la transcription locale facultative fonctionnent sur demande. Vérifier les empreintes du moteur et du modèle. N’exporter les liens publics qu’avec le choix de l’utilisateur.

**Réglages et maintenance.** Les préférences couvrent notamment les dossiers, la qualité, la langue et les mises à jour. Les diagnostics indiquent l’état des outils. Kava vérifie séparément yt-dlp, FFmpeg avec FFprobe, mpv et l’application. L’installation automatique de Kava dépend d’une installation NSIS compatible et d’une signature Tauri valide. Préserver le parcours manuel. Les commandes historiques de licence ne constituent pas un service commercial opérationnel.

### Repères techniques Windows

Commencer par `src/App.tsx` et les commandes enregistrées dans `src-tauri/src/main.rs`. Le client React, TypeScript, Vite et Zustand communique avec Rust via Tauri 2. Vérifier les imports avant de modifier `src/features/` ou l’ancien `LibraryPlayerPane.tsx`.

| Zone | Fichiers à examiner |
| --- | --- |
| Téléchargements | `src/pages/Downloads/`, `src/store/queueStore.ts`, `src/lib/ipc.ts`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/media/`, `src-tauri/src/worker.rs`, `src-tauri/src/instagram.rs`, `src/components/InstagramAccount.tsx` |
| Bibliothèque et données | `src/pages/Library/`, `src/store/`, `src/lib/desktopBackup.ts`, `src-tauri/src/{db,state,organizer,archive,portable}.rs` et `src-tauri/src/commands/index.rs`. Préserver la base `kava.db`, les migrations et les sauvegardes. |
| Lecture et fenêtre | `src/components/player/`, `src/store/playerStore.ts`, `src/store/videoStore.ts`, `src/lib/audioPlayback.ts`, `src/hooks/useMiniPlayer.ts`, `src/lib/tauri.ts`, `src-tauri/src/player.rs`, `src-tauri/src/video.rs` |
| Conversion et maintenance | `src/components/conversion/`, `src-tauri/src/conversion.rs`, `src-tauri/src/conversion_plan.rs`, `src/pages/Settings/`, `src-tauri/src/runtime.rs`, `src-tauri/src/runtime/` |
| Réseau et lecture | `src/components/nearby/`, `src/store/phoneStreams.ts`, `src/components/media/usePhoneArtwork.ts`. Modules Rust `nearby` (dont `adapters`, `catalog`, `phone`, `posters`, `web_artwork`, `sender` et `cast`), `online` (dont `streams/split`), `intake`, `listening`, `captions` et `passages`. Voir [l’architecture](docs/architecture.md). |

## Mobile Android

### Parcours et comportements à préserver

**Navigation et partage.** Android 10 ou ultérieur. Respecter les quatre rubriques en français, l’écran d’ouverture choisi et le retour au lecteur réduit. Adapter l’affichage au clavier, aux barres système et à l’orientation. Préserver le collage, **Partager → Kava**, les gestes configurables, le widget et l’image dans l’image. Le collage depuis le widget exige une action explicite.

**Transferts.** Pour un titre individuel, choisir la vidéo ou l’audio MP3/M4A, la qualité et, selon le média, les pistes disponibles. Les playlists et podcasts se chargent par pages de 100 éléments. Un sous-dossier et une playlist peuvent être choisis avant le lancement. Le service de transfert continue en arrière-plan et peut afficher une notification. Après un arrêt forcé, l’utilisateur peut relancer les tâches interrompues. L’option « Réseaux non facturés uniquement » limite les transferts et les mises à jour du moteur, tout en laissant l’analyse possible.

**Lecture avant la fin du transfert.** Pour un lien individuel compatible, distinguer trois actions. Les flux adaptatifs à la demande utilisent la piste choisie si disponible. Un direct ne propose pas de copie hors connexion.

| Action | Comportement attendu |
| --- | --- |
| Regarder ou écouter | Démarrer après mise en mémoire tampon. Le cache est temporaire. « Conserver hors connexion » permet de sauvegarder ensuite le titre. |
| Regarder ou écouter et télécharger | Lire et enregistrer en parallèle en réutilisant les données du cache. Mettre la lecture en pause ou fermer le lecteur laisse le transfert avancer. |
| Télécharger | Enregistrer sans lancer la lecture. Ce parcours reste disponible pour les lots, playlists et formats incompatibles avec la lecture progressive. |

La position de lecture, les données en mémoire tampon et l’avancement du transfert sont trois indicateurs distincts. Le cache temporaire de lecture seule est limité à environ 96 Mio par piste. Des pistes audio et vidéo séparées peuvent être lues ensemble puis assemblées par FFmpeg. Le format audio choisi s’applique au fichier final. Pour arrêter toute consommation par le média, fermer le lecteur et suspendre le transfert associé.

**Navigation alphabétique.** Les tris Titre et Artiste regroupent les résultats filtrés par initiale en liste et mosaïque. Préserver le sélecteur et l’index tactile sur le bord droit pour les sauts entre sections. La section `#` regroupe les autres initiales.

**Bibliothèque et fichiers.** MediaStore publie les fichiers terminés dans `Music/Kava/` et `Movies/Kava/`. « Retrouver mes médias » dans Bibliothèque et Réglages permet d’autoriser chaque dossier du stockage interne. Au démarrage, actualiser les deux arborescences autorisées sans dupliquer les téléchargements déjà enregistrés ni remplacer les favoris et les positions de lecture. Les autres dossiers liés s’actualisent à la demande. Dissocier un dossier conserve les fichiers. « Supprimer le fichier » efface aussi l’original d’un import après confirmation. Si la suppression échoue, garder le titre.

**Sélection et playlists.** L’ajout masque et dénombre les titres déjà présents. Maintenir la sélection pendant les recherches et valider en bas, hors des barres système et du clavier. L’appui long permet la sélection multiple en liste, en mosaïque et dans une playlist. « Dossier » déplace les fichiers dans un vrai sous-dossier de chaque racine, selon leur type et les droits accordés. « Playlist » laisse les fichiers en place. Dans une playlist, classer les pistes numérotées par métadonnées puis par préfixe du titre ou du fichier. Le déplacement par glisser ou par flèches exige la liste complète et donne priorité à l’ordre manuel. Le menu permet de rétablir le tri numérique. Pour les collections téléchargées, conserver les positions de la source et le choix explicite de destination.

**Sauvegarde et réinstallation.** Conserver Room lors d’une mise à niveau. Le JSON dans `Download/Kava/` peut inclure playlists et ordre, épingles, dates, règles, univers, favoris, étiquettes, positions, repères et dossiers associés. N’y inclure ni médias, ni accès aux comptes, ni adresses des liens. Préserver les copies manuelles et les anciennes versions. Après réinstallation, choisir une sauvegarde dans Playlists, puis relier les dossiers. Laisser les références absentes en attente et respecter la reprise la plus récente. Voir le [guide Android](docs/android.md).

**Vignettes.** Privilégier les images locales et les aperçus vidéo. Pour un ancien MP3 importé sans pochette, une URL YouTube individuelle reconnue dans les métadonnées peut fournir la vignette publique, conservée en cache. Pour un nouveau MP3 ou M4A YouTube, tenter l’intégration de la pochette dans le fichier de travail avant sa publication. Respecter la préférence réseau et préserver les fichiers déjà présents sur le téléphone.

**Lecture locale et arrière-plan.** Media3 partage la session entre lecteur, mini-lecteur et commandes système. Dans la file, déplacer jusqu’à la ligne de relâchement. Préserver poignée, retrait, accessibilité, défilement au bord et position en cours. Le déplacement manuel désactive le mode aléatoire. Respecter les choix de plein écran et de rotation. La vidéo rejoint à l’écran la position atteinte pendant le verrouillage. La fermeture explicite arrête la lecture.

**TV et automobile.** Depuis Android, Google Cast diffuse un média compatible à la position choisie. Éviter toute double lecture. Limiter l’accès au média et aux sous-titres choisis. La commande depuis le téléphone d’un envoi direct PC → TV demande un accord distinct. Un arrêt volontaire reste silencieux. Signaler une coupure une seule fois, sans rejouer l’alerte au changement de titre. Révoquer les partages à l’arrêt. Le service local Cast peut employer HTTP sur réseau privé. Voir le [guide Cast](docs/cast.md). Le catalogue automobile expérimental limite les résultats aux favoris, playlists et reprises audio locaux. Autoriser la connexion initiale du navigateur système puis vérifier le demandeur réel avant de communiquer un titre.

**Réglages et maintenance.** L’utilisateur choisit ses préférences de transfert et peut vérifier yt-dlp à la demande. Le contrôle automatique se fait à l’ouverture si nécessaire et par une tâche quotidienne qu’Android peut différer. Vérifier la signature de la liste des empreintes, l’archive et la version avant activation. Préserver le retour au moteur intégré. Les mises à jour de Kava, Python, FFmpeg, FFprobe et QuickJS passent par un nouvel APK signé. Android ne propose pas l’outil Windows de conversion de fichiers locaux.

### Repères techniques Android

Le module `android/` utilise Kotlin, Jetpack Compose, Room et Media3. Il se construit indépendamment de Tauri. Les chemins courts ci-dessous sont relatifs à `android/app/src/main/java/com/kava/mobile/`.

| Zone | Fichiers à examiner |
| --- | --- |
| Démarrage et navigation | `MainActivity.kt`, `Kava.kt`, `MobileApp.kt`, `KavaModel.kt`, `android/app/src/main/AndroidManifest.xml` |
| Liens et transferts | `Links.kt`, `Downloads.kt`, `DownloadSheet.kt`, `MediaPlan.kt`, `PlaylistDownload.kt`, `Engine.kt`, `Transfers.kt`, `TransferService.kt`, `InstagramActivity.kt`, `InstagramSession.kt` |
| Lecture progressive et locale | `StreamPlan.kt`, `StreamSources.kt`, `StreamCache.kt`, `Streams.kt`, `Player.kt`, `PlaybackService.kt` |
| Bibliothèque et stockage | `Library.kt`, `LibraryIndex.kt`, `AlphabetNavigation.kt`, `MediaMenu.kt`, `RestoreFolders.kt`, `KavaFolders.kt`, `FolderMoves.kt`, `MediaFiles.kt`, `AudioArtwork.kt`, `ArtworkSharing.kt`, `Catalog.kt` et schémas Room sous `android/app/schemas/` |
| Playlists et sauvegardes | `Playlists.kt`, `PlaylistBrowser.kt`, `PlaylistIndex.kt`, `PlaylistTools.kt`, `PlaylistAdd.kt`, `TrackSelection.kt`, `PlaylistOrder.kt`, `PlaylistDrag.kt`, `LibraryArchive.kt`, `LibraryBackups.kt`, `ArchiveCatalog.kt`, `BackupSheet.kt` |
| Échanges, TV et voiture | `Nearby*.kt` dont `NearbyLibrary.kt`, `NearbyArtworkCache.kt`, `NearbyCatalogReader.kt`, `NearbyWebStream.kt` et `NearbyPhoneSession.kt`, `Cast*.kt`, `CarCatalog.kt`, `CarSession.kt`, `OnlineLibrary.kt` et le service de lecture. Les données de liaison ne font pas partie des sauvegardes. |
| Réglages et moteur | `Settings.kt`, `EngineUpdates.kt`, `EngineRelease.kt`, `android/app/build.gradle`, `android/app/resources.gradle` |

## Vérifications avant livraison

Travailler depuis la racine du dépôt. Préserver les modifications préexistantes. Utiliser un profil et des médias de test pour les suppressions, les migrations et les mises à niveau. Garder les fichiers intermédiaires dans un répertoire ignoré vérifié ou dans le dossier temporaire du système.

### Windows

Sous Windows x64, utiliser Node.js compatible avec `package.json`, npm, Rust stable, les outils C++ de Visual Studio et WebView2. Installer les dépendances avec `npm.cmd ci` si nécessaire. Préparer les outils avec `npm.cmd run runtime:windows`.

```powershell
npm.cmd run lint
npm.cmd test
npm.cmd run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm.cmd run test:browser
npm.cmd run test:languages
cargo build --locked --manifest-path src-tauri/Cargo.toml
npm.cmd run test:desktop
npm.cmd run test:chrome
npm.cmd run test:cast
npm.cmd run tauri -- dev
```

- Cibler aussi les scripts npm `test:library`, `test:audio`, `test:video`, `test:download`, `test:languages` ou `test:platforms:offline` selon la modification. Rejouer le parcours avec Playwright, contrôler visuellement les états et les interactions, puis valider le comportement natif sous Tauri. Pour la reprise du partage, `node scripts/windows-autostart.mjs` vérifie les relances sur la boucle locale avec un client authentifié. Pour le streaming, `node scripts/phone-streaming-ui.mjs` contrôle le mode automatique, les sélections, les filtres et les miniatures sur trois largeurs. Attendre l’affichage des lignes virtualisées avant d’en vérifier les titres. Un pont simulé ne valide ni mpv ni le cadre Windows.
- Pour la fenêtre, le mini-lecteur ou les performances de la bibliothèque, vérifier l’ouverture maximisée, la première restauration puis maximisation, le plein écran et le retour du mode compact. Tester déplacement, bords, coins, boutons natifs, chargement à froid, défilement rapide et deux allers-retours Téléchargements ↔ Bibliothèque.
- Si la liste apparaît vide, contrôler la hauteur de la zone Virtuoso, puis l’index enregistré et la réanalyse des dossiers. Si une suppression bloque, rechercher une lecture disque synchrone ou une réanalyse inutile. En cas d’échec de lancement, vérifier le port `1420` et les dépendances Windows avant de relancer.

### Android

Utiliser PowerShell 7, JDK 17, SDK Android 36 et Build Tools 35.0.0. Les deux dernières commandes nécessitent un environnement Android de test. Pour le script Node, configurer `ANDROID_HOME` et `ANDROID_SERIAL`, installer l’APK sur un émulateur dédié et suivre le [guide Android](docs/android.md).

```powershell
.\android\gradlew.bat -p android :app:testDebugUnitTest :app:lintDebug
.\android\gradlew.bat -p android :app:connectedDebugAndroidTest
node scripts/android-smoke.mjs
```

- Pour la lecture, la conversion et l’import, voir les [bancs mobiles](android/qa/README.md). Pour la liaison, suivre le [guide de test](docs/appareils.md#vérifier-la-liaison-en-développement). Utiliser `scripts/nearby-interop.ps1` avec `-CaptureInterface`, puis séparément `-Chrome` et `-Cast`. Sur le profil jetable `KavaNearbyQA52`, `node scripts/phone-streaming-native.mjs` vérifie les fichiers et liens dans les deux sens, les exclusions, les retraits et le cache. Ajouter `--https` pour lire la vidéo de démonstration sur Internet. Pour l’APK universel signé, `scripts/nearby-camera.ps1` utilise une caméra virtuelle. Les options `-Desktop`, `-Streaming` et `-UpgradeWebStreaming` ajoutent respectivement l’envoi, la lecture et la reconnexion après mise à jour. Voir aussi le [guide Cast](docs/cast.md).
- Tester selon le périmètre le partage, la sélection, la perte de réseau, la reprise, la finalisation MediaStore, les droits d’accès et l’import. Pour la lecture, vérifier aussi la réduction, la rotation, le verrouillage, les commandes système et la conservation hors connexion.
- Vérifier les migrations sur une installation existante sans effacer ses données. Distinguer les tests unitaires, l’émulateur et le téléphone physique. Ne jamais présenter un essai sur émulateur comme un essai sur téléphone.

### Bilan à remettre à l’utilisateur

Indiquer pour **chaque plateforme** les changements réalisés ou la raison de l’absence de modification, les tests réussis, les échecs et les contrôles non exécutés. Confirmer l’actualisation de ce document. Distinguer sources locales, compilation, installation de test, commit, envoi Git et publication GitHub. Signaler précisément tout blocage.

## Publication GitHub après approbation

**Destination unique** — [PierreTrehet/Kava · Releases](https://github.com/PierreTrehet/Kava/releases). Joindre les binaires à une version GitHub. Ne pas les ajouter à l’historique Git. La publication des installateurs et des APK est une étape distincte du commit, de l’envoi de la branche et de la copie locale de `Kava.exe`.

### 1. Préparer les deux éditions localement

- Vérifier le dépôt distant, les tags, les versions déjà diffusées et les changements à livrer. Préparer une version commune `vX.Y.Z` pour une livraison conjointe. Aligner les versions Windows dans `package.json`, `src-tauri/Cargo.toml` et `src-tauri/tauri.conf.json` ainsi que les fichiers de verrouillage. Sur Android, régler `versionName` et augmenter `versionCode` par rapport aux APK déjà distribués, y compris en privé. Conserver les identifiants `com.kava.desktop` et `com.kava.mobile`.
- Contrôler que les sources, nouveaux fichiers, schémas, tests et scripts nécessaires font partie de la révision à livrer. Exclure les travaux sans rapport, les données personnelles et les secrets. Ne pas publier d’anciens paquets présents dans un dossier de sortie.
- Construire les installateurs avec `npm.cmd run build:windows-installer` ou `npm.cmd run build:windows-signed` pour exiger la signature de mise à jour Tauri. Vérifier les résultats sous `src-tauri/target/release/bundle/` ou le répertoire Cargo configuré. Une signature de mise à jour Tauri est distincte d’Authenticode. Décrire les signatures réellement disponibles.
- Construire les APK avec `pwsh -File .\scripts\build-android.ps1`. Vérifier au préalable la présence de la clé de diffusion existante hors dépôt. Le script peut créer une clé sur un poste neuf. Ne jamais remplacer la clé d’une application déjà distribuée. Comparer le certificat des deux APK à celui de la version antérieure et tester la mise à niveau. Ne jamais envoyer le keystore, les mots de passe, les clés privées ou les fichiers DPAPI.

### 2. Vérifier le contenu et obtenir l’accord

| Fichiers de la livraison habituelle | Contrôle |
| --- | --- |
| `Kava_X.Y.Z_x64-setup.exe` et `Kava_X.Y.Z_x64_fr-FR.msi` | Installer et démarrer Kava sur Windows x64. Contrôler la version et les outils embarqués. |
| `Kava_X.Y.Z_x64-setup.exe.sig` | Joindre à la même version si l’installateur est signé pour la mise à jour Tauri. Vérifier le nom et la version couverts. |
| `Kava-X.Y.Z-arm64-v8a.apk` et `Kava-X.Y.Z-universal.apk` | Prendre les APK de diffusion signés dans `output/android/`. Le premier cible ARM64. Le second couvre aussi ARM 32 bits et x86-64. |
| `Kava-Chrome-X.Y.Z.zip` | Inclure le panneau de la version concernée, vérifié avec `npm.cmd run test:chrome`. Préserver son identifiant et les instructions d’installation. |
| `SHA256SUMS.txt` | Calculer un manifeste commun de tous les fichiers distribués, Windows, Android et Chrome, sans inclure le manifeste lui-même. Le fichier généré par le script Android ne couvre que les APK. |

Présenter les changements, les résultats et les éventuelles limites avant publication. L’accord doit porter sur la livraison concernée. L’implémentation, la réussite des tests ou le silence de l’utilisateur ne valent pas approbation. Si l’accord est déjà donné pour cette livraison, poursuivre directement. Si un paquet attendu manque, signaler le blocage et éviter une publication partielle non approuvée.

### 3. Publier et vérifier sans délai après l’accord

1. Rattacher le tag à la révision approuvée. Créer la version sur GitHub avec des notes distinctes Windows et Android, les instructions de mise à niveau, les limites et les liens utiles. Joindre les fichiers contrôlés, vérifier leur présence puis rendre la version disponible. Préserver les versions antérieures.
2. **Protéger la mise à jour Windows.** `src-tauri/src/runtime.rs` consulte `releases/latest` et attend le nom exact de l’EXE correspondant au tag ainsi qu’une empreinte SHA-256 fournie par GitHub. Si une livraison est expressément limitée à Android, ne pas la désigner comme dernière version stable Windows. Vérifier que `releases/latest` continue de pointer vers une version Windows utilisable.
3. Ouvrir la page publiée, vérifier le tag, la révision, la disponibilité et les noms des pièces jointes. Comparer leurs empreintes distantes aux valeurs locales, en retéléchargeant les fichiers si nécessaire. Vérifier les liens de téléchargement dans les README et les guides concernés.
4. Actualiser le dernier relevé de ce fichier et transmettre à l’utilisateur le lien de la version et les liens directs des installateurs et APK. En cas d’échec, préciser ce qui est en ligne et ce qui reste à publier. Ne déclarer la livraison terminée qu’après vérification.

Pour les procédures détaillées, consulter les guides [Windows](docs/windows-packaging.md), [Android](docs/android.md), [Chrome](docs/chrome.md), [architecture PC](docs/architecture.md) et [plateformes](docs/plateformes.md).
