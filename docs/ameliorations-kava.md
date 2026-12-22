# Kava 0.2.0 · Changements et validation

## Ce qui change pour l’utilisateur

**Téléchargements.** La file distingue les erreurs des succès. Un échec fournit une action adaptée au problème, comme relancer une analyse ou vérifier les outils. Les commandes groupées, la recherche et l’ajout de liens dédupliqués s’appliquent aussi aux longues files. La limite de téléchargements simultanés se règle de un à quatre.

**État des plateformes.** Le catalogue consultable depuis Téléchargements affiche les services les plus courants, puis les autres sources. Le bouton de vérification lance yt-dlp sur tout le catalogue. Les compteurs séparent les services sans incident signalé, les alertes partielles et les indisponibilités. Un filtre indépendant rassemble les essais réussis sur cet appareil. Le même [diagnostic](plateformes.md) accompagne le collage d’un lien, y compris dans un lot. La ligne ouvre les détails du transfert et les trois points affichent les actions adaptées à son état.

**Mode expert.** Les MP4 directs dont le codec audio n’est pas renseigné et les flux vidéo avec piste audio séparée peuvent être sélectionnés. Lorsque plusieurs pistes sont proposées, Kava suggère une piste compatible et permet de la changer. Les sources muettes restent accessibles avec un avertissement. Les essais sur serveur local ont produit un MP4 direct, un MP4 avec son assemblé et un MP4 sans son.

**Navigation.** L’interface utilise le logo SVG original, la feuille de Kava, le vert forêt, le fond crème et l’hibiscus. Le panneau conserve le dernier mode et sa largeur. Il se réduit avec le bouton du logo ou `Ctrl+B`. Une largeur choisie au clavier ou par glissement se réinitialise avec Entrée ou un double-clic.

**Bibliothèque.** La liste, le mode compact et la mosaïque présentent les mêmes médias. Les trois boutons conservent le média visible lors d’un changement de vue. La section « Reprendre la lecture » précède les ajouts récents si des repères sont disponibles. Les favoris, filtres, tris et titres similaires permettent d’organiser les fichiers sans supprimer automatiquement des doublons. Les pochettes restent entières. Pour une vidéo sans image exploitable, le lecteur évite les introductions presque noires et tient compte de la rotation enregistrée par le téléphone. Une sélection de plusieurs titres se classe dans une playlist en une seule demande. Les déplacements de fichiers indiquent la destination et le nombre de fichiers déjà traités. Les images de fond complètent l’espace quand l’image principale n’a pas le même rapport largeur-hauteur que son emplacement.

**Playlists.** Le gestionnaire permet de chercher, d’ouvrir et de renommer une playlist. La création permet de chercher et sélectionner des médias directement dans le dialogue. Un avertissement précise les titres qui vont changer de playlist. Retirer une playlist nécessite une confirmation et conserve les fichiers. En cas de refus de la base, le dialogue garde le nom saisi et propose une nouvelle tentative par la même action. Les écrans partagent le résultat de chaque modification réussie. Les commandes de création et de gestion des playlists et des dossiers restent accessibles dans le panneau réduit. Le retrait d’un dossier conserve les fichiers. Un déplacement demande une confirmation avec les chemins de destination.

**Lecture.** Le mini-lecteur peut être réduit et déplacé dans l’aperçu. Réduire la fenêtre pendant le choix d’un fichier ou les réglages de conversion conserve le formulaire ouvert. La version de bureau redimensionne la fenêtre existante et mémorise sa position. La file audio accepte « Lire ensuite », l’ajout en fin de file, le réordonnancement et le retrait. Le mode aléatoire annonce le vrai titre suivant. Un enregistrement long peut reprendre à son dernier repère. La vidéo propose reprise, choix de piste audio, vitesse, sous-titres texte compatibles, plein écran, incrustation quand elle est disponible et ouverture externe. Les touches J et L déplacent la position de dix secondes, K commande la lecture, M coupe le son et F passe en plein écran.

