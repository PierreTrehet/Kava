AGENTS.md — App desktop (Windows 10/11)
0) But & non-objectifs

But
Application Windows (Tauri + React) pour :

Analyser une URL provenant de YouTube, SoundCloud, TikTok, Twitch (VOD/Clips/Live), Instagram, Twitter/X et Podcasts RSS, afficher licence/métadonnées/miniature,

Télécharger audio/vidéo, convertir (FFmpeg), tagger (ID3 + cover),

Gérer une file d’attente (pause/reprise/annulation),

Lire médias dans l’app (audio/vidéo) via libVLC,

Freemium (quota) + licences payantes (JWT, offline-verify),

Auto-update app + binaire yt-dlp, journal local, diagnostics.

Hors-scope

macOS / Linux ; Mac App Store.

Contenus protégés/DRM.

Téléversement de médias vers un serveur (app locale).

0.1) Plateformes visées (cibles officielles)

YouTube : vidéos, playlists, chaînes (audio/vidéo).

SoundCloud : pistes, sets, profils (audio).

TikTok : courtes vidéos (audio/vidéo).

Twitch : VOD, Clips, Live (capture en cours, audio/vidéo).

Instagram : posts/vidéos/Reels publics (audio/vidéo).

Twitter/X : vidéos publiques (audio/vidéo).

Podcasts RSS : parsing de flux RSS → enclosures (audio).

Remarques produit

Authentification facultative (cookies) pour contenus privés/limités (Instagram, Twitter/X, parfois YouTube âge-restreint).

Live Twitch : capture HLS résiliente ; VOD/Clips standards.

Tous les sites sont affichés comme “source” dans la carte d’analyse, avec licence (info) si détectable.

1) Légal & conformité (sans blocage)

Aucun blocage technique selon la licence détectée.

Affichage licence (CC/Standard/Inconnue) + disclaimer : l’utilisateur est responsable des droits.

EULA/Privacy : pas de PII hors paiement ; télémétrie opt-in ; logs locaux.

Dépendances : utiliser builds LGPL (FFmpeg/libVLC) en lien dynamique ; inclure textes de licence ; fournir sources si modifiées.

2) Plateforme & distribution (Windows)

Cibles : Windows 10/11 x64 & ARM64.

Runtime : WebView2 Evergreen (bootstrapper si absent).

Packaging : Inno Setup / NSIS ou MSIX.

Signature : Authenticode (idéalement certificat EV).

Chemins :

App : %LocalAppData%\Programs\TonApp\

Data : %AppData%\TonApp\ ; Logs : %LocalAppData%\TonApp\Logs\

Sortie : %UserProfile%\Music (audio) / %UserProfile%\Videos (vidéo)

3) Architecture (overview)

Shell : Tauri (Rust) + IPC.

UI : React/TS, Tailwind + Radix + shadcn/ui, Framer Motion.

Téléchargement : spawn yt-dlp.exe (process enfant), lire stdout (progress JSON), post-proc ffmpeg.exe.

Player : libVLC (DLL + plugins\) via FFI Rust ; fallback <video> (MP4/WebM).

Data locale : SQLite (bibliothèque, prefs, licence, thumbnails, feeds podcasts).

Backend léger : paiement/licence (JWT), webhooks, ytdlp/latest (hash). Aucun média côté serveur.

4) Rôles / Agents
4.1 Agent Product/UX

UI kit : AppShell, Cards média, Dialog/Sheet, Tabs Queue/Bibliothèque, Data Table virtuelle (React-Virtuoso), Progress, Toasts.

Animations : hover 120 ms ; press 90 ms ; dialog 180–220 ms ; transitions de listes.

A11y : ARIA, focus ring, cibles ≥ 44 px, AA+, clavier, prefers-reduced-motion.

Raccourcis : Ctrl+V coller, Enter analyser/télécharger, Ctrl+J file, Ctrl+, paramètres, Space/P play/pause.

Copies obligatoires :

