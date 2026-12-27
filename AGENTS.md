# Kava — Instructions du projet

Kava permet de télécharger, classer et lire des fichiers audio et vidéo sur **PC Windows x64** et **mobile Android uniquement**. Le dépôt contient deux applications distinctes. Chaque appareil conserve ses propres médias, playlists, favoris, réglages et positions de lecture. Il n’existe ni compte Kava ni synchronisation entre appareils.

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

| Champ | État au 27 décembre 2026 |
| --- | --- |
| Intervention | Livraison commune Windows et Android 0.4.11 et extension Chrome 1.1.1. L’extracteur de stories Instagram est commun aux deux applications. |
| Windows | Kava x64, lecteur réduit, file audio et vidéo, index des artistes et recherche de playlists. Le panneau Chrome permet le démarrage en arrière-plan, la sélection par titre, les miniatures et le choix de qualité. |
| Android | 0.4.11, `versionCode 14`, Room 4. Partage des stories et collections « À la une », connexion Instagram locale, contrôle du son du MP4, cadrage vidéo et déplacement des titres dans la file tactile. Le connecteur Chrome est réservé à Windows. |
| Vérification | Lint, compilations, 44 tests JavaScript, 98 Rust (14 optionnels non exécutés), 8 de l’extracteur. Playwright, 130 vues traduites et bibliothèque de 5 000 titres. Panneau du ZIP Chrome de 320 à 600 px avec moteur simulé. EXE extrait et installation administrative du MSI, démarrage avec `--version`, origine Chrome, mpv et transferts locaux vérifiés sans modifier le profil personnel. Android, 49 tests unitaires, instrumentation, lecture progressive et mises à jour sur émulateurs Android 10 et 16 avec 36 fichiers intacts. Aucun essai sur téléphone physique ou compte Instagram réel. |
| Livraison | [v0.4.11](https://github.com/PierreTrehet/Kava/releases/tag/v0.4.11) publiée et vérifiée sur [la révision 6513da4](https://github.com/PierreTrehet/Kava/commit/6513da48370c571f7f3bbf26aa6b0294fe48d8da). Windows 0.4.11 x64 (EXE et MSI non signés), Android 0.4.11 (APK ARM64 et universel signés avec le certificat précédent) et Chrome 1.1.1 (ZIP). Six liens publics et empreintes vérifiés, y compris le manifeste commun. `releases/latest` désigne cette version et fournit l’empreinte de l’EXE. |

## Ce que les deux applications permettent

Les repères ci-dessous décrivent les sources du dépôt. Le dernier relevé précise les versions livrées et les vérifications effectuées.

- **Analyser un lien.** Coller une URL HTTP ou HTTPS déclenche l’analyse. Kava identifie le média ou la collection et propose les formats fournis par yt-dlp. L’utilisateur choisit avant de lancer le transfert. Pour une vidéo YouTube individuelle, les paramètres de radio automatique ne doivent pas transformer le choix en playlist.
- **Stories Instagram.** Analyser la story partagée seule ou les vidéos du compte via « Toutes les stories vidéo disponibles ». Un lien « À la une » vise sa propre collection. Exclure les photos et conserver les identifiants choisis même si la liste change. Pour les stories en cours, `shared/kava_stories.py` lit la page du compte connecté. Réserver les lignes désactivées de musique ajoutée ou d’audio indisponible à l’aperçu. Proposer « Télécharger en MP4 » par défaut. Conserver le son intégré ou assembler les pistes d’origine dans un MP4 par vidéo, y compris après lecture progressive. Vérifier le signal audio avec FFmpeg avant validation. Ne jamais ajouter de son de remplacement. Voir [le guide des plateformes](docs/plateformes.md).
- **Session Instagram.** Proposer la connexion depuis une erreur d’accès ou Réglages → Comptes connectés. Réessayer le lien après connexion et réutiliser la session locale tant qu’elle est valide. Permettre sa suppression. Réserver les fichiers de session temporaires aux liens Instagram reconnus et les effacer après usage et au démarrage. Ne jamais journaliser les données de session.
- **Choisir quoi enregistrer.** Sélectionner audio ou vidéo, une qualité simple ou les pistes proposées en mode expert. Sélectionner certains titres d’une playlist ou saisir jusqu’à 50 liens indépendants. Préserver la détection des doublons et les choix de destination.
- **Télécharger une playlist.** Un lien de collection crée par défaut une playlist pour les titres sélectionnés. Reconnaître la source même après renommage et laisser intacte une liste personnelle homonyme. Ne pas regrouper automatiquement des liens indépendants.
- **Gérer les transferts.** Suivre la progression, mettre en pause, reprendre, annuler ou relancer après erreur. La poursuite au même octet dépend de la source. Distinguer téléchargement, assemblage, enregistrement final et disponibilité en bibliothèque. Un fichier temporaire ou une progression à 100 % ne suffit pas à établir la réussite.
- **Organiser la bibliothèque.** Parcourir les médias en liste ou en mosaïque, rechercher plusieurs mots, trier et filtrer par type, favori, source, format, dossier ou playlist. Distinguer le classement dans une playlist, le déplacement physique, le retrait de l’index et la suppression du fichier.
- **Retrouver une playlist.** Les filtres Audio, Vidéos et Mixtes sont exclusifs. Toutes inclut les listes vides. Chercher par nom, titre, artiste ou fichier sans tenir compte des accents. Ouvrir le morceau trouvé sans démarrer la lecture. Conserver le tri, les filtres et la position au retour. Les épingles précèdent les tris par modification, nom, nombre de titres et durée. L’index A–Z vise les initiales non épinglées à partir de dix résultats en tri par nom.
- **Lire une playlist.** Lancer les médias disponibles dans l’ordre des résultats visibles. Un filtre audio ou vidéo limite la nouvelle file. Indiquer la position dans le lecteur et permettre le retour au titre en cours ou en pause.
- **Lire les médias.** Passer de l’audio à la vidéo, utiliser la répétition ou le mode aléatoire et reprendre une vidéo ou un enregistrement audio long. Déplacer un titre dans la file sans relancer la lecture ni modifier la playlist d’origine. Respecter l’ordre manuel lors du retour au lecteur. Pour la vidéo, écarter deux doigts remplit l’écran en rognant les bords si nécessaire. Les rapprocher rétablit le cadrage intégral. Une file de lecture et une file de transferts ont des commandes et des états indépendants.

Une URL reconnue peut rester inaccessible selon le contenu, ses droits, la région, le réseau ou les exigences de connexion. Ne pas promettre une prise en charge à partir du seul catalogue. Utiliser des médias autorisés pour les tests. Ne pas importer de cookies depuis un navigateur externe.

## PC Windows

### Parcours et comportements à préserver

**Navigation.** La fenêtre principale s’ouvre maximisée. Le panneau latéral est réductible et redimensionnable. Les vues principales sont Téléchargements, Bibliothèque et Réglages. Après sa première visite, la bibliothèque reste montée pendant la navigation afin de conserver filtres, sélection et défilement.

**Téléchargements.** Le mode expert permet de choisir une vidéo directe, des pistes séparées ou une vidéo muette hors stories Instagram quand la source le permet. La file persistante présente l’historique, les détails, les erreurs et les actions individuelles ou groupées. Le moteur Rust pilote yt-dlp et FFmpeg. Il contrôle les sorties et évite d’écraser les fichiers existants. Pour une playlist, classer les fichiers définitifs après vérification de toute la sélection. Le transfert parent ne représente pas un titre. La vue des plateformes distingue reconnaissance du lien, incidents signalés et essais réels sur des exemples publics.

**Chrome.** Activer le panneau sur l’onglet choisi. Si nécessaire, lancer la copie enregistrée en arrière-plan avec une icône près de l’horloge. « Kava connecté », l’icône et le raccourci rejoignent la même file. Dans ce mode, la croix masque la fenêtre et « Quitter Kava » arrête le moteur. Conserver la fermeture habituelle d’un lancement classique. Afficher les miniatures disponibles et proposer les résolutions de chaque vidéo ou le débit MP3 par lot et par titre. Dans la visionneuse Instagram, limiter la recherche à la story ou à la collection ouverte. « Actualiser » suit le changement de collection. Garder les adresses des aperçus privés du moteur dans Kava. « Parcourir le fil » conserve les publications malgré le défilement. Distinguer les éléments d’un même post et les doublons. Envoyer jusqu’à 50 titres par lot après sélection explicite. Chaque titre crée un transfert indépendant, y compris dans une collection de stories. Conserver l’identifiant de l’extension, l’origine Native Messaging autorisée et l’absence d’import de cookies. Voir [le guide Chrome](docs/chrome.md), `chrome/`, `src-tauri/src/chrome.rs`, `src-tauri/src/chrome/`, `scripts/connect-chrome.ps1` et `scripts/chrome-smoke.mjs`.

**Bibliothèque.** L’affichage initial lit l’index SQLite et les téléchargements enregistrés. Le parcours des dossiers se fait ensuite en arrière-plan. Les listes virtualisées utilisent des vignettes statiques. Conserver la sélection multiple, les menus contextuels et l’index A–Z sur le bord droit en tri par artiste, en liste comme en mosaïque. Ctrl+F cible la recherche de la vue affichée. Les épingles sont propres au profil Windows et l’affectation des médias à une playlist reste exclusive. Le retrait d’un dossier conserve ses fichiers. La suppression physique des médias demande confirmation et passe par la Corbeille Windows.

**Lecture.** L’audio utilise mpv avec repli sur le lecteur HTML. La vidéo s’ouvre dans Kava via WebView2. FFmpeg peut adapter un fichier incompatible pendant la lecture sans modifier l’original. Selon les pistes et le système, le lecteur propose sélection audio, sous-titres, vitesse, plein écran et image dans l’image. Utiliser le bouton du lecteur ou la touche Z pour alterner entre les deux cadrages. Dans la file de lecture, déplacer les titres à venir par leur poignée ou avec Alt + haut ou Alt + bas sur le titre ciblé au clavier.

- En changeant de page, la vidéo continue dans le **lecteur réduit de la barre inférieure**. Garder le média réel, sa position, son état de pause et la même file audio/vidéo. Rouvrir la vidéo sans la redémarrer. Tester Suivant et Précédent dans les deux sens entre audio et vidéo.
- Le **mini-lecteur compact Windows** transforme la fenêtre Tauri existante pour l’audio. Conserver le fond vert sans coins blancs, le déplacement par le centre non interactif, le redimensionnement horizontal par les bords et le retour à une fenêtre standard avec commandes Windows actives. L’image dans l’image vidéo est un mode distinct.

**Conversion locale.** Choisir un fichier, inspecter ses pistes avec FFprobe, extraire l’audio, réencoder en MP4, MKV ou WebM ou changer de conteneur sans réencodage si les pistes le permettent. La file FFmpeg conserve l’historique et protège le fichier source. L’annulation est disponible. La pause et la reprise des conversions ne sont pas prises en charge.

**Réglages et maintenance.** Les préférences couvrent notamment les dossiers, la qualité, la langue et les mises à jour. Les diagnostics indiquent l’état des outils. Kava vérifie séparément yt-dlp, FFmpeg avec FFprobe, mpv et l’application. L’installation automatique de Kava dépend d’une installation NSIS compatible et d’une signature Tauri valide. Préserver le parcours manuel. Les commandes historiques de licence ne constituent pas un service commercial opérationnel.

### Repères techniques Windows

Commencer par `src/App.tsx` et les commandes enregistrées dans `src-tauri/src/main.rs`. Le client React, TypeScript, Vite et Zustand communique avec Rust via Tauri 2. Vérifier les imports avant de modifier `src/features/` ou l’ancien `LibraryPlayerPane.tsx`.

| Zone | Fichiers à examiner |
| --- | --- |
| Téléchargements | `src/pages/Downloads/`, `src/store/queueStore.ts`, `src/lib/ipc.ts`, `src-tauri/src/commands/mod.rs`, `src-tauri/src/media/`, `src-tauri/src/worker.rs`, `src-tauri/src/instagram.rs`, `src/components/InstagramAccount.tsx` |
| Bibliothèque et données | `src/pages/Library/`, `src/store/libraryNavigation.ts`, `src/store/libraryStore.ts`, `src-tauri/src/db.rs`, `src-tauri/src/state.rs`. Le travail local sur les playlists utilise aussi `src/lib/playlistIndex.ts`. Base SQLite `kava.db`, index `library_cache`. Préserver les sauvegardes et migrations. |
| Lecture et fenêtre | `src/components/player/`, `src/store/playerStore.ts`, `src/store/videoStore.ts`, `src/lib/audioPlayback.ts`, `src/hooks/useMiniPlayer.ts`, `src/lib/tauri.ts`, `src-tauri/src/player.rs`, `src-tauri/src/video.rs` |
| Conversion et maintenance | `src/components/conversion/`, `src-tauri/src/conversion.rs`, `src-tauri/src/conversion_plan.rs`, `src/pages/Settings/`, `src-tauri/src/runtime.rs`, `src-tauri/src/runtime/` |

## Mobile Android

### Parcours et comportements à préserver

**Navigation et partage.** L’application Android 10 ou ultérieur présente quatre rubriques en français, Transferts, Bibliothèque, Playlists et Réglages. Elle accepte le collage et **Partager → Kava** depuis une autre application. Le bouton Retour réduit le lecteur ouvert ou remonte dans la navigation. Respecter les zones système, le clavier et l’orientation.

**Transferts.** Pour un titre individuel, choisir la vidéo ou l’audio MP3/M4A, la qualité et, selon le média, les pistes disponibles. Les playlists et podcasts se chargent par pages de 100 éléments. Un sous-dossier et une playlist peuvent être choisis avant le lancement. Le service de transfert continue en arrière-plan et peut afficher une notification. Après un arrêt forcé, l’utilisateur peut relancer les tâches interrompues. L’option « Réseaux non facturés uniquement » limite les transferts et les mises à jour du moteur, tout en laissant l’analyse possible.

**Lecture avant la fin du transfert.** Pour un lien individuel offrant un flux HTTPS direct compatible avec les requêtes par plages d’octets, distinguer trois actions.

| Action | Comportement attendu |
| --- | --- |
| Regarder ou écouter | Démarrer après mise en mémoire tampon. Le cache est temporaire. « Conserver hors connexion » permet de sauvegarder ensuite le titre. |
| Regarder ou écouter et télécharger | Lire et enregistrer en parallèle en réutilisant les données du cache. Mettre la lecture en pause ou fermer le lecteur laisse le transfert avancer. |
| Télécharger | Enregistrer sans lancer la lecture. Ce parcours reste disponible pour les lots, playlists et formats incompatibles avec la lecture progressive. |

La position de lecture, les données en mémoire tampon et l’avancement du transfert sont trois indicateurs distincts. Le cache temporaire de lecture seule est limité à environ 96 Mio par piste. Des pistes audio et vidéo séparées peuvent être lues ensemble puis assemblées par FFmpeg. Le format audio choisi s’applique au fichier final. Pour arrêter toute consommation par le média, fermer le lecteur et suspendre le transfert associé.

**Navigation alphabétique.** Dans le code local, les tris Titre et Artiste regroupent les résultats filtrés par initiale en liste et en mosaïque. Quand plusieurs sections existent, un sélecteur et un index tactile à droite permettent de sauter à une lettre. La section `#` regroupe les autres initiales. Vérifier les gestes et l’arrivée sur le bon groupe sur Android.

**Bibliothèque et fichiers.** MediaStore publie les fichiers terminés dans `Music/Kava/` et `Movies/Kava/`. « Retrouver mes médias » dans Bibliothèque et Réglages permet d’autoriser chaque dossier du stockage interne. Au démarrage, actualiser les deux arborescences autorisées sans dupliquer les téléchargements déjà enregistrés ni remplacer les favoris et les positions de lecture. Les autres dossiers liés s’actualisent à la demande. Dissocier un dossier conserve les fichiers. « Supprimer le fichier » efface aussi l’original d’un import après confirmation. Si la suppression échoue, garder le titre.

**Sélection et playlists.** L’ajout masque et dénombre les titres déjà présents. Maintenir la sélection pendant les recherches et valider en bas, hors des barres système et du clavier. L’appui long permet la sélection multiple en liste, en mosaïque et dans une playlist. « Dossier » déplace les fichiers dans un vrai sous-dossier de chaque racine, selon leur type et les droits accordés. « Playlist » laisse les fichiers en place. Dans une playlist, classer les pistes numérotées par métadonnées puis par préfixe du titre ou du fichier. Le déplacement par glisser ou par flèches exige la liste complète et donne priorité à l’ordre manuel. Le menu permet de rétablir le tri numérique. Pour les collections téléchargées, conserver les positions de la source et le choix explicite de destination.

**Sauvegarde et réinstallation.** Conserver les données Room pendant une mise à jour. Par défaut, enregistrer dans `Download/Kava/` les playlists, leur ordre, leurs épingles, leurs dates de modification connues, les dossiers liés et le sous-dossier de destination. Les anciennes listes sans date restent classées par nom après les modifications datées. Préserver les copies manuelles et celles des anciennes installations. Après désinstallation, choisir une sauvegarde dans Playlists puis relier les dossiers. Garder les références non résolues en attente. Le fichier JSON ne contient ni les médias, ni les favoris, ni les positions de lecture. Voir [le guide Android](docs/android.md).

**Vignettes.** Privilégier les images locales et les aperçus vidéo. Pour un ancien MP3 importé sans pochette, une URL YouTube individuelle reconnue dans les métadonnées peut fournir la vignette publique, conservée en cache. Pour un nouveau MP3 ou M4A YouTube, tenter l’intégration de la pochette dans le fichier de travail avant sa publication. Respecter la préférence réseau et préserver les fichiers déjà présents sur le téléphone.

**Lecture locale et arrière-plan.** Media3 et ExoPlayer partagent la session entre le lecteur complet, le mini-lecteur et les commandes système. Dans la file de lecture, maintenir un titre et le faire glisser jusqu’à la ligne où le doigt se relève. Conserver la poignée, la croix de retrait, les actions d’accessibilité, le défilement au bord et la position en cours. Un déplacement manuel désactive le mode aléatoire. La vidéo ouverte passe automatiquement en plein écran en paysage et revient au lecteur en portrait. Respecter une sortie manuelle et la rotation système. Préserver la vitesse. Le son doit continuer écran verrouillé, y compris celui d’une vidéo. Au retour, l’image rejoint la position atteinte. Fermer explicitement le lecteur arrête la lecture. La reprise concerne les vidéos et les pistes audio d’au moins dix minutes.

**Réglages et maintenance.** L’utilisateur choisit ses préférences de transfert et peut vérifier yt-dlp à la demande. Le contrôle automatique se fait à l’ouverture si nécessaire et par une tâche quotidienne qu’Android peut différer. Vérifier la signature de la liste des empreintes, l’archive et la version avant activation. Préserver le retour au moteur intégré. Les mises à jour de Kava, Python, FFmpeg, FFprobe et QuickJS passent par un nouvel APK signé. Android ne propose pas l’outil Windows de conversion de fichiers locaux.

### Repères techniques Android

Le module `android/` utilise Kotlin, Jetpack Compose, Room et Media3. Il se construit indépendamment de Tauri. Les chemins courts ci-dessous sont relatifs à `android/app/src/main/java/com/kava/mobile/`.

| Zone | Fichiers à examiner |
| --- | --- |
| Démarrage et navigation | `MainActivity.kt`, `Kava.kt`, `MobileApp.kt`, `KavaModel.kt`, `android/app/src/main/AndroidManifest.xml` |
| Liens et transferts | `Links.kt`, `Downloads.kt`, `DownloadSheet.kt`, `MediaPlan.kt`, `PlaylistDownload.kt`, `Engine.kt`, `Transfers.kt`, `TransferService.kt`, `InstagramActivity.kt`, `InstagramSession.kt` |
| Lecture progressive et locale | `StreamPlan.kt`, `StreamSources.kt`, `StreamCache.kt`, `Streams.kt`, `Player.kt`, `PlaybackService.kt` |
| Bibliothèque et stockage | `Library.kt`, `LibraryIndex.kt`, `AlphabetNavigation.kt`, `MediaMenu.kt`, `RestoreFolders.kt`, `KavaFolders.kt`, `FolderMoves.kt`, `MediaFiles.kt`, `AudioArtwork.kt`, `Catalog.kt` et schémas Room sous `android/app/schemas/` |
| Playlists et sauvegardes | `Playlists.kt`, `PlaylistBrowser.kt`, `PlaylistIndex.kt`, `PlaylistTools.kt`, `PlaylistAdd.kt`, `TrackSelection.kt`, `PlaylistOrder.kt`, `PlaylistDrag.kt`, `LibraryArchive.kt`, `LibraryBackups.kt`, `ArchiveCatalog.kt`, `BackupSheet.kt` |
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
npm.cmd run tauri -- dev
```

- Cibler aussi les scripts npm `test:library`, `test:audio`, `test:video`, `test:download`, `test:languages` ou `test:platforms:offline` selon la modification. Rejouer le parcours avec Playwright, contrôler visuellement les états et les interactions, puis valider le comportement natif sous Tauri. Un pont simulé ne valide ni mpv ni le cadre Windows.
- Pour la fenêtre, le mini-lecteur ou les performances de la bibliothèque, vérifier l’ouverture maximisée, la première restauration puis maximisation, le plein écran et le retour du mode compact. Tester déplacement, bords, coins, boutons natifs, chargement à froid, défilement rapide et deux allers-retours Téléchargements ↔ Bibliothèque.
- Si la liste apparaît vide, contrôler la hauteur de la zone Virtuoso, puis l’index enregistré et la réanalyse des dossiers. Si une suppression bloque, rechercher une lecture disque synchrone ou une réanalyse inutile. En cas d’échec de lancement, vérifier le port `1420` et les dépendances Windows avant de relancer.

### Android

Utiliser PowerShell 7, JDK 17, SDK Android 36 et Build Tools 35.0.0. Les deux dernières commandes nécessitent un environnement Android de test. Pour le script Node, configurer `ANDROID_HOME` et `ANDROID_SERIAL`, installer l’APK sur un émulateur dédié et suivre le [guide Android](docs/android.md).

```powershell
.\android\gradlew.bat -p android :app:testDebugUnitTest :app:lintDebug
.\android\gradlew.bat -p android :app:connectedDebugAndroidTest
node scripts/android-smoke.mjs
```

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
| `SHA256SUMS.txt` | Calculer un manifeste commun de tous les fichiers distribués, Windows et Android, sans inclure le manifeste lui-même. Le fichier généré par le script Android ne couvre que les APK. |

Présenter les changements, les résultats et les éventuelles limites avant publication. L’accord doit porter sur la livraison concernée. L’implémentation, la réussite des tests ou le silence de l’utilisateur ne valent pas approbation. Si l’accord est déjà donné pour cette livraison, poursuivre directement. Si un paquet attendu manque, signaler le blocage et éviter une publication partielle non approuvée.

### 3. Publier et vérifier sans délai après l’accord

1. Rattacher le tag à la révision approuvée. Créer la version sur GitHub avec des notes distinctes Windows et Android, les instructions de mise à niveau, les limites et les liens utiles. Joindre les fichiers contrôlés, vérifier leur présence puis rendre la version disponible. Préserver les versions antérieures.
2. **Protéger la mise à jour Windows.** `src-tauri/src/runtime.rs` consulte `releases/latest` et attend le nom exact de l’EXE correspondant au tag ainsi qu’une empreinte SHA-256 fournie par GitHub. Si une livraison est expressément limitée à Android, ne pas la désigner comme dernière version stable Windows. Vérifier que `releases/latest` continue de pointer vers une version Windows utilisable.
3. Ouvrir la page publiée, vérifier le tag, la révision, la disponibilité et les noms des pièces jointes. Comparer leurs empreintes distantes aux valeurs locales, en retéléchargeant les fichiers si nécessaire. Vérifier les liens de téléchargement dans les README et les guides concernés.
4. Actualiser le dernier relevé de ce fichier et transmettre à l’utilisateur le lien de la version et les liens directs des installateurs et APK. En cas d’échec, préciser ce qui est en ligne et ce qui reste à publier. Ne déclarer la livraison terminée qu’après vérification.

Pour les procédures détaillées, consulter les guides [Windows](docs/windows-packaging.md), [Android](docs/android.md), [Chrome](docs/chrome.md), [architecture PC](docs/architecture.md) et [plateformes](docs/plateformes.md).