**Choix du média.** Dans **Conversions → Nouvelle conversion**, [la recherche filtrée](images/kava-0.2-filtered.png) retrouve un titre ou son auteur avec plusieurs mots, même sans accents. Les menus Playlist, Dossier et Source se combinent avec les onglets Tout, Audio et Vidéo. Les compteurs indiquent ce qui restera après chaque choix. « Sans playlist » et « Sans dossier » retrouvent les médias à classer. **Changer de média** retrouve ces filtres dans la même conversion. **Réinitialiser** ouvre à nouveau toute la sélection.

**Conversion.** **Extraire l’audio** affiche les vidéos et ouvre directement le choix de la piste et du format audio. L’éditeur présente les formats utilisables pour le fichier, la qualité, le dossier et le nom prévu. Il laisse les options plus techniques dans **Réglages avancés**. **Copie rapide** propose un changement de conteneur quand les pistes sont compatibles. Les réglages de remplacement ne se transmettent pas au fichier suivant. L’historique ouvre le dossier de sortie et permet de lire le fichier une fois trouvé dans la bibliothèque.

**Maintenance.** Au lancement, Kava relit les dates de contrôle et n’interroge que les sources arrivées à échéance. Le cycle normal est de sept jours, avec une nouvelle tentative possible après une heure en cas d’échec. yt-dlp, le couple FFmpeg/FFprobe et mpv sont préparés en arrière-plan dans des dossiers distincts. Leur activation ne demande aucune relance. Une version signée de Kava peut être préparée et installée lors de la fermeture volontaire, selon les [conditions de distribution](windows-packaging.md). Les commandes manuelles, l’annulation et la désactivation restent disponibles.

## Mesures locales des 21 et 22 décembre 2026, UTC

Les chiffres correspondent à des contrôles techniques locaux. La taille des médias, le disque, le cache du système et la version de WebView2 influencent les résultats sur une véritable collection.

| Essai | Résultat observé | Conditions |
| --- | --- | --- |
| JavaScript initial | 953 632 à 536 120 octets, environ 44 % de réduction | Somme des scripts et des préchargements directs de `dist/index.html`. La référence est le dépôt récupéré. |
| Même ensemble compressé | 263 341 à 170 734 octets | gzip niveau 6 appliqué séparément à chaque fichier. Indication de taille, sans estimation du temps de démarrage Windows. |
| Synchronisation de 5 000 éléments | 1 810 041 octets au premier échange, 31 octets si rien ne change | Sérialisation JSON d’un jeu de test avec le même modèle d’élément répété |
| Réanalyse de 5 000 fichiers | 53,2 à 62,8 ms sur trois passages, zéro ligne réécrite | WSL, base en mémoire et liens physiques vers un WAV de test. Premier passage de cette série en 293 ms. |
| Navigation et recherche | 24 lignes montées, recherche en 23 ms | Mesure locale dans Edge sans fenêtre avec 5 000 médias de test. Première ligne en 457 ms. Le défilement est conservé. |
| Sélection pour conversion | 7 lignes montées, recherche en 13 ms | Essai sous Edge sur 5 000 médias simulés, après sélection de la playlist, du dossier, du type et de la source. Le test atteint aussi le dernier titre au clavier. |
| Audio | 14 extensions décodées par mpv | Échantillons générés par FFmpeg sous Windows, sortie silencieuse. Reprise et retour au début du fichier suivant contrôlés. |
| Vidéo | 13 extensions avec vignette et flux adapté produits | FFmpeg et FFprobe sous Linux, un exemple vertical synthétique par extension. Lecture réelle dans Edge contrôlée séparément pour paysage, portrait et carré avec le pont natif simulé. |
| Classement de 5 000 médias | Une demande groupée | Test Edge du nombre d’appels, avec données simulées. Le moteur est testé séparément sur une base temporaire pour l’ordre, les doublons, le retrait et le rejet des sélections périmées. |

SQLite reste adapté à cet usage local. Les optimisations portent sur la lecture des métadonnées, la fréquence des écritures, l’échange des données avec l’interface et le nombre de lignes affichées. Un changement de moteur demanderait une migration supplémentaire, sans avantage établi par ces essais.

