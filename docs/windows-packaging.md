# Distribution Windows (notes)

- **Chemins** :
  - Application : `%LocalAppData%\Programs\UltimateDownloader\`
  - Donnees : `%AppData%\UltimateDownloader\` (SQLite, preferences, diagnostics, caches).
  - Logs : `%LocalAppData%\UltimateDownloader\Logs\`
  - Sortie utilisateur : `%UserProfile%\Music` (audio) / `%UserProfile%\Videos` (video).
- **Installateurs cibles** : `NSIS` et `MSI` (cf. `tauri.conf.json`). Inno Setup reste envisageable selon besoin marketing.
- **Signature** : Authenticode (idealement certificat EV) sur les executables et l'installeur. Timestamp `http://timestamp.digicert.com` configure.
- **Dependances embarquees** :
  - `yt-dlp.exe`, `ffmpeg.exe`, `libVLC` (DLL + `plugins\`).
  - Verification SHA-256 des binaires au premier lancement (TODO backend).
- **Auto-update** : activer le manifest signe Tauri, rollback inclus (TODO backend + pipeline CI/CD).
- **SmartScreen** : maintenir la meme signature et versioning semver pour conserver la reputation.
- **WebView2** : detecter et installer le bootstrapper Evergreen si absent.

## Taches a realiser

1. Script de packaging qui copie les binaires Windows (x64/ARM64) dans `src-tauri/resources/bin/win-{arch}`.
2. Implementer la verif SHA-256 et la mise a jour automatique via l'IPC `updater`.
3. Rediger le guide utilisateur : SmartScreen, verification de signature, FAQ juridique.
4. Mettre en place la CI Windows (build signe + publication).
