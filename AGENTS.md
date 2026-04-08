# AGENTS.md — Kava (miroir du dépôt actuel)

Ce document décrit l'état réel du projet tel qu'il existe aujourd'hui dans le dépôt. Il remplace une ancienne version orientée vision produit / roadmap et doit être lu comme une photographie du code en place, pas comme une liste d'objectifs futurs.

Date de référence: 2026-04-05
Racine analysée: `/mnt/e/Kava`

## 0) Objectif du document

But:

- donner aux agents et aux développeurs une vue fidèle de ce qui est réellement implémenté;
- distinguer clairement le code actif du code prototype, du code legacy et des intentions non développées;
- éviter de supposer l'existence de briques qui ne sont pas encore branchées dans l'application.

Règle de lecture:

- la source de vérité est le code;
- si ce document diverge du code, le code a priorité;
- plusieurs docs du dépôt (`README.md`, `docs/architecture.md`, `docs/windows-packaging.md`, ancienne version de ce fichier) restent partiellement orientées roadmap et ne reflètent pas toujours l'app réellement branchée.

## 1) Snapshot rapide

Le projet est une application desktop Windows basée sur Tauri + React/Vite/TypeScript avec backend Rust local.

Ce qui fonctionne réellement aujourd'hui:

- analyse d'URL via `yt-dlp`;
- téléchargement audio et vidéo avec vraie file d'attente backend;
- support des playlists avec sélection partielle;
- bibliothèque locale avec recherche, filtres, playlists et dossiers personnalisés;
- conversion média via `ffmpeg`;
- lecture audio intégrée, backend player basé sur `mpv`;
- persistance SQLite locale;
- paramètres de base;
- diagnostics, licence locale mockée et vérification d'update stub côté backend.

Ce qui n'est pas réellement implémenté ou pas branché de bout en bout:

- backend de paiement réel;
- vérification de licence JWT/ED25519;
- auto-update réel;
- enforcement du quota free au moment du téléchargement;
- import cookies réellement branché vers `yt-dlp`;
- player `libVLC` réellement utilisé;
- surface UI complète pour diagnostics / licence / update;
- suite de tests automatisés versionnée dans le repo.

## 2) Nommage et incohérences actuelles

Le dépôt mélange encore plusieurs noms:

- produit affiché: `Kava` dans `src-tauri/tauri.conf.json`;
- nom npm: `ultimate-downloader` dans `package.json`;
- nom crate Rust: `ultimate-downloader` dans `src-tauri/Cargo.toml`;
- certains chemins de données/logs utilisent encore `UltimateDownloader`;
- la base SQLite s'appelle `ultimate_downloader.db`.

Conséquence:

- toute description de l'app doit tenir compte de ce renommage inachevé;
- si un agent touche packaging, stockage local ou identité produit, il doit vérifier chaque couche séparément.

## 3) Arborescence réellement active

Entrées principales actives:

- frontend:
  - `src/main.tsx`
  - `src/App.tsx`
- pages montées:
  - `src/pages/Downloads/DownloadsPage.tsx`
  - `src/pages/Library/LibraryPage.tsx`
  - `src/pages/Settings/SettingsPage.tsx`
- backend Tauri:
  - `src-tauri/src/main.rs`
  - `src-tauri/src/commands/mod.rs`
  - `src-tauri/src/worker.rs`
  - `src-tauri/src/conversion.rs`
  - `src-tauri/src/player.rs`
  - `src-tauri/src/db.rs`
  - `src-tauri/src/state.rs`

Code présent mais non central / partiellement legacy:

- `src/features/*`: contient des briques UI et stores plus anciennes; la plupart ne sont pas montées par `src/App.tsx`;
- `src/features/analysis/format-utils.tsx`: encore importé par la page Downloads actuelle;
- `recovered_local_work/`: archive de travail récupéré, non branchée dans l'application active;
- plusieurs composants UI existent mais ne sont pas utilisés dans le flux monté courant.