### Contrôles complémentaires

- Les 93 tests Rust ont réussi sous Linux dans WSL, avec les exemples et outils optionnels activés. Les 39 tests Node et les parcours de l’interface dans Edge ont réussi. Le typage, Oxlint, le formatage Rust et Clippy sont passés. La [revue de l’interface](../design-qa.md) décrit les captures et les écarts volontaires.
- L’aperçu décompressé a été testé dans Edge hors connexion, avec les 17 comparaisons, les trois filtres combinés et le choix du MP3. Le lecteur a effectivement lu quatre fichiers audio et quatre vidéos sur disque. Seuls les essais séparés avec FFmpeg écrivent les résultats de conversion. Une commande de pause externe transmise par Media Session a été reproduite sans navigation à vitesse normale et ralentie. La lecture a repris à la position précédente dans le parcours de navigation. L’origine de la commande externe reste inconnue.
- Les dix catalogues de traduction comptent chacun 1 006 entrées avec les mêmes variables. Le test de navigation couvre treize écrans par langue, y compris l’arabe de droite à gauche. Le panneau des plateformes a aussi été vérifié dans chaque langue avec des résultats reproduits à quatre largeurs de fenêtre. Ce contrôle automatisé ne remplace pas une relecture idiomatique.
- Les audits npm et RustSec n’ont signalé aucun avis de vulnérabilité applicable aux dépendances verrouillées au moment du contrôle. npm ne signale aucun paquet direct en retard. Cargo ne trouve aucune mise à jour compatible. La dépendance indirecte `target-lexicon` reste en 0.13.5 car `cfg-expr` impose cette version exacte. Ces vérifications ne garantissent pas l’absence de failles.
- Les tests du moteur ont aussi utilisé les exécutables Windows de FFmpeg et FFprobe 9.1 via WSL. Les fichiers MP4, MKV, WebM, MP3, M4A, Opus, FLAC et WAV ont été produits et sondés. Deux copies rapides en MP4 et MKV, les deux pistes audio, le choix d’une seule piste, deux chapitres et les sous-titres ont été vérifiés selon le format. Les exemples incluent une vidéo verticale, une vidéo muette aux dimensions impaires et un fichier avec pochette. Le contrôle du catalogue et la sélection des MP4 ont ensuite été vérifiés dans la version Windows installée.
- Lors du diagnostic initial, la conversion MP3 de 5 613 secondes avec sa pochette PNG a été contrôlée jusqu’à la fin. La nouvelle série utilise un son synthétique de même durée et une pochette du domaine public pour ce test, ainsi que les sources publiques ci-dessous.
- Sur 5 000 entrées, l’élément 4 999 est resté visible et sélectionné dans les trois vues. Le test de gestion a simulé un refus d’enregistrement avant une nouvelle tentative, un renommage et le retrait de la playlist. Les 5 000 médias sont restés accessibles. Un autre test conserve le classement fait dans Téléchargements après nettoyage des tâches terminées.
- L’aperçu produit à partir de l’interface locale utilise des exemples synthétiques et quatre fichiers issus des trois sources publiques. Les écritures sur disque et les transferts restent simulés dans l’aperçu. Les fichiers de vérification ne font pas partie du dépôt.
- Pour l’adaptation vidéo, un test utilise un MKV vertical avec deux pistes audio, dont une silencieuse, et un sous-titre. Le signal décodé en sortie correspond à la deuxième piste demandée. Des clips comportant une rotation de 90°, des pixels non carrés et un début noir contrôlent le cadrage et la sélection de vignette.
- Les adaptations de compatibilité préservent le fichier source. Le rendu direct dépend des codecs de WebView2. La lecture adaptée vise une définition maximale de 1 920 × 1 080. L’ouverture dans une autre application reste proposée en cas de besoin.

### Essais sur des sources publiques

La commande `npm run test:sources` exécute les outils Windows sans cookies du navigateur. Les médias sont identifiés comme relevant du domaine public aux États-Unis dans les fiches ci-dessous. Leur disponibilité peut changer. Ces essais n’impliquent aucune autorisation générale de téléchargement d’autres publications des mêmes comptes.

