import type {
  AnalyzeUrlResponse,
  CommandStatus,
  ConversionJob,
  DefaultDownloadPaths,
  DiagnosticsInfo,
  DownloadJob,
  FolderAssociationResponse,
  LibraryFolder,
  PlaylistAssociationResponse,
  PreferencesSnapshot,
  PreferencesUpdatePayload,
  QueueSnapshot,
  RuntimeHealthSnapshot
} from '@/lib/ipc';
import type { LibraryItemDTO, LibraryPlaylistDTO } from '@/pages/Library/ipc';
import type { PlayerSnapshot } from '@/pages/Library/player-ipc';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const nowIso = () => new Date().toISOString();

const createArtwork = (title: string, accent: string, glow: string) =>
  `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(`
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 640">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${accent}" />
          <stop offset="100%" stop-color="${glow}" />
        </linearGradient>
      </defs>
      <rect width="640" height="640" rx="56" fill="url(#bg)" />
      <circle cx="488" cy="152" r="72" fill="rgba(255,235,178,0.92)" />
      <path d="M0 470c84-52 152-77 236-77 82 0 150 20 221 52 58 26 110 40 183 52v143H0z" fill="rgba(17,46,39,0.42)" />
      <path d="M104 418c34-40 64-86 96-160 27 16 42 45 54 86 8 27 20 53 34 77z" fill="rgba(16,76,62,0.92)" />
      <path d="M172 248c6-70 23-133 44-170 32 31 60 122 80 260h-25c-11-55-27-104-49-144-18 23-28 42-35 54z" fill="rgba(14,57,48,0.94)" />
      <text x="48" y="574" fill="rgba(255,255,255,0.92)" font-family="Manrope, Arial, sans-serif" font-size="52" font-weight="700">${title}</text>
    </svg>
  `)}`;

const defaultPaths: DefaultDownloadPaths = {
  audio: 'C:\\Users\\Public\\Music\\Kava',
  video: 'C:\\Users\\Public\\Videos\\Kava'
};

const folderState: LibraryFolder[] = [
  {
    id: 'folder-audio-tropical',
    name: 'Tropical',
    kind: 'audio',
    path: 'C:\\Users\\Public\\Music\\Kava\\Tropical',
    createdAt: '2026-04-02T10:00:00.000Z',
    updatedAt: '2026-04-07T09:10:00.000Z'
  },
  {
    id: 'folder-video-live',
    name: 'Live Sets',
    kind: 'video',
    path: 'C:\\Users\\Public\\Videos\\Kava\\Live Sets',
    createdAt: '2026-04-01T08:45:00.000Z',
    updatedAt: '2026-04-06T16:20:00.000Z'
  }
];

let playlistState: LibraryPlaylistDTO[] = [
  {
    id: 'playlist-tropics',
    name: 'Tropical Escape',
    itemIds: ['library-audio-1', 'library-audio-2', 'library-audio-4'],
    createdAt: '2026-04-01T08:00:00.000Z',
    updatedAt: '2026-04-07T12:00:00.000Z'
  },
  {
    id: 'playlist-focus',
    name: 'Studio Focus',
    itemIds: ['library-audio-3'],
    createdAt: '2026-04-04T10:30:00.000Z',
    updatedAt: '2026-04-04T10:30:00.000Z'
  }
];