Implication pour les agents:

- ne pas supposer qu'un dossier `features` reflète l'app réellement affichée;
- toujours partir des pages montées et des commandes Tauri enregistrées.

## 4) Stack réelle et packages

### Frontend

Technos réellement utilisées:

- React 18
- TypeScript
- Vite
- Tailwind CSS
- Radix UI
- Zustand
- Framer Motion
- i18next / react-i18next
- react-hook-form
- react-hotkeys-hook
- TanStack Table
- react-virtuoso
- sonner

Packages visibles dans `package.json`:

- `@radix-ui/react-dialog`
- `@radix-ui/react-scroll-area`
- `@radix-ui/react-tabs`
- `@tanstack/react-table`
- `@tauri-apps/api`
- `class-variance-authority`
- `date-fns`
- `framer-motion`
- `i18next`
- `lucide-react`
- `react`
- `react-dom`
- `react-hook-form`
- `react-hotkeys-hook`
- `react-i18next`
- `react-virtuoso`
- `sonner`
- `tailwind-merge`
- `zustand`

Outillage dev frontend:

- `vite`
- `typescript`
- `eslint`
- `tailwindcss`
- `postcss`
- `autoprefixer`
- `@tauri-apps/cli`

### Backend Rust / Tauri

Technos et crates réellement importantes:

- `tauri`
- `tokio`
- `serde`
- `serde_json`
- `anyhow`
- `thiserror`
- `tracing`
- `tracing-subscriber`
- `uuid`
- `chrono`
- `parking_lot`
- `once_cell`
- `rusqlite` avec SQLite embarqué (`bundled`)
- `walkdir`
- `dirs`
- `directories`
- `sanitize-filename`
- `id3`
- `base64`
- `unicode-normalization`
- `url`
- `libloading`
- `windows-sys`

### Outils binaires packagés

Présents dans le dépôt / resources:

- `yt-dlp.exe`
- `ffmpeg.exe`
- `ffprobe.exe`
- `ffplay.exe`
- `mpv.exe`
- `mpv.com`
- scripts d'update Windows (`updater.bat`, `installer/updater.ps1`)
- ressources `libVLC` packagées côté build

Important:

- le dépôt versionne surtout les binaires Windows `win-x64`;
- il n'y a pas de bundle ARM64 complet commité dans l'état actuel du repo.

## 5) Produit réellement livré aujourd'hui

L'application actuelle est centrée sur trois onglets/pages:

- `Downloads`
- `Library`
- `Settings`

### Downloads

La page de téléchargement actuelle permet:

- coller une URL et lancer une analyse automatique;
- détecter média simple ou playlist;
- choisir un téléchargement audio ou vidéo;
- choisir une qualité simple (`low`, `medium`, `high`) en mode standard;
- ouvrir un mode expert avec sélection de formats détaillés;
- sélectionner finement les éléments d'une playlist;
- suivre la progression des jobs via la file backend;
- associer un téléchargement terminé à une playlist ou à un dossier personnalisé.

Remarque importante:

- l'analyse est déclenchée automatiquement à la saisie d'URL dans l'UI active; le produit actuel n'est pas structuré autour d'un bouton "Analyser" obligatoire.

### Library

La bibliothèque actuelle gère réellement:

- scan du contenu téléchargé;
- agrégation avec la base SQLite;
- scan de dossiers personnalisés;
- recherche texte;
- filtres par source, format, playlist, dossier;
- multisélection (`Ctrl/Cmd`, `Shift`);
- menus contextuels;
- suppression d'entrées;
- association / dissociation à des playlists;
- association / dissociation à des dossiers;
- déplacement physique de fichiers vers un dossier personnalisé selon le flux choisi;
- ouverture du lecteur audio intégré;
- ouverture externe de vidéos.

### Settings

La page paramètres réellement montée expose surtout:

- qualité de téléchargement par défaut;
- dossier audio;
- dossier vidéo;
- langue;
- option "utiliser la langue système".

