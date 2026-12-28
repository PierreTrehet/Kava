import { previewXFormats } from './previewXFormats';
import { outputPath, previewName } from './conversion';
import {
  applyPlaylistChange,
  type PlaylistEdit,
  type PlaylistReceipt
} from './playlistChanges';
import type {
  AnalyzeUrlResponse,
  CommandStatus,
  ConversionJob,
  ConversionPreparation,
  ConversionPlanPayload,
  DefaultDownloadPaths,
  DiagnosticsInfo,
  DownloadJob,
  DownloadsSetFolderPayload,
  EnqueueDownloadPayload,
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
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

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
    itemIds: ['library-audio-1', 'library-audio-2'],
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
    path: 'C:\\Program Files\\Kava\\resources\\bin\\win-x64\\yt-dlp.exe',
    localVersion: '2026.12.12',
    latestVersion: includeRemote ? '2026.12.12' : null,
    status: 'ok',
    channel: 'stable',
    updateAvailable: false
  },
  ffmpeg: {
    present: true,
    source: 'bundled',
    path: 'C:\\Program Files\\Kava\\resources\\bin\\win-x64\\ffmpeg.exe',
    localVersion: 'ffmpeg 9.1',
    status: 'ok'
  },
  ffprobe: {
    present: true,
    source: 'bundled',
    localVersion: 'ffprobe version 9.1',
    status: 'ok'
  },
  mpv: {
    present: true,
    source: 'bundled',
    path: 'C:\\Program Files\\Kava\\resources\\bin\\win-x64\\mpv.exe',
    localVersion: 'mpv v0.42.0-269-gafd386480',
    status: 'ok'
  }
});

let preferencesState: PreferencesSnapshot = {
  audioDir: defaultPaths.audio,
  audioDirCustom: true,
  videoDir: defaultPaths.video,
  videoDirCustom: true,
  audioDefault: 'mp3',
  videoDefault: 'mp4',
  downloadQuality: 'high',
  parallelDownloads: 2,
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
    created_at: ago(9),
    updated_at: ago(2),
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
    created_at: ago(50),
    updated_at: ago(12),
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
    created_at: ago(116),
    updated_at: ago(113),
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
    created_at: ago(203),
    updated_at: ago(200),
    playlist_total: 0,
    playlist_completed: 0
  }
];

const diagnostics: DiagnosticsInfo = {
  app_version: '0.2.0',
  tauri_version: '2.13.1',
  os: 'Windows 11',
  yt_dlp: '2026.12.12',
  ffmpeg: '9.1',
  ffprobe: '9.1',
  mpv: 'v0.42.0-269-gafd386480'
};

const commandStatus: CommandStatus = { ok: true };