const libraryItems: LibraryItemDTO[] = [
  {
    id: 'library-audio-1',
    videoId: 'yt-audio-1',
    source: 'youtube',
    sourceLabel: 'YouTube',
    kind: 'audio',
    title: 'Paradise Sunset',
    uploader: 'Tropic Wave',
    licenseLabel: 'Standard',
    path: 'C:\\Users\\Public\\Music\\Kava\\Tropical\\Paradise Sunset.mp3',
    artworkPath: createArtwork('Sunset', '#f0a33c', '#1f7f5e'),
    webpageUrl: 'https://www.youtube.com/watch?v=paradise-sunset',
    durationSec: 178,
    sizeBytes: 9120000,
    createdAt: '2026-04-07T16:12:00.000Z',
    playlistId: 'playlist-tropics',
    playlistName: 'Tropical Escape',
    folderId: 'folder-audio-tropical',
    folderName: 'Tropical',
    folderPath: 'C:\\Users\\Public\\Music\\Kava\\Tropical',
    folderKind: 'audio'
  },
  {
    id: 'library-audio-2',
    videoId: 'yt-audio-2',
    source: 'youtube',
    sourceLabel: 'YouTube',
    kind: 'audio',
    title: 'Ocean Breeze',
    uploader: 'Sunny Beats',
    licenseLabel: 'Creative Commons',
    path: 'C:\\Users\\Public\\Music\\Kava\\Tropical\\Ocean Breeze.mp3',
    artworkPath: createArtwork('Breeze', '#7ecfd2', '#1a5d59'),
    webpageUrl: 'https://www.youtube.com/watch?v=ocean-breeze',
    durationSec: 250,
    sizeBytes: 10400000,
    createdAt: '2026-04-06T14:22:00.000Z',
    playlistId: 'playlist-tropics',
    playlistName: 'Tropical Escape',
    folderId: 'folder-audio-tropical',
    folderName: 'Tropical',
    folderPath: 'C:\\Users\\Public\\Music\\Kava\\Tropical',
    folderKind: 'audio'
  },
  {
    id: 'library-audio-3',
    videoId: 'sc-audio-3',
    source: 'soundcloud',
    sourceLabel: 'SoundCloud',
    kind: 'audio',
    title: 'Night Drive Notes',
    uploader: 'Neon Harbor',
    licenseLabel: 'Standard',
    path: 'C:\\Users\\Public\\Music\\Kava\\Night Drive Notes.m4a',
    artworkPath: createArtwork('Drive', '#334e96', '#111b2f'),
    webpageUrl: 'https://soundcloud.com/neon-harbor/night-drive-notes',
    durationSec: 221,
    sizeBytes: 8340000,
    createdAt: '2026-04-05T21:05:00.000Z',
    playlistId: 'playlist-focus',
    playlistName: 'Studio Focus'
  },
  {
    id: 'library-video-1',
    videoId: 'yt-video-1',
    source: 'youtube',
    sourceLabel: 'YouTube',
    kind: 'video',
    title: 'Tropical House Live Set',
    uploader: 'Kava Sessions',
    licenseLabel: 'Standard',
    path: 'C:\\Users\\Public\\Videos\\Kava\\Live Sets\\Tropical House Live Set.mp4',
    artworkPath: createArtwork('Live', '#efc35d', '#295b49'),
    webpageUrl: 'https://www.youtube.com/watch?v=tropical-live-set',
    durationSec: 3725,
    sizeBytes: 285000000,
    createdAt: '2026-04-03T19:18:00.000Z',
    folderId: 'folder-video-live',
    folderName: 'Live Sets',
    folderPath: 'C:\\Users\\Public\\Videos\\Kava\\Live Sets',
    folderKind: 'video'
  }
];

const runtimeSnapshot = (includeRemote = false): RuntimeHealthSnapshot => ({
  checkedAt: nowIso(),
  remoteChecked: includeRemote,
  remoteError: null,
  ytDlp: {
    present: true,
    source: 'bundled',
    path: 'C:\\Program Files\\Kava\\resources\\bin\\yt-dlp.exe',
    localVersion: '2026.04.01',
    latestVersion: includeRemote ? '2026.04.01' : null,
    status: 'ok',
    channel: 'stable',
    updateAvailable: false,
    updateSupported: true
  },
  ffmpeg: {
    present: true,
    source: 'bundled',
    path: 'C:\\Program Files\\Kava\\resources\\bin\\ffmpeg.exe',
    localVersion: '2026-04-09',
    latestVersion: includeRemote ? '2026-04-10' : null,
    status: includeRemote ? 'update_available' : 'ok',
    updateAvailable: includeRemote,
    updateSupported: true
  },
  mpv: {
    present: true,
    source: 'bundled',
    path: 'C:\\Program Files\\Kava\\resources\\bin\\mpv.exe',
    localVersion: '2026-04-08',
    latestVersion: includeRemote ? '2026-04-10' : null,
    status: includeRemote ? 'update_available' : 'ok',
    updateAvailable: includeRemote,
    updateSupported: true
  }
});

const appUpdateSnapshot = () => ({
  checkedAt: nowIso(),
  currentVersion: '0.1.1',
  latestVersion: '0.1.2',
  status: 'update_available' as const,
  updateAvailable: true,
  updateSupported: true,
  remoteError: null,
  releaseUrl: 'https://github.com/PierreTrehet/Kava/releases/latest'
});

let preferencesState: PreferencesSnapshot = {
  audioDir: defaultPaths.audio,
  audioDirCustom: true,
  videoDir: defaultPaths.video,
  videoDirCustom: true,
  audioDefault: 'mp3',
  videoDefault: 'mp4',
  downloadQuality: 'high',
  theme: 'light',
  language: 'fr',
  languageAuto: true,
  updatesAuto: true,
  filenameTemplate: '%(title)s',
  normLoudness: null,
  telemetry: 0,
  savedAt: nowIso(),
  systemLanguage: 'fr'
};

let playerSnapshot: PlayerSnapshot = {
  path: '',
  kind: 'audio',
  state: 'idle',
  positionMs: 0,
  durationMs: 0,
  volume: 80,
  usingVlc: false,
  engine: 'mediaElement'
};