Elle ne reflète pas encore toute la surface de préférences stockée côté backend.

## 6) Analyse URL et téléchargement

### Commandes réelles

Les principales commandes Tauri exposées autour du téléchargement sont:

- `analyze_url`
- `enqueue_download`
- `pause_download`
- `resume_download`
- `cancel_download`
- `remove_job`
- `get_queue_state`
- `get_queue_history`

### Analyse

Implémentation réelle:

- la commande `analyze_url` tente d'abord une inspection playlist;
- sinon elle lance une analyse `yt-dlp` standard.

Appels `yt-dlp` réellement utilisés:

- playlist: `--dump-single-json` avec mode flat selon le contexte;
- média simple: `--dump-json --no-playlist --skip-download --no-warnings --ignore-config`.

Sources normalisées réellement reconnues dans le backend:

- `youtube`
- `soundcloud`
- `tiktok`
- `twitch`
- `instagram`
- `twitter`
- `rss`
- `unknown`

Important:

- le payload contient bien `cookiesProfile`, mais ce champ n'est pas branché jusqu'aux commandes `yt-dlp`;
- le payload contient aussi `outTemplate`, mais ce paramètre n'est pas réellement utilisé par le handler Rust actuel.

### Téléchargement réel

Le worker de téléchargement est réel et actif dans `src-tauri/src/worker.rs`.

Ce n'est pas une simple simulation:

- il pilote `yt-dlp` en process enfant;
- il parse la progression;
- il gère pause, reprise et annulation par changement d'état + kill/restart du process;
- un mode simulation existe seulement en fallback via la variable d'environnement `UD_DOWNLOAD_SIMULATION=1`.

Arguments `yt-dlp` visibles dans le flux réel:

- `--newline`
- `--ignore-config`
- `--no-warnings`
- `--no-simulate`
- `--progress-template`
- `--output`
- `--continue`
- `--force-overwrites`

En mode audio:

- `-x`
- `--audio-format`
- `--audio-quality 0`
- ajout des métadonnées
- embed de miniature quand le format le permet

En mode vidéo:

- sélection de format explicite ou fallback `bv*+ba/b`
- `--merge-output-format`
- ajout de métadonnées
- écriture / embed de miniature selon le flux

Fonctionnalités réellement présentes dans le worker:

- sous-sélection de playlists via `--playlist-items`;
- normalisation d'état et émission d'événements;
- extraction de métadonnées finales;
- renommage du fichier final;
- nettoyage de sidecars résiduels;
- capture de thumbnail vidéo via `ffmpeg` si besoin.

État de file réellement manipulé:

- `queued`
- `probing`
- `downloading`
- `postproc`
- `done`
- `error`
- `paused`

Canal d'événements réel:

- `queue://job`

Limitation importante:

- `remove_job` accepte `deleteFile`, mais la suppression physique de fichier n'est pas complètement implémentée dans ce flux précis; le code contient encore un `TODO`.

## 7) Plateformes réellement couvertes

Le backend d'analyse/téléchargement repose principalement sur ce que `yt-dlp` expose réellement aujourd'hui dans le code branché.

Plateformes explicitement normalisées par le backend:

- YouTube
- SoundCloud
- TikTok
- Twitch
- Instagram
- Twitter/X
- Podcasts RSS

Le front contient aussi un catalogue plus large dans `src/data/platforms.ts` pour la modale d'exploration des plateformes, avec par exemple:

- YouTube
- Twitch
- TikTok
- Instagram
- Twitter/X
- Facebook
- LinkedIn
- Vimeo
- Podcasts RSS

Important:

- la modale de plateformes côté UI ne signifie pas que chaque source de cette liste bénéficie d'un flux complet spécifiquement développé;
- la source de vérité pour le support réel reste le couple `yt-dlp` + normalisation backend.

## 8) Bibliothèque, playlists et dossiers