“Vous êtes responsable de vérifier vos droits d’usage.” (onboarding/footer)

Badge : “Licence : CC / Standard / Inconnue (information)”.

4.2 Agent Desktop (Shell & IPC)

Contrats IPC (JSON)

analyzeUrl { url, cookiesProfile? } -> { ok, meta?, reason? }
Meta = { id, source:"youtube"|"soundcloud"|"tiktok"|"twitch"|"instagram"|"twitter"|"rss", title, uploader, durationSec?, licenseLabel?, thumbUrl?, formats[], webpageUrl }

enqueueDownload { url, source?, target:"audio"|"video", audioFmt?:"mp3"|"flac"|"aac"|"ogg"|"wav", videoFmt?:"mp4"|"webm", outTemplate? } -> { id }

queue.events → { id, state, pct?, rateBps?, etaSec?, stage?, error? }

pause|resume|cancel|retry { id } -> { ok }

remove { id, deleteFile? } -> { ok }

preferences.get/set (cf. schéma plus bas)

library.query { q?, sort?, asc?, limit, offset } -> { items[], total }

player.load/ctrl/state.events

license.activate/status/deactivate

payments.openCheckout { plan }

updater.check/apply

diagnostics.get

États job : queued → probing → downloading → postproc → done|error
Erreurs : LICENSE_UNKNOWN, YTDLP_ERROR, NETWORK_ERROR, DISK_FULL, FFMPEG_MISSING, VLC_MISSING, UPDATE_REQUIRED, PERMISSION_DENIED, PATH_INVALID, INTERRUPTED, AUTH_REQUIRED (site qui nécessite cookies).

4.3 Agent Media (yt-dlp / FFmpeg / Tags)

Général

Analyse : yt-dlp --dump-json <url> → parse license, title, uploader, duration, thumbnail, formats, extractor.

Téléchargement audio :
yt-dlp -x --audio-format <fmt> --audio-quality 0 --embed-thumbnail --add-metadata <url>

Téléchargement vidéo :
yt-dlp -f "bv*+ba/b" -o "<path>" <url> (mux bestvideo+bestaudio si possible)

Post-proc : ffmpeg (convert/remux, loudnorm optionnel), cover HD, ID3v2.3/2.4.

Nommage : %(uploader)s - %(title)s [%(id)s].%(ext)s.

Miniatures : priorité URL ; fallback ffmpeg -ss 5 -vframes 1.

Tags avancés : TagLib/Mutagen (optionnel) ; commentaire avec webpageUrl + licenseLabel.

Cookies (optionnel) : prise en charge Netscape cookie file ou --cookies-from-browser (Chrome/Edge) pour contenus privés/âgés.

Rate-limit : backoff exponentiel sur erreurs HTTP/429.

Spécifique par plateforme

YouTube : audio/vidéo/playlist/chaîne ; sous-titres si présents. Afficher “Standard/CC/Inconnue” (info).

SoundCloud : extraire pistes/sets ; choisir “original”/“high” si dispo ; tags artiste/genre.

TikTok : vidéo courte ; audio/vidéo ; gérer filigranes selon formats exposés par l’extracteur (si non dispo, pas de “no-watermark”).

Twitch :

VOD/Clips : HLS/DASH ; joindre audio/vidéo.

Live : capture HLS (ex. --hls-use-mpegts pour robustesse) ; indiquer statut “LIVE” en UI ; fichier segmenté si interrompu.

Instagram : Reels/vidéos publiques ; cookies requis pour privés ; gérer redirections CDN.

Twitter/X : vidéos publiques ; cookies parfois requis ; qualité max via formats “best” si dispo.

Podcasts RSS : parser feed → télécharger enclosures audio (mp3/m4a/ogg) ; tags depuis <title>/<author> ; gestion “déjà téléchargé”.

4.4 Agent Player (libVLC)

Chargement : libvlc.dll, libvlccore.dll, plugins\. Définir VLC_PLUGIN_PATH si besoin.