const queueJobs: DownloadJob[] = [
  {
    id: 'job-downloading-1',
    url: 'https://www.youtube.com/watch?v=tropical-live-set',
    source: 'youtube',
    target: 'audio',
    audio_fmt: 'mp3',
    state: 'downloading',
    progress: 68,
    rate_bps: 4100000,
    eta_sec: 14,
    video_id: 'yt-audio-new-1',
    title: 'Best of Tropical House Music 2026',
    uploader: 'Kava Sessions',
    license_label: 'Standard',
    thumb_url: createArtwork('House', '#f3b34a', '#22785e'),
    webpage_url: 'https://www.youtube.com/watch?v=tropical-live-set',
    fmt: 'mp3',
    duration_sec: 245,
    size_bytes: 10400000,
    created_at: '2026-04-08T14:22:00.000Z',
    updated_at: '2026-04-08T14:29:00.000Z',
    playlist_total: 0,
    playlist_completed: 0
  },
  {
    id: 'job-paused-1',
    url: 'https://soundcloud.com/ambient-coast/sea-mirror',
    source: 'soundcloud',
    target: 'audio',
    audio_fmt: 'aac',
    state: 'paused',
    progress: 29,
    rate_bps: 0,
    eta_sec: 42,
    video_id: 'sc-audio-new-2',
    title: 'Sea Mirror',
    uploader: 'Ambient Coast',
    license_label: 'Creative Commons',
    thumb_url: createArtwork('Sea', '#9fd7e4', '#235a66'),
    webpage_url: 'https://soundcloud.com/ambient-coast/sea-mirror',
    fmt: 'm4a',
    duration_sec: 196,
    size_bytes: 8300000,
    created_at: '2026-04-08T13:40:00.000Z',
    updated_at: '2026-04-08T14:18:00.000Z',
    playlist_total: 0,
    playlist_completed: 0
  },
  {
    id: 'library-audio-1',
    url: 'https://www.youtube.com/watch?v=paradise-sunset',
    source: 'youtube',
    target: 'audio',
    audio_fmt: 'mp3',
    state: 'done',
    progress: 100,
    rate_bps: 0,
    eta_sec: 0,
    video_id: 'yt-audio-1',
    title: 'Paradise Sunset',
    uploader: 'Tropic Wave',
    license_label: 'Standard',
    thumb_url: createArtwork('Sunset', '#f0a33c', '#1f7f5e'),
    webpage_url: 'https://www.youtube.com/watch?v=paradise-sunset',
    fmt: 'mp3',
    path: 'C:\\Users\\Public\\Music\\Kava\\Tropical\\Paradise Sunset.mp3',
    duration_sec: 178,
    size_bytes: 9120000,
    created_at: '2026-04-07T16:12:00.000Z',
    updated_at: '2026-04-07T16:15:00.000Z',
    playlist_total: 0,
    playlist_completed: 0,
    playlist_id: 'playlist-tropics',
    playlist_name: 'Tropical Escape',
    folder_id: 'folder-audio-tropical',
    folder_name: 'Tropical',
    folder_path: 'C:\\Users\\Public\\Music\\Kava\\Tropical',
    folder_kind: 'audio'
  },
  {
    id: 'job-error-1',
    url: 'https://www.youtube.com/watch?v=deep-focus-cut',
    source: 'youtube',
    target: 'video',
    video_fmt: 'mp4',
    state: 'error',
    progress: 12,
    rate_bps: 0,
    eta_sec: 0,
    error: 'NETWORK_ERROR',
    video_id: 'yt-video-new-4',
    title: 'Deep Focus Cut',
    uploader: 'Kava Sessions',
    license_label: 'Standard',
    thumb_url: createArtwork('Focus', '#7d8df6', '#283266'),
    webpage_url: 'https://www.youtube.com/watch?v=deep-focu-cut',
    fmt: 'mp4',
    duration_sec: 312,
    size_bytes: 81000000,
    created_at: '2026-04-08T11:08:00.000Z',
    updated_at: '2026-04-08T11:11:00.000Z',
    playlist_total: 0,
    playlist_completed: 0
  }
];

const diagnostics: DiagnosticsInfo = {
  app_version: '0.1.1',
  tauri_version: '1.7.2',
  os: 'Windows 11',
  yt_dlp: '2026.04.01',
  ffmpeg: '7.1-kava',
  mpv: '0.40.0'
};

const commandStatus: CommandStatus = { ok: true };