La bibliothèque actuelle va plus loin qu'un simple listing de téléchargements.

Capacités réellement implémentées:

- fusion entre données persistées et scan filesystem;
- récupération des métadonnées de téléchargement depuis SQLite;
- gestion de playlists locales;
- gestion de dossiers personnalisés;
- association d'un item à une playlist;
- association d'un item à un dossier avec mouvement de fichier;
- dissociation avec retour possible vers le dossier par défaut;
- suppression d'items de bibliothèque et nettoyage des références playlist.

Tables backend concernées:

- `downloads`
- `download_meta`
- `library_playlists`
- `library_folders`
- `thumbnails`

Important:

- l'ancienne description du projet ne reflétait pas du tout cette partie "library organization", qui est aujourd'hui bien plus développée que ce que la spec historique laissait entendre.

## 9) Conversion FFmpeg

Le projet contient un vrai sous-système de conversion indépendant du téléchargement.

Commandes Tauri réelles:

- `convert_prepare`
- `convert_enqueue`
- `convert_control`
- `convert_remove`
- `convert_list`

Canal d'événements:

- `conversion://job`

Implémentation:

- inspection initiale avec `ffprobe`;
- suggestions de conversion générées côté Rust;
- exécution de jobs de conversion;
- UI dédiée avec dialogues de préparation et de progression.

Suggestions actuellement codées en dur:

- vidéo:
  - MP4 H264/AAC
  - MKV H265/AAC
  - WebM VP9/Opus
  - remux vers conteneur source
- audio:
  - MP3
  - AAC/M4A
  - Opus
  - FLAC
  - WAV

Limitation backend actuelle:

- seule l'action `cancel` est réellement supportée par `convert_control`;
- `pause` et `resume` renvoient actuellement une commande non prise en charge.

## 10) Player réel

Point critique: le lecteur réellement branché n'est pas `libVLC`.

Backend actuel:

- implémenté dans `src-tauri/src/player.rs`;
- basé sur `mpv`;
- expose un fallback `mediaElement` / HTML.

Commandes Tauri réelles:

- `player_load`
- `player_play`
- `player_pause`
- `player_stop`
- `player_seek`
- `player_set_volume`
- `player_state`

UI active:

- `src/pages/Library/LibraryPlayerPane.tsx`

Comportement réel:

- lecture audio intégrée dans l'application;
- polling périodique de l'état player depuis le frontend;
- fallback `<audio>` côté front quand le backend utilisé est `mediaElement`;
- pour les vidéos dans la bibliothèque active, l'UI ouvre le fichier à l'extérieur via `openPath(...)` au lieu de lire la vidéo dans un player embarqué complet.

Présence de `libVLC` dans le repo:

- des DLL/plugins `libVLC` sont toujours packagés;
- `build.rs` vérifie et prépare encore cette partie;
- mais le code player branché aujourd'hui n'utilise pas `libVLC` comme moteur principal.

Conséquence:

- toute documentation agent doit parler d'un player `mpv` avec traces résiduelles `libVLC`, pas d'un player `libVLC` réellement opérationnel.

## 11) Paramètres, licence, quota, diagnostics, update

### Préférences

Le backend persiste plus de champs que ceux exposés dans la page Settings actuelle.

Préférences réellement stockées:

- `audioDefault`
- `videoDefault`
- `theme`
- `updatesAuto`
- `filenameTemplate`
- `normLoudness`
- `telemetry`
- répertoires audio/vidéo
- langue / langue système

Mais la page Settings montée n'expose aujourd'hui que la partie basique.

### Licence

Un sous-système licence existe, mais il s'agit d'une implémentation locale mockée, pas d'une architecture serveur complète.

Commandes réelles:

- `license_status`
- `license_activate`
- `license_verify`
- `license_remove`

Comportement réel:

- activation basée sur préfixes de clé;
- `LIFE-*` => plan lifetime;
- `MONTH-*` => plan mensuel;
- `FREE-*` => plan free.

