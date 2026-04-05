# Ultimate Downloader (Windows)

Application desktop Windows basee sur Tauri + React conforme au cahier des charges defini dans `AGENTS.md`.

## Architecture

- **Frontend** : React + TypeScript + Tailwind + Radix (a integrer), structure en features (`analysis`, `downloads`, `library`, `player`, `settings`).
- **Backend** : Shell Tauri (Rust) via IPC. Commandes `analyze_url`, `enqueue_download`, `pause_job`, `resume_job`, `cancel_job`, `remove_job`, `get_queue_snapshot`, `diagnostics_get` exposees.
- **Worker** : `worker.rs` orchestre le pipeline yt-dlp/ffmpeg (progress JSON, postproc, events `queue://job`), avec fallback simulation via `UD_DOWNLOAD_SIMULATION=1` pour le dev.
- **State** : Zustand pour la file d'attente et la bibliotheque (synchro via IPC + evenements temps reel).
- **Dependances natives** : yt-dlp, FFmpeg, libVLC (integration a realiser cote Rust).

## Scripts

- `npm run dev` : lance Vite.
- `npm run build` : build de production.
- `npm run tauri` : proxy vers `tauri` (CLI a installer).
- `npm run lint` : lint TypeScript/React.
- `npm run setup:wsl` : prepare l'environnement natif (Rust, dependances GTK/WebKit, symlinks) sous WSL/Ubuntu.

## Build Windows (checklist)

> Ces commandes sont prévues pour Windows 10/11 en PowerShell. Ne pas utiliser Yarn (le repo ne versionne pas `yarn.lock`).

### Prérequis

- Node.js LTS (npm ≥ 8)  
- Rust stable + toolchain `x86_64-pc-windows-msvc`  
- Visual Studio Build Tools (C++/MSVC)  
- CLI Tauri 1.x : `cargo install tauri-cli --version ^1.5 --locked`

### Nettoyage rapide avant build

```powershell
git pull --ff-only
Remove-Item -Recurse -Force .\dist, .\src-tauri\target -ErrorAction SilentlyContinue
npm install          # régénère node_modules + package-lock.json
npm run build        # build React
cargo tauri build --target x86_64-pc-windows-msvc
```

Le bundle signé/installeur est généré dans `src-tauri\target\x86_64-pc-windows-msvc\release\bundle\`.  
Ajoute `-- --release` à la commande Tauri si tu veux forcer une build release explicite.

## Prochaines etapes

1. Consolider le worker Rust : reprise partielle (`--continue`), nettoyage des temporaires, quotas freemium, gestion des erreurs reseau.
2. Etendre l'IPC : preferences, bibliotheque, diffusion d'evenements temps reel pour la bibliotheque/player/diagnostics (diagnostics_get est un stub a enrichir).
3. Ajouter tailwind config etendu (shadcn/ui), composants Radix et animations Framer Motion.
4. Mettre en place l'auto-update, la gestion des licences (JWT) et le quota freemium (freemium/paywall) + backend paiement.
5. Completer les tests (unit + e2e) et la distribution Windows (Inno Setup/MSIX) avec signature Authenticode.

## Roadmap technique (court terme)

- Worker media : stabiliser le pipeline `yt-dlp`/`ffmpeg` (resume segmenté, backoff reseau) et persister metadonnees (SQLite, thumbnails).
- Evenements temps reel : etendre au player (`player://state`) et a la bibliotheque (`library://updated`).
- Diagnostics : detection versions SHA des binaires, surfaces UI (settings).
- Telemetrie/observabilite : integrer Sentry desktop et logs structurés (download success/errors).
- Perf : instrumentation (temps moyen de download, queue throughput) + quotas freemium.

### Notes media

- Variable `UD_DOWNLOAD_SIMULATION` (defaut 0) permet de revenir au mode simulation legacy (mettre `1` pour reactiver la fausse progression).

- `analyze_url` appelle `media::analyze_with_ytdlp` et renvoie une erreur quand `yt-dlp` est absent/not found.
- Le worker actuel pilote `yt-dlp`/`ffmpeg` (progress temps reel) ; reste a enrichir persistence (SQLite, thumbnails) et emission events bibliotheque/player.
- Pause/resume/cancel devront s'appuyer sur la gestion de processus (voir docs/architecture.md pour les TODO detail).



Pour lancer Tauri en mode dev sur windows :
Set-Location C:\Users\pierr\Kava
$libvlcPath = "$PWD\src-tauri\resources\bin\win-x64\libvlc"
$env:PATH = "$libvlcPath;$env:PATH"
cargo tauri dev