export const getBrowserAnalyzeUrlResponse = (
  url: string
): AnalyzeUrlResponse => {
  if (!url.trim()) {
    return { ok: false, reason: 'invalid url' };
  }

  const source = url.includes('soundcloud')
    ? 'soundcloud'
    : url.includes('tiktok')
      ? 'tiktok'
      : 'youtube';

  return {
    ok: true,
    meta: {
      id: 'mock-analysis-1',
      source,
      title: 'Tropical House Preview',
      uploader: 'Kava Sessions',
      durationSec: 225,
      licenseLabel: 'Standard',
      thumbUrl: createArtwork('Preview', '#efbf5b', '#2d8664'),
      webpageUrl: url,
      formats: [
        {
          formatId: '140',
          kind: 'audio',
          displayExt: 'm4a',
          audioCodec: 'aac',
          abr: 128,
          tbr: 128,
          isDrm: false,
          filesizeApprox: 6800000
        },
        {
          formatId: '251',
          kind: 'audio',
          displayExt: 'webm',
          audioCodec: 'opus',
          abr: 160,
          tbr: 160,
          isDrm: false,
          filesizeApprox: 7400000
        },
        {
          formatId: '22',
          kind: 'progressive',
          displayExt: 'mp4',
          videoCodec: 'h264',
          audioCodec: 'aac',
          width: 1280,
          height: 720,
          fps: 30,
          tbr: 1400,
          isDrm: false,
          filesizeApprox: 34800000
        },
        {
          formatId: '137',
          kind: 'video',
          displayExt: 'mp4',
          videoCodec: 'h264',
          width: 1920,
          height: 1080,
          fps: 30,
          tbr: 3100,
          isDrm: false,
          filesizeApprox: 82000000
        }
      ]
    }
  };
};

export const getBrowserQueueSnapshot = (): QueueSnapshot => ({
  jobs: clone(queueJobs)
});

export const getBrowserDiagnostics = (): DiagnosticsInfo => clone(diagnostics);

export const getBrowserRuntimeHealth = (
  includeRemote = false
): RuntimeHealthSnapshot => clone(runtimeSnapshot(includeRemote));

export const getBrowserAppUpdateStatus = () => clone(appUpdateSnapshot());

export const getBrowserPreferences = (): PreferencesSnapshot =>
  clone(preferencesState);

export const updateBrowserPreferences = (
  payload: PreferencesUpdatePayload
): PreferencesSnapshot => {
  preferencesState = {
    ...preferencesState,
    audioDir: payload.audioDir ?? preferencesState.audioDir,
    videoDir: payload.videoDir ?? preferencesState.videoDir,
    audioDefault: payload.audioDefault ?? preferencesState.audioDefault,
    videoDefault: payload.videoDefault ?? preferencesState.videoDefault,
    downloadQuality:
      payload.downloadQuality ?? preferencesState.downloadQuality,
    theme: payload.theme ?? preferencesState.theme,
    language: payload.lang ?? preferencesState.language,
    languageAuto: payload.langAuto ?? preferencesState.languageAuto,
    updatesAuto: payload.updatesAuto ?? preferencesState.updatesAuto,
    filenameTemplate:
      payload.filenameTemplate ?? preferencesState.filenameTemplate,
    normLoudness: payload.normLoudness ?? preferencesState.normLoudness,
    telemetry: payload.telemetry ?? preferencesState.telemetry,
    savedAt: nowIso()
  };
  return clone(preferencesState);
};

export const getBrowserLibraryItems = (): LibraryItemDTO[] =>
  clone(libraryItems);

export const getBrowserLibraryPlaylists = (): LibraryPlaylistDTO[] =>
  clone(playlistState);

export const saveBrowserLibraryPlaylists = (
  playlists: LibraryPlaylistDTO[]
) => {
  playlistState = clone(playlists);
};

export const getBrowserLibraryFolders = (): LibraryFolder[] =>
  clone(folderState);

export const getBrowserDefaultDownloadPaths = (): DefaultDownloadPaths =>
  clone(defaultPaths);

export const getBrowserCommandStatus = (): CommandStatus =>
  clone(commandStatus);

export const getBrowserPlaylistAssociation = (
  playlistId?: string | null
): PlaylistAssociationResponse => {
  const match = playlistState.find((playlist) => playlist.id === playlistId);
  return {
    playlistId: match?.id ?? null,
    playlistName: match?.name ?? null
  };
};

export const getBrowserFolderAssociation = (
  folderId?: string | null
): FolderAssociationResponse => {
  const match = folderState.find((folder) => folder.id === folderId);
  return {
    folderId: match?.id ?? null,
    folderName: match?.name ?? null,
    folderPath: match?.path ?? null,
    folderKind: match?.kind ?? null,
    resolvedPath: match?.path ?? null
  };
};

export const getBrowserConversionJobs = (): ConversionJob[] => [];

export const getBrowserPlayerState = (): PlayerSnapshot =>
  clone(playerSnapshot);

export const setBrowserPlayerState = (
  next: Partial<PlayerSnapshot>
): PlayerSnapshot => {
  playerSnapshot = {
    ...playerSnapshot,
    ...next
  };
  return clone(playerSnapshot);
};