Ce n'est pas:

- une vérification JWT signée;
- une activation réseau complète;
- un vrai device binding robuste.

### Quota free

Le quota free existe comme calcul informatif backend:

- quota actuel: 10 téléchargements;
- calcul basé sur le nombre de téléchargements terminés.

Limitation importante:

- le quota n'est pas réellement bloquant dans le flux `enqueue_download`;
- il n'y a donc pas aujourd'hui de paywall pleinement enforced par le code actif.

### Diagnostics

Un endpoint diagnostics existe côté backend et renvoie notamment:

- version app;
- version Tauri;
- OS / architecture;
- état / version `yt-dlp`;
- état / version `ffmpeg`;
- état / version `mpv`.

Commande réelle:

- `diagnostics_get`

Fonction complémentaire:

- `system_open_logs` ouvre le dossier local des logs.

### Update

Le backend expose une vérification d'update, mais elle est stub.

Commande réelle:

- `system_check_update`

État actuel:

- renvoie essentiellement "up_to_date";
- pas de vrai flux auto-update complet branché dans le produit courant.

## 12) Base SQLite réelle

La base locale réelle gérée par `src-tauri/src/db.rs` contient au minimum:

- `downloads`
- `thumbnails`
- `download_meta`
- `prefs`
- `license`
- `feeds`
- `library_playlists`
- `library_folders`
- `conversions`

### Table `downloads`

La table `downloads` est plus riche que dans l'ancienne spec. Elle inclut notamment:

- identifiants de job et vidéo;
- `source`, `kind`, `status`;
- `url`;
- format audio / vidéo;
- progression, débit, ETA;
- titre, uploader, licence, miniature, URL de page;
- informations playlist et dossier;
- chemin, durée, taille, erreur;
- timestamps.

### Tables additionnelles importantes

Tables absentes de l'ancienne version documentaire mais réellement présentes:

- `download_meta`
- `library_playlists`
- `library_folders`
- `conversions`

Implication:

- toute description sérieuse du projet doit désormais inclure l'organisation de bibliothèque et la conversion, pas seulement les téléchargements.

## 13) Ressources Windows et packaging réels

Le projet est bien orienté Windows desktop avec Tauri.

Éléments visibles dans la config:

- `productName`: `Kava`
- `version`: `0.1.0`
- `identifier`: `com.example.ultimatedownloader`
- bundles configurés: `nsis`, `msi`
- resources packagées:
  - `resources/bin/**/*`
  - `resources/lib/**/*`

Allowlist shell Tauri:

- limitée aux binaires `yt-dlp` et `ffmpeg`.

Présence concrète de ressources natives:

- `yt-dlp`
- `ffmpeg`
- `ffprobe`
- `ffplay`
- `mpv`
- restes `libVLC`

État réel du packaging:

- le dépôt contient des scripts et artefacts Windows utiles;
- mais il ne faut pas documenter aujourd'hui un pipeline release totalement finalisé/signé comme si c'était déjà verrouillé de bout en bout.

## 14) Écarts majeurs entre l'ancienne spec et le code actuel

Les écarts les plus importants sont les suivants:

- le player réel est `mpv`, pas `libVLC`;
- la bibliothèque locale et la conversion sont bien plus avancées que ce que l'ancienne spec disait;
- le système licence/paiement est aujourd'hui un mock local, pas un backend complet avec JWT;
- le quota free est calculé mais pas réellement enforced;
- l'update est stub, pas un auto-update complet prêt production;
- la page Settings actuelle n'expose qu'une partie des préférences disponibles;
- les cookies sont prévus dans les payloads mais pas réellement branchés vers `yt-dlp`;
- certaines docs décrivent Windows x64 + ARM64, mais seul l'écosystème `win-x64` est vraiment visible dans les ressources du repo;
- il n'y a pas de suite de tests versionnée dans l'état actuel du dépôt;
- des pans entiers de `src/features` et `recovered_local_work` ne représentent pas le flux monté actuel.