export const getBrowserAnalyzeUrlResponse = (
  url: string
): AnalyzeUrlResponse => {
  if (!url.trim()) {
    return { ok: false, reason: 'invalid url' };
  }

  const address = new URL(url);
  const host = address.hostname.toLowerCase().split('.').slice(-2).join('.');
  const source =
    host === 'soundcloud.com'
      ? 'soundcloud'
      : host === 'tiktok.com'
        ? 'tiktok'
        : host === 'instagram.com'
          ? 'instagram'
          : host === 'x.com' || host === 'twitter.com'
            ? 'twitter'
            : 'youtube';
  if (
    host === 'youtube.com' &&
    address.pathname === '/playlist' &&
    address.searchParams.get('list')
  ) {
    const items = libraryItems.slice(0, 4);
    const title = 'Kava Sessions';
    const entries = items.map((item, index) => ({
      id: item.videoId || item.id,
      index: index + 1,
      title: item.title,
      uploader: item.uploader ?? undefined,
      durationSec: item.durationSec ?? undefined,
      url: item.webpageUrl || 'https://example.org/' + item.id,
      thumbUrl: item.artworkPath ?? undefined
    }));
    const id = address.searchParams.get('list')!;
    return {
      ok: true,
      meta: {
        id,
        title,
        source,
        uploader: 'Kava',
        webpageUrl: url,
        formats: [],
        durationSec: items.reduce((sum, i) => sum + (i.durationSec || 0), 0)
      },
      playlist: { id, title, source, entries, count: entries.length }
    };
  }

  if (source === 'twitter' && /\/status\/\d+/.test(address.pathname)) {
    return {
      ok: true,
      meta: {
        id: 'preview-x',
        source,
        title: 'Kava Sessions',
        uploader: 'Atelier Kava',
        durationSec: 36,
        webpageUrl: url,
        formats: previewXFormats()
      }
    };
  }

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

// In-memory preview only. No remote media or user files are touched.
export function enqueueBrowserJob(payload: EnqueueDownloadPayload) {
  const id = crypto.randomUUID();
  const created = nowIso();
  queueJobs.push({
    id,
    url: payload.url,
    target: payload.target,
    source: payload.source ?? 'unknown',
    title: payload.meta?.title ?? payload.url,
    uploader: payload.meta?.uploader ?? undefined,
    thumb_url: payload.meta?.thumbUrl ?? undefined,
    duration_sec: payload.meta?.durationSec ?? undefined,
    state: 'queued',
    progress: 0,
    audio_fmt: payload.audioFmt,
    video_fmt: payload.videoFmt,
    fmt: payload.formatId,
    playlist_id: payload.playlistId,
    folder_id: payload.folderId,
    playlist_total: payload.playlist?.entries.length,
    playlist_completed: payload.playlist ? 0 : undefined,
    created_at: created,
    updated_at: created
  });
  return { id, ids: [id] };
}

export function controlBrowserJob(
  id: string,
  action: 'pause' | 'resume' | 'cancel' | 'remove'
) {
  const index = queueJobs.findIndex((job) => job.id === id);
  if (index < 0) throw new Error('Unknown preview job');
  const job = queueJobs[index];
  if (action === 'remove') queueJobs.splice(index, 1);
  else {
    job.state =
      action === 'pause' ? 'paused' : action === 'cancel' ? 'error' : 'queued';
    job.error = action === 'cancel' ? 'INTERRUPTED' : undefined;
    job.updated_at = nowIso();
  }
  return { ok: true };
}

export const getBrowserQueueSnapshot = (): QueueSnapshot => ({
  jobs: clone(queueJobs)
});

export const getBrowserDiagnostics = (): DiagnosticsInfo => clone(diagnostics);

export const getBrowserRuntimeHealth = (
  includeRemote = false
): RuntimeHealthSnapshot => clone(runtimeSnapshot(includeRemote));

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
    parallelDownloads:
      payload.parallelDownloads ?? preferencesState.parallelDownloads,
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

export function updateBrowserLink(id: string, patch: Partial<LibraryItemDTO>) {
  const entry = libraryItems.find((i) => i.id === id);
  if (!entry) throw new Error('Média introuvable.');
  Object.assign(entry, patch);
}
export function saveBrowserLink(
  link: import('./onlineMedia').Link,
  playlistId?: string,
  attachId?: string
) {
  const previous = libraryItems.find((i) =>
    attachId
      ? i.id === attachId
      : i.webpageUrl === link.url &&
        i.kind === link.kind &&
        i.part === link.part
  );
  const saved = {
    ...link,
    id: previous?.id ?? crypto.randomUUID(),
    createdAt: previous?.createdAt ?? nowIso()
  };
  if (previous) {
    previous.webpageUrl = link.url;
    previous.savedLink = true;
  } else
    libraryItems.unshift({
      ...saved,
      source: 'unknown',
      path: '',
      webpageUrl: link.url,
      savedLink: true
    });
  if (playlistId)
    applyBrowserChange({
      action: 'add',
      id: playlistId,
      ids: [saved.id],
      updatedAt: nowIso()
    });
  return saved;
}
export const getBrowserLibraryItems = (): LibraryItemDTO[] =>
  clone(libraryItems);

export const getBrowserLibraryPlaylists = (): LibraryPlaylistDTO[] =>
  clone(playlistState);

function applyBrowserChange(change: Parameters<typeof applyPlaylistChange>[2]) {
  const next = applyPlaylistChange(playlistState, libraryItems, change);
  playlistState = next.playlists;
  const byId = new Map(next.items.map((item) => [item.id, item]));
  next.items.forEach((entry, index) => {
    libraryItems[index] = entry;
  });
  for (const job of queueJobs) {
    const media = byId.get(job.id);
    if (media) {
      job.playlist_id = media.playlistId ?? undefined;
      job.playlist_name = media.playlistName ?? undefined;
    }
  }
}

export function mergeBrowserLibrary(
  data: Pick<import('./desktopBackup').LibraryBackup, 'favorites' | 'playlists'>
) {
  const updatedAt = nowIso();
  for (const list of data.playlists) {
    const prior = playlistState.find((row) => row.id === list.id);
    if (prior) {
      const ids = [...new Set([...list.itemIds, ...prior.itemIds])];
      applyBrowserChange({ action: 'add', id: list.id, ids, updatedAt });
      applyBrowserChange({ action: 'order', id: list.id, ids, updatedAt });
    } else
      applyBrowserChange({
        action: 'collect',
        id: list.id,
        ids: list.itemIds,
        name: list.name,
        updatedAt
      });
  }
  for (const id of data.favorites) browserFavorites.add(id);
}
export function editBrowserPlaylist(edit: PlaylistEdit): PlaylistReceipt {
  const prior =
    'id' in edit
      ? playlistState.find((item) => item.id === edit.id)
      : edit.action === 'classify' && !edit.create
        ? playlistState.find((item) => Object.hasOwn(edit.targets, item.id))
        : null;
  if ('id' in edit && !prior) throw new Error('Unknown playlist');
  const name =
    'name' in edit
      ? edit.name.trim()
      : (edit.action === 'classify' ? edit.create?.trim() : null) ||
        prior?.name;
  if (!name) throw new Error('Invalid name');
  const receipt = {
    id: prior?.id ?? crypto.randomUUID(),
    name,
    updatedAt: nowIso()
  };
  if (edit.action === 'classify') applyBrowserChange({ ...edit, ...receipt });
  else if ('ids' in edit)
    applyBrowserChange({ ...receipt, action: edit.action, ids: edit.ids });
  else applyBrowserChange({ ...receipt, action: edit.action });
  return receipt;
}

export const getBrowserLibraryFolders = (): LibraryFolder[] =>
  clone(folderState);

export function saveBrowserFolder(
  input: Pick<LibraryFolder, 'name' | 'kind' | 'path'> & { id?: string }
) {
  const existing = folderState.find((folder) => folder.id === input.id);
  if (input.id && !existing) throw new Error('Unknown folder');
  const path = input.path.trim();
  if (
    !path ||
    !input.name.trim() ||
    folderState.some(
      (f) => f.id !== input.id && f.path.toLowerCase() === path.toLowerCase()
    )
  )
    throw new Error('Invalid folder');
  const record: LibraryFolder = {
    id: existing?.id || crypto.randomUUID(),
    name: input.name.trim(),
    kind: input.kind,
    path,
    createdAt: existing?.createdAt || nowIso(),
    updatedAt: nowIso()
  };
  if (existing) Object.assign(existing, record);
  else folderState.push(record);
  for (const item of libraryItems)
    if (item.folderId === record.id) {
      item.folderName = record.name;
      item.folderPath = record.path;
      item.folderKind = record.kind;
    }
  for (const job of queueJobs)
    if (job.folder_id === record.id) {
      job.folder_name = record.name;
      job.folder_path = record.path;
      job.folder_kind = record.kind;
    }
  return clone(record);
}
export function deleteBrowserFolder(id: string) {
  const index = folderState.findIndex((folder) => folder.id === id);
  if (index < 0) throw new Error('Unknown folder');
  folderState.splice(index, 1);
  for (const item of libraryItems)
    if (item.folderId === id) {
      item.folderId = undefined;
      item.folderName = undefined;
      item.folderPath = undefined;
      item.folderKind = undefined;
    }
  for (const job of queueJobs)
    if (job.folder_id === id) {
      job.folder_id = undefined;
      job.folder_name = undefined;
      job.folder_path = undefined;
      job.folder_kind = undefined;
    }
  return getBrowserCommandStatus();
}
export function removeBrowserItems(ids: string[]) {
  const removed = new Set(ids);
  const key = 'kava.preview.text-tracks';
  const tracks = JSON.parse(localStorage.getItem(key) ?? '[]') as {
    mediaId: string;
  }[];
  localStorage.setItem(
    key,
    JSON.stringify(tracks.filter((row) => !removed.has(row.mediaId)))
  );
  for (let i = libraryItems.length - 1; i >= 0; i--)
    if (removed.has(libraryItems[i].id)) libraryItems.splice(i, 1);
  for (const id of ids) browserFavorites.delete(id);
  for (const playlist of playlistState)
    playlist.itemIds = playlist.itemIds.filter((id) => !removed.has(id));
  for (let i = queueJobs.length - 1; i >= 0; i--)
    if (removed.has(queueJobs[i].id)) queueJobs.splice(i, 1);
  return getBrowserCommandStatus();
}

export const getBrowserDefaultDownloadPaths = (): DefaultDownloadPaths =>
  clone(defaultPaths);

export const getBrowserCommandStatus = (): CommandStatus =>
  clone(commandStatus);

export const getBrowserPlaylistAssociation = (
  playlistId: string | null | undefined,
  ids: string[]
): PlaylistAssociationResponse => {
  const match = playlistState.find((playlist) => playlist.id === playlistId);
  if (playlistId && !match) throw new Error('Unknown playlist');
  applyBrowserChange({
    action: 'assign',
    id: playlistId ?? null,
    ids,
    updatedAt: nowIso()
  });
  return {
    playlistId: match?.id ?? null,
    playlistName: match?.name ?? null
  };
};

export const getBrowserFolderAssociation = ({
  id,
  folderId,
  path,
  kind
}: DownloadsSetFolderPayload): FolderAssociationResponse => {
  const match = folderState.find((folder) => folder.id === folderId);
  if (folderId && !match) throw new Error('Unknown folder');
  const item = libraryItems.find((entry) => entry.id === id);
  const name = (path || item?.path || '').split(/[\\/]/).pop();
  const directory =
    match?.path ??
    ((kind ?? item?.kind) === 'video'
      ? preferencesState.videoDir
      : preferencesState.audioDir);
  const resolvedPath = name ? directory + '\\' + name : null;
  if (item) {
    item.path = resolvedPath ?? item.path;
    item.folderId = match?.id;
    item.folderPath = match?.path;
    item.folderName = match?.name;
    item.folderKind = match?.kind;
  }
  const job = queueJobs.find((job) => job.id === id);
  if (job) {
    job.folder_id = match?.id;
    job.folder_path = match?.path;
    job.folder_name = match?.name;
    job.folder_kind = match?.kind;
    job.path = resolvedPath ?? job.path;
  }
  return {
    folderId: match?.id ?? null,
    folderName: match?.name ?? null,
    folderPath: match?.path ?? null,
    folderKind: match?.kind ?? null,
    resolvedPath
  };
};

const conversions: ConversionJob[] = [];
export const getBrowserConversionJobs = (): ConversionJob[] =>
  clone(conversions);
export const prepareBrowserConversion = (
  path: string
): ConversionPreparation => {
  const item = libraryItems.find((i) => i.path === path);
  const video = item?.kind === 'video';
  // The browser fixture includes a multilingual source. Native suggestions
  // and stream indices always come from FFprobe via convert_prepare.
  const streams: ConversionPreparation['meta']['streams'] = video
    ? [
        {
          index: 0,
          kind: 'video',
          codec: 'h264',
          width: 1920,
          height: 1080,
          fps: 30
        },
        {
          index: 1,
          kind: 'audio',
          codec: 'aac',
          is_default: true,
          label: 'FR'
        },
        { index: 2, kind: 'audio', codec: 'aac', label: 'EN' },
        { index: 3, kind: 'subtitle', codec: 'mov_text' }
      ]
    : [{ index: 0, kind: 'audio', codec: path.split('.').pop() }];
  const chapterCount = video ? 2 : 0;
  const subs = streams.some((s) => s.kind === 'subtitle');
  const suggestions: ConversionPreparation['suggestions'] = [];
  if (video) {
    for (const [id, label, container, video_codec, audio_codec] of [
      ['video_mp4_h264', 'MP4 (H.264 + AAC)', 'mp4', 'libx264', 'aac'],
      ['video_mkv_h265', 'MKV (H.265 + AAC)', 'mkv', 'libx265', 'aac'],
      ['video_webm_vp9', 'WebM (VP9 + Opus)', 'webm', 'libvpx-vp9', 'libopus']
    ]) {
      suggestions.push({
        id,
        label,
        kind: 'video',
        container,
        video_codec,
        audio_codec,
        mode: 'encode',
        supports_subtitles: subs,
        supports_chapters: chapterCount > 0
      });
    }
    for (const container of ['mp4', 'mkv']) {
      suggestions.push({
        id: 'copy_' + container,
        label: container.toUpperCase(),
        kind: 'video',
        container,
        mode: 'remux',
        supports_subtitles: subs,
        supports_chapters: chapterCount > 0
      });
    }
  }
  for (const [id, label, container, audio_codec] of [
    ['audio_mp3', 'MP3', 'mp3', 'libmp3lame'],
    ['audio_aac', 'AAC (M4A)', 'm4a', 'aac'],
    ['audio_opus', 'Opus', 'opus', 'libopus'],
    ['audio_flac', 'FLAC', 'flac', 'flac'],
    ['audio_wav', 'WAV (PCM)', 'wav', 'pcm_s16le']
  ]) {
    suggestions.push({
      id,
      label,
      kind: 'audio',
      container,
      audio_codec,
      mode: 'encode',
      supports_chapters: chapterCount > 0 && ['m4a', 'mp3'].includes(container)
    });
  }
  return {
    meta: {
      kind: video ? 'video' : 'audio',
      container: path.split('.').pop(),
      duration_sec: item?.durationSec ?? 0,
      artist: item?.uploader ?? '',
      title: item?.title ?? '',
      chapter_count: chapterCount,
      streams
    },
    suggestions
  };
};
export function enqueueBrowserConversion(plan: ConversionPlanPayload) {
  const item = libraryItems.find((i) => i.path === plan.sourcePath);
  const jobId = 'conversion-browser-' + crypto.randomUUID();
  conversions.push({
    id: jobId,
    status: 'queued',
    progress: 0,
    created_at: nowIso(),
    updated_at: nowIso(),
    overwrite: !!plan.out.overwrite,
    source_path: plan.sourcePath,
    source_kind: item?.kind ?? 'audio',
    target_container: plan.target.container,
    params_json: JSON.stringify(plan),
    desired_path: outputPath(
      plan.out.dir,
      previewName(
        plan.sourcePath,
        prepareBrowserConversion(plan.sourcePath).meta,
        plan.target.container,
        plan.out.template,
        jobId
      )
    )
  });
  return { jobId };
}
export function controlBrowserConversion(id: string, remove: boolean) {
  const index = conversions.findIndex((job) => job.id === id);
  if (index < 0) throw new Error('Unknown conversion');
  if (remove) conversions.splice(index, 1);
  else conversions[index].status = 'canceled';
  return getBrowserCommandStatus();
}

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

export const browserFavorites = new Set<string>();