| Source publique | Fichier obtenu | Attribution et statut |
| --- | --- | --- |
| [YouTube, Kīlauea](https://www.youtube.com/watch?v=b1M7sm3fKR4) | MP3 avec pochette PNG et MP4 H.264/AAC, 1 920 × 1 080, 24,68 s | [U.S. Geological Survey, Fissure 8 Lava Fountain](https://www.usgs.gov/media/videos/kilauea-volcano-fissure-8-lava-fountain) |
| [X, Mauna Loa](https://x.com/USGSVolcanoes/status/1600252502217211904) | MP4 H.264/AAC, 1 280 × 720, 9,97 s, couverture JPEG | [L. Gallant, USGS Hawaiian Volcano Observatory](https://www.usgs.gov/media/videos/december-5-2022-mauna-loa-fissure-3-lava-channel) |
| [Instagram, Small Business Week](https://www.instagram.com/p/C6uUxusvGfe/) | MP4 H.264/AAC, 720 × 1 280, 33 s, couverture JPEG | [Bureau du représentant Dan Goldman, fiche Wikimedia Commons](https://commons.wikimedia.org/wiki/File:Dan_Goldman_-_Small_Business_Week,_May_2024.webm) |

Les fichiers réels sont ensuite ouverts dans le lecteur de Kava sous Edge avec le pont de bureau simulé. Les tests contrôlent l’origine, la présence d’une image décodée, le rapport d’image, la progression réelle et la pause. Le mode image dans l’image est vérifié séparément avec une vidéo synthétique. Le test efface les fichiers à la fin, sauf avec `-- --keep`. Ce dernier mode conserve les exemples et leur attribution dans un sous-répertoire de `target`.

### Vérification des mises à jour

- Le test Rust a téléchargé yt-dlp 2026.12.12 sous Linux dans un répertoire jetable, validé sa version puis contrôlé la sélection après relecture du cache. Les archives Windows fournissent les empreintes attendues pour FFmpeg, FFprobe et mpv. Les métadonnées des quatre dépôts GitHub ont été lues.
- Les tests locaux couvrent l’échéance de sept jours, le délai de reprise, le contrôle des requêtes simultanées, le retrait des fichiers temporaires abandonnés, la conservation de la paire précédente et le refus des fichiers invalides. Une requête peut être réessayée une fois avant le premier octet sur erreur transitoire. Le service respecte la limitation HTTP 429 et la présence de `Retry-After`.
- Le test de signature utilise un simple fichier texte signé par l’outil Tauri avec une clé de test éphémère. Une mauvaise version, un contenu modifié ou une clé invalide sont refusés. Le flux d’installation de Kava n’a exécuté aucun installateur.

### Refaire les mesures

Les commandes usuelles figurent dans le [guide de développement](../README.md). Sous Linux avec FFmpeg, FFprobe, les bibliothèques système de Tauri 2 et Rust stable, les tests complémentaires peuvent être exécutés séparément.

```bash
cd src-tauri
cargo test --locked all_profiles_preserve_requested_tracks_and_options -- --ignored --nocapture
cargo test --locked silent_odd_source_is_even_and_stays_silent -- --ignored
KAVA_BENCH_COUNT=5000 cargo test --locked benchmark_library_cache -- --ignored --nocapture
cargo test --locked identical_snapshot_omits -- --nocapture
cargo test --locked video::tests -- --include-ignored
cargo test --locked artwork::poster_tests -- --ignored
cargo test --locked local_containers_keep_titles -- --ignored
cargo test --locked live_publisher_status -- --ignored --nocapture
KAVA_TEST_UPDATER=1 cargo test --locked live_yt_download -- --ignored --nocapture
KAVA_TEST_RUNTIME_CACHE="$PWD/../target/runtime-cache" KAVA_TEST_BSDTAR="$(command -v bsdtar)" cargo test --locked real_archives_yield -- --ignored --nocapture
```

Pour exercer la conversion de médias publics, lancer `npm run test:sources -- --keep` depuis la racine. Renseigner `KAVA_TEST_SOURCE_DIR` avec le chemin absolu du dossier conservé, accessible au processus de test. Depuis `src-tauri`, lancer `cargo test --locked public_sources_convert_with_covers_and_orientation -- --ignored --nocapture`.

Les essais avec `KAVA_TEST_AUDIO` nécessitent un fichier audio de 5 613 secondes avec pochette intégrée. L’essai `live_github_release_checks` nécessite un accès à GitHub. Ajouter `KAVA_VERIFY_INSTALLER=1` à ce dernier pour contrôler le fichier dans un dossier temporaire, sans exécution.

## Vérifications Windows x64 du 22 décembre 2026, UTC

Les installateurs MSI et NSIS de Kava 0.2.0 ont été préparés avec la cible Windows x64 GNU sous WSL. Après extraction, les deux exécutables ont affiché `Kava 0.2.0` sous Windows. Les outils multimédias et la bibliothèque WebView2 fournis dans les deux paquets sont identiques. Les essais d’installation et d’interface décrits ci-dessous ont été réalisés sur la version de recette qui a précédé cette publication.

Le contrôle à l’ouverture et le contrôle manuel ont retrouvé les 1 031 services. Les trois essais vidéo ont détecté des formats. Le mode expert a permis de sélectionner cinq MP4 directs et cinq variantes à piste audio séparée sur une publication X. L’essai s’est arrêté avant le téléchargement du média. La navigation entre bibliothèque et téléchargements ainsi que le passage de la fenêtre maximisée au mini-lecteur, puis le retour à la taille initiale, ont été vérifiés dans WebView2.

## Contrôles complémentaires

- Tester la Corbeille, la restauration d’une bibliothèque de test et le changement d’écran sur une installation de recette.
- Vérifier la compatibilité de la politique d’exécution du poste avec les nouveaux exécutables. Une version de débogage non signée a été bloquée sur le poste d’essai. Ne pas désactiver la protection du poste.
- Confirmer sur des fichiers de production les résultats obtenus sur des vidéos générées avec plusieurs pistes, des sous-titres et des rotations. Une extension ne garantit pas que tous ses codecs seront lisibles.
- Rejouer les trois sources dans WebView2 sur la version finale et vérifier la montée de version signée à la fermeture normale avec deux versions de recette. Le test réseau avec les exécutables Windows et la lecture des fichiers dans Edge ont déjà réussi.

## Propositions pour la suite

| Priorité | Fonction | Bénéfice et comportement proposé |
| --- | --- | --- |
| 1 | Playlists intelligentes | Enregistrer une recherche avec son tri, ses sources et sa durée. Une vue « Concerts de plus de 45 minutes » s’enrichirait dès le prochain téléchargement. |
| 2 | Albums et artistes | Regrouper les pistes par album, artiste, disque et numéro de piste. Permettre une correction manuelle quand les métadonnées divergent. |
| 3 | Bibliothèques amovibles | Distinguer un disque débranché d’un fichier supprimé. Montrer les médias hors ligne et proposer une reconnexion de dossier qui conserve les identifiants. |
| 4 | Planification et débit | Définir une plage de téléchargement et une limite de débit pour laisser de la bande passante à la lecture. Afficher l’heure de reprise sur les tâches concernées. |
| 5 | Import et export M3U8 | Prévisualiser les chemins absents et les doublons avant import. Permettre un export portable avec des chemins relatifs. |
| 6 | Suivi de chaînes et de flux RSS | Détecter les nouvelles publications et laisser l’utilisateur choisir les éléments à ajouter à la file. Éviter les doublons grâce aux identifiants des sources. |
| 7 | Un même titre dans plusieurs playlists | Permettre plusieurs associations sans dupliquer le fichier. La règle actuelle d’une playlist par titre est conservée en attendant cette décision. |

Ces sept propositions restent à arbitrer. Aucune inscription à un service externe ni tâche planifiée n’est créée.