## 15) Outils et modules qu'un agent doit connaître

Outils runtime réellement structurants:

- `yt-dlp` pour l'analyse et le téléchargement;
- `ffmpeg` / `ffprobe` pour post-traitement, thumbnails et conversion;
- `mpv` pour la lecture;
- SQLite via `rusqlite`;
- Tauri IPC pour la liaison front/back.

Modules backend structurants:

- `src-tauri/src/commands/mod.rs`
- `src-tauri/src/worker.rs`
- `src-tauri/src/conversion.rs`
- `src-tauri/src/player.rs`
- `src-tauri/src/db.rs`
- `src-tauri/src/state.rs`
- `src-tauri/src/diagnostics.rs`

Modules frontend structurants:

- `src/App.tsx`
- `src/pages/Downloads/*`
- `src/pages/Library/*`
- `src/pages/Settings/*`
- `src/lib/ipc.ts`
- `src/data/platforms.ts`
- `src/data/languages.ts`

## 16) Consignes pour les futurs agents

Quand vous travaillez sur ce dépôt:

- partez toujours de `src/App.tsx` pour identifier le flux réellement monté;
- vérifiez si un composant ou store est effectivement utilisé avant d'en déduire une feature produit;
- considérez `mpv` comme le moteur de lecture réel aujourd'hui;
- considérez licence/update/paiement comme zones partielles ou mockées tant que le code ne montre pas mieux;
- ne décrivez pas ARM64, libVLC, paywall bloquant, backend de paiement ou auto-update complet comme des fonctionnalités acquises sans vérification explicite dans le code;
- après un changement, privilégiez une validation réelle de l'application en live via Tauri sur Windows plutôt qu'une validation purement théorique;
- utilisez Playwright pour rejouer les parcours affectés, vérifier les régressions et confirmer visuellement que l'UI se comporte correctement;
- quand une modification touche l'interface, la validation attendue inclut l'état visuel, les interactions clés et l'absence de dysfonctionnement évident dans l'application en cours d'exécution;
- si vous documentez les capacités du produit, distinguez toujours "présent dans le code", "présent mais non branché", et "prévu seulement dans la docs".

### Procédure pratique pour lancer Tauri Windows depuis WSL

Quand un agent doit lancer l'application Windows depuis l'environnement WSL `/mnt/e/Kava`, utiliser en priorité la procédure suivante:

- travailler sur le checkout Windows `E:\Kava`, pas uniquement sur `/mnt/e/Kava`;
- vérifier que les dépendances Node ont bien été installées côté Windows, car un `node_modules` installé uniquement sous Linux ne contient pas les binaires natifs Windows requis par Tauri et Rollup;
- ne pas relancer `npm install` côté Windows si `E:\Kava\node_modules` est déjà présent et que les paquets natifs Windows requis ont déjà été validés;
- si besoin, exécuter `cmd.exe /C "cd /d E:\Kava && D:\npm.cmd install"` pour réinstaller les dépendances côté Windows;
- vérifier ensuite la présence de `node_modules\@tauri-apps\cli-win32-x64-msvc` et `node_modules\@rollup\rollup-win32-x64-msvc`;
- lancer Tauri avec `npx`, pas avec `npm run tauri`, pour éviter les problèmes de résolution de `tauri` dans certains shells Windows démarrés depuis WSL;
- commande de référence:

```bash
cmd.exe /C "set PATH=D:\;C:\Users\pierr\.cargo\bin;%PATH% && cd /d E:\Kava && D:\npx.cmd tauri dev"
```

- cette commande doit démarrer Vite sur `http://localhost:1420`, puis compiler Rust et ouvrir la fenêtre native `Kava`;
- si l'agent veut juste vérifier que l'app est bien lancée, contrôler ensuite `Get-Process ultimate-downloader,Kava` et `Get-Process msedgewebview2` côté Windows.
- si cette commande échoue alors que `node_modules` Windows est bien présent, passer au fallback ci-dessous au lieu de boucler sur `npx`.