Contrôles : play/pause/seek/rate/volume, audio-only, sous-titres, snapshot.

Fallback : <video> pour MP4/WebM si libVLC indispo.

KPI : latence < 150 ms ; 1080p fluide.

4.5 Agent Licence & Paiement

JWT (ED25519) { plan, exp, device_limit }, offline-verify + grace period.

Freemium : quota (ex. 10) → paywall.

Device binding (option) : hash matériel salé.

PSP : Stripe / Lemon Squeezy / Paddle ; webhooks.

4.6 Agent Backend (léger)

Endpoints : POST /checkout, POST /webhook, GET /license/verify, GET /ytdlp/latest.

DB : customers, licenses, activations, events, abuse_flags.

Sec : signature JWT, rate-limit, logs sans PII.

4.7 Agent Build & Release (Windows)

Artefacts : x64/ARM64.

Bundles : yt-dlp.exe, ffmpeg.exe, libVLC (DLL + plugins\).

Signature : Authenticode (fichiers + installeur).

Per-user install (éviter UAC).

Auto-update : manifest signé, rollback possible.

SmartScreen : réputation via signatures cohérentes + HTTPS + versioning.

4.8 Agent QA

e2e : analyse multi-plateformes (YouTube/SoundCloud/TikTok/Twitch/Instagram/Twitter/RSS), téléchargements audio/vidéo, file (pause/reprise/annulation), quota Free → paywall, player libVLC, auto-update dry-run.

Résilience : coupures réseau/429, espace disque, permissions.

Perf : 10 jobs en parallèle ; UI fluide.

A11y : clavier/lecteurs d’écran.

4.9 Agent Docs & Légal

EULA (responsabilité utilisateur), Privacy (pas de PII hors paiement), FAQ légale.

Crédits OSS.

Guide : SmartScreen & vérification de signature.

5) Schéma local (SQLite)
CREATE TABLE downloads (
  id TEXT PRIMARY KEY,
  video_id TEXT,
  source TEXT CHECK(source IN ('youtube','soundcloud','tiktok','twitch','instagram','twitter','rss')),
  kind TEXT CHECK(kind IN ('audio','video')),
  title TEXT, uploader TEXT,
  license_label TEXT, webpage_url TEXT,
  status TEXT CHECK(status IN ('queued','probing','downloading','postproc','done','error')),
  fmt TEXT, path TEXT,
  duration_sec INTEGER, size_bytes INTEGER,
  created_at TEXT, updated_at TEXT,
  error_code TEXT
);

CREATE TABLE thumbnails (
  id TEXT PRIMARY KEY,
  video_id TEXT, local_path TEXT,
  source_url TEXT, w INTEGER, h INTEGER,
  created_at TEXT
);

CREATE TABLE prefs (
  id INTEGER PRIMARY KEY CHECK (id=1),
  out_dir TEXT,
  audio_default TEXT,  -- mp3|flac|aac|ogg|wav
  video_default TEXT,  -- mp4|webm
  theme TEXT,          -- dark|light|system
  lang TEXT,           -- fr|en
  filename_tpl TEXT,
  norm_loudness INTEGER,
  telemetry INTEGER
);

CREATE TABLE license (
  id INTEGER PRIMARY KEY CHECK (id=1),
  token TEXT, plan TEXT, status TEXT,
  expires_at TEXT, last_checked_at TEXT,
  device_count INTEGER, device_limit INTEGER
);

CREATE TABLE feeds (           -- Podcasts RSS (optionnel)
  id TEXT PRIMARY KEY,
  url TEXT UNIQUE, title TEXT,
  last_sync_at TEXT
);

6) Comportements clés

Analyse : carte résultat (miniature, titre, durée, source, licence (info), uploader, formats).

Téléchargement audio (MP3 “0” par défaut), cover + ID3, normalisation (loudnorm) si activée.

Téléchargement vidéo : bestvideo+bestaudio ; remux MP4/WebM.

Queue : progression (%/kbps/ETA), actions, erreurs normalisées.

