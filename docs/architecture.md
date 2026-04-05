# Architecture initiale

## Vue d'ensemble

- **Client** : React + Vite (TypeScript), Tailwind, Zustand, integration future de Radix UI, shadcn/ui et Framer Motion.
- **Shell** : Tauri (Rust). Les commandes IPC seront definies dans `src-tauri/src/commands.rs` (a creer).
- **Media** : yt-dlp pour l'analyse/telechargement, FFmpeg pour le post-traitement, libVLC pour la lecture.
- **Stockage** : SQLite integre a Tauri pour downloads/prefs/license/thumbnails/feeds conformement au schema defini dans `AGENTS.md`.

## Modules frontend

- `features/analysis` : saisie URL, restitution metadonnees, detection licence, envoi vers la file (audio/video).
- `features/downloads` : suivi de file (etats `queued|probing|downloading|postproc|paused|done|error`), actions pause/reprise/annulation et suppression, ecoute des evenements `queue://job` (payload `{ job, removed }`).
- `features/library` : vue tabulaire virtuelle (TanStack Table + React-Virtuoso a ajouter) des medias.
- `features/player` : controle libVLC, fallback HTML5.
- `features/settings` : preferences + freemium/licence + diagnostics.
- `store` : Zustand (queue, bibliotheque, preferences a ajouter) avec listeners Tauri (`queue://job`).
- `worker` : simulation Rust des telechargements (yt-dlp/ffmpeg) en attendant l'integration reelle, supporte pause/resume/cancel et emet `queue://job`.

## Chemin critique

1. IPC `analyze_url` -> `yt-dlp --dump-json` (implementé, parse vers MediaMeta).
2. Worker telechargement (yt-dlp/ffmpeg) en place : reste a stabiliser reprise segmentee, nettoyage et reporting quotas.
3. Enrichir `diagnostics_get` (versions FFmpeg/yt-dlp/libVLC, SHA) et surfacer plus d'infos UI.
4. Synchroniser la file avec la bibliotheque (SQLite) et la UI (persistant disponible, sync a finaliser + evenements library).
5. Ajouter la lecture via libVLC.
6. Mettre en place freemium/licence + backend leger (JWT) + auto-update.

## Securite & conformite

- Validation stricte des URLs cote Rust.
- Execution yt-dlp/ffmpeg dans un repertoire temporaire isole.
- Gestion des cookies encryptee (`cookiesProfile`).
- Logs locaux, telemetrie opt-in.

## Distribution Windows

- Binaries Windows (x64/ARM64) embarques dans `src-tauri/resources/bin/win-{arch}`.
- Installer Inno Setup/NSIS ou MSIX avec signature Authenticode.
- Auto-update : manifest signe + rollback.
- Evenements Tauri : `queue://job` pour les mises a jour de file, a generaliser (player, diagnostics, etc.).

### Prochaines integrations media

- Stabiliser le workflow `yt-dlp`/`ffmpeg` (resume partiel, gestion erreurs reseau, nettoyage des fichiers temporaires).
- Implémenter pause/resume/cancel via contrôle de process (kill/pause), et persistance des sorties (fichiers + metadonnees).
- Emission d'événements pour la bibliotheque (`library://updated`) et le player (`player://state`).
- Enrichir diagnostics avec versions detectees (`yt-dlp -U`, `ffmpeg -version`, `libvlc --version`) et SHA-256.
- Telemetrie/observabilite : Sentry (desktop) + compteur de performance (temps de download, taille, erreurs).

### Worker telechargement (TODO)

- Variable d'env `UD_DOWNLOAD_SIMULATION=1` : force le fallback simulateur (utile en dev).

- Stabiliser la supervision `yt-dlp` (resume segmenté, backoff reseau, logs persistants).
- Assurer le post-traitement FFmpeg avance (normalisation, recouvrement tags) et alimenter la base (downloads/thumbnails).
- Historiser les telechargements (table `downloads_history`) et fournir diagnostics detailles.
- Pause/resume : exploiter `--download-sections` ou caches `.part` pour reprendre exactement, gerer pause sur Windows.
- Cancel : nettoyer fichiers temporaires et mapper les erreurs (disk full, quota).
- Freemium/quota : decremente sur completion `done`, rollback sur erreur, synchronisation licence.
- Telemetrie : temps moyen de telechargement, taille, taux d'erreurs (Sentry + logs).