Fallback réellement utile si le shell Windows lancé depuis WSL ne résout pas correctement `npm` ou `tauri`:

- vérifier d'abord si un ancien process Vite écoute déjà sur `1420`, sinon `beforeDevCommand` échouera avec `Port 1420 is already in use`;
- pour identifier le process fautif:

```bash
powershell.exe -NoProfile -Command "Get-NetTCPConnection -LocalPort 1420 -State Listen | Select-Object OwningProcess"
```

- pour le tuer si besoin:

```bash
cmd.exe /C "taskkill /PID <PID> /F"
```

- si `npm` n'est pas reconnu depuis `beforeDevCommand`, créer un shim temporaire `E:\Kava\npm.cmd` qui délègue explicitement à `D:\npm.cmd`:

```bash
cmd.exe /C "cd /d E:\Kava && (echo @echo off> npm.cmd) && (echo call D:\npm.cmd %%*>> npm.cmd)"
```

- lancer ensuite Tauri sans passer par `npx`, via Node + le CLI JS packagé:

```bash
cmd.exe /C "cd /d E:\Kava && set PATH=D:\;C:\Users\pierr\.cargo\bin;%PATH% && D:\node.exe E:\Kava\node_modules\@tauri-apps\cli\tauri.js dev"
```

- cette commande est le fallback le plus robuste observé dans ce dépôt quand `npx` ou `tauri.cmd` échouent à résoudre `node` ou `npm` dans un shell Windows démarré depuis WSL;
- le shim `E:\Kava\npm.cmd` est un contournement local de dev; il ne doit pas être commité.

Pièges déjà rencontrés:

- `Could not determine Node.js install directory` avec certains lancements PowerShell: contourner en appelant explicitement `D:\node.exe` ou `D:\npx.cmd`;
- `'npm' n'est pas reconnu` dans `beforeDevCommand`: le shell Windows lancé n'a pas le bon `PATH`;
- dans ce cas, `tauri dev` peut pourtant être correctement résolu, puis échouer plus tard au moment de `npm run dev`; le shim temporaire `E:\Kava\npm.cmd` + lancement via `D:\node.exe ...\tauri.js dev` contourne ce cas;
- `'tauri' n'est pas reconnu` via `npm run tauri -- dev`: préférer `D:\npx.cmd tauri dev`;
- `'node' n'est pas reconnu` via `node_modules\.bin\tauri.cmd`: ne pas insister sur le wrapper `.cmd`, appeler directement `D:\node.exe E:\Kava\node_modules\@tauri-apps\cli\tauri.js dev`;
- `Port 1420 is already in use`: un ancien Vite Windows tourne encore; tuer le PID qui écoute avant de relancer Tauri;
- `Cannot find module '@tauri-apps/cli-win32-x64-msvc'`: refaire `npm install` côté Windows dans `E:\Kava`;
- warning `Missing libVLC runtime`: à ce jour c'est un warning de packaging cohérent avec l'état du dépôt, pas une preuve que le player `libVLC` est réellement branché.

## 17) Résumé exécutable

Description courte fidèle du projet aujourd'hui:

Kava est une application desktop Windows Tauri + React permettant d'analyser des URLs média via `yt-dlp`, de télécharger audio/vidéo, de gérer une vraie file d'attente, d'organiser une bibliothèque locale avec playlists et dossiers personnalisés, de convertir des fichiers via `ffmpeg`, et de lire l'audio via un player backend `mpv`. Le backend persiste l'état en SQLite et expose aussi des briques de licence locale mockée, diagnostics et update stub. Le dépôt contient encore plusieurs traces de l'ancien nom `ultimate-downloader`, du legacy UI et des ressources `libVLC`, mais ces éléments ne doivent pas être confondus avec les fonctionnalités réellement branchées dans l'application active.