Bibliothèque : recherche/tri, ouvrir dossier, retag, Lire.

Player : play/pause/seek/rate/volume, sous-titres si présents.

Freemium : compteur visible ; paywall à 0.

Auto-update : vérif silencieuse ; “Mise à jour disponible”.

7) Sécurité & vie privée

Validation stricte des URLs ; exécution yt-dlp/ffmpeg en répertoire temp isolé.

Cookies : import opt-in (Netscape file / from-browser), chiffrés en local ; effaçables par l’utilisateur.

Pas d’upload média ; logs locaux ; télémétrie opt-in.

Clés : publique embarquée (vérif JWT), privée serveur only.

8) Accessibilité & performance

Clavier-only OK ; focus visible ; ARIA ; contraste AA+.

Animer transform/opacity ; éviter gros blurs ; listes virtuelles ; limiter re-renders.

9) Bibliothèques validées

UI : Tailwind, Radix, shadcn/ui, Framer Motion, lucide-react.

Player : libVLC (DLL + plugins\).

Téléchargement : yt-dlp.exe ; FFmpeg (LGPL).

Tags : TagLib / Mutagen (optionnel).

Infos : MediaInfo.

State : Zustand / Redux Toolkit.

DB : SQLite (Tauri).

Table/Liste : TanStack Table + React-Virtuoso.

Observabilité : Sentry desktop (sans PII).

10) Critères d’acceptation (MVP Windows)

Analyse : coller une URL de chaque plateforme (YT/SC/TK/TW/IG/X/RSS) → carte avec miniature, titre, durée (si dispo), source, licence (info), uploader, formats.

Télécharger audio (MP3 par défaut) → fichier créé, tags + cover présents, visible en Bibliothèque, lecture OK.

Télécharger vidéo (MP4 par défaut) → lecture OK dans player libVLC.

Queue : pause/reprise/annulation ; erreurs normalisées ; UI fluide.

Freemium : quota décrémente ; à 0 → paywall.

Licence : clé activée → offline-verify ; grace period OK.

Auto-update : détection + application sans perte.

Installation signée ; aucune alerte SmartScreen bloquante après réputation initiale.

11) Copies UX (extraits)

Disclaimer : “Vous êtes responsable de l’usage de l’application et de la vérification de vos droits sur les contenus téléchargés.”

Badge licence : “Licence : CC / Standard / Inconnue (information)”.

Quota Free : “Il vous reste X téléchargements gratuits. Débloquez l’illimité.”

Erreur : “Action impossible. Code : {ERROR_CODE}. Voir Diagnostics.”

12) Spécificités Windows

WebView2 : bootstrapper si absent.

libVLC : pack libvlc.dll, libvlccore.dll, plugins\ ; VLC_PLUGIN_PATH si utile.

FFmpeg/yt-dlp : resources\bin\win-{arch}\ ; vérifier SHA-256 au premier run ; mise à jour via backend ytdlp/latest.

Chemins : %LocalAppData% / %AppData% ; éviter Program Files pour écriture.

UAC : installation per-user.

Long paths : \\?\ si nécessaire.

13) Diagnostics & QA

Diagnostics (UI) : versions App/Tauri/yt-dlp/FFmpeg, OS/arch, présence libVLC, WebView2, logs récents (copiables).

Sentry : exceptions non fatales (sans PII).

Tests : inclure cas authentification/cookies (IG/Twitter/X) & Live Twitch.

14) Évolutions (hooks)

Podcasts RSS : auto-sync nouveaux épisodes, retag.

Améliorations Twitch Live : reprise automatique sur coupure (--hls-use-mpegts).

Mode conformité (opt-in) : masquage doux de contenus non libres (sans blocage).

15) “Done definition”

App signée, UI fluide, A11y validée, multi-plateformes visées supportées, téléchargements fiables, player stable, auto-update OK, freemium/paywall corrects, diagnostics utiles, copies légales visibles, dépendances OSS créditées.