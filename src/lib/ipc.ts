import { Channel, isTauri } from '@tauri-apps/api/core';
import { invokeCommand } from '@/lib/invokeCommand';

export type AnalyzeUrlPayload = {
  url: string;
  cookiesProfile?: string;
};

export type AnalyzeUrlResponse = {
  ok: boolean;
  meta?: MediaMeta;
  playlist?: PlaylistMeta;
  reason?: string;
};

export type MediaFormatKind =
  'audio' | 'video' | 'progressive' | 'subtitle' | 'other';

export type MediaFormat = {
  formatId: string;
  kind: MediaFormatKind;
  displayExt?: string;
  audioCodec?: string;
  videoCodec?: string;
  width?: number;
  height?: number;
  fps?: number;
  tbr?: number;
  abr?: number;
  vbr?: number;
  filesize?: number;
  filesizeApprox?: number;
  formatNote?: string;
  dynamicRange?: string;
  language?: string;
  protocol?: string;
  audioChannels?: number;
  isDrm: boolean;
  containerExt?: string;
};

export type MediaMeta = {
  id: string;
  source:
    | 'youtube'
    | 'soundcloud'
    | 'tiktok'
    | 'twitch'
    | 'instagram'
    | 'twitter'
    | 'rss';
  title: string;
  uploader: string;
  durationSec?: number;
  licenseLabel?: string;
  thumbUrl?: string;
  formats: MediaFormat[];
  webpageUrl: string;
};

export type PlaylistMeta = {
  id: string;
  title: string;
  source: MediaMeta['source'] | 'unknown';
  count: number;
  entries: PlaylistEntryMeta[];
  uploader?: string;
  thumbUrl?: string;
};

export type PlaylistEntryMeta = {
  formats?: MediaFormat[];
  id: string;
  audioIssue?: 'music' | 'missing';
  title: string;
  url: string;
  durationSec?: number;
  uploader?: string;
  thumbUrl?: string;
  index?: number;
};

export async function analyzeUrl(payload: AnalyzeUrlPayload) {
  return invokeCommand<AnalyzeUrlResponse>(
    'analyze_url',
    { payload },
    (mocks) => mocks.getBrowserAnalyzeUrlResponse(payload.url)
  );
}

export type EnqueueDownloadPayload = {
  playlistId?: string;
  folderId?: string;
  url: string;
  source?: MediaMeta['source'];
  target: 'audio' | 'video';
  formatId?: string;
  audioFmt?: 'mp3' | 'flac' | 'aac' | 'ogg' | 'wav' | 'opus';
  videoFmt?: 'mp4' | 'webm' | 'mkv';
  outTemplate?: string;
  meta?: EnqueueDownloadMeta;
  playlist?: EnqueueDownloadPlaylist;
};

export type EnqueueDownloadMeta = {
  videoId?: string | null;
  title?: string | null;
  uploader?: string | null;
  durationSec?: number | null;
  licenseLabel?: string | null;
  thumbUrl?: string | null;
};

export type EnqueueDownloadPlaylist = {
  id?: string | null;
  title?: string | null;
  entries: EnqueueDownloadPlaylistEntry[];
  uploader?: string | null;
  thumbUrl?: string | null;
};

export type EnqueueDownloadPlaylistEntry = {
  videoId?: string | null;
  url: string;
  title?: string | null;
  uploader?: string | null;
  durationSec?: number | null;
  licenseLabel?: string | null;
  thumbUrl?: string | null;
  index?: number | null;
};

export async function enqueueDownload(payload: EnqueueDownloadPayload) {
  return invokeCommand<{ id: string; ids: string[] }>(
    'enqueue_download',
    { payload },
    (mocks) => mocks.enqueueBrowserJob(payload)
  );
}

export function previousSelection(job: string) {
  return invokeCommand<import('./intakeRetry').RetryMember[]>(
    'intake_retry_selection',
    { job },
    () => []
  );
}

export function retryPart(
  job: string,
  part: number,
  payload: EnqueueDownloadPayload
) {
  return invokeCommand<{ id: string; ids: string[] }>(
    'intake_retry_part',
    { job, part, payload },
    (mocks) => mocks.enqueueBrowserJob(payload)
  );
}

export type JobState =
  | 'queued'
  | 'probing'
  | 'downloading'
  | 'postproc'
  | 'done'
  | 'error'
  | 'paused';

export type JobError =
  | 'LICENSE_UNKNOWN'
  | 'YTDLP_ERROR'
  | 'FFMPEG_BLOCKED'
  | 'FFPROBE_MISSING'
  | 'YTDLP_MISSING'
  | 'SOURCE_REFUSED'
  | 'SERVICE_UNAVAILABLE'
  | 'FORMAT_UNAVAILABLE'
  | 'SOURCE_CHANGED'
  | 'AUDIO_UNAVAILABLE'
  | 'PLAYLIST_INCOMPLETE'
  | 'POSTPROCESSING_FAILED'
  | 'NETWORK_ERROR'
  | 'DISK_FULL'
  | 'FFMPEG_MISSING'
  | 'VLC_MISSING'
  | 'UPDATE_REQUIRED'
  | 'PERMISSION_DENIED'
  | 'PATH_INVALID'
  | 'INTERRUPTED'
  | 'RECOVERED'
  | 'SAVE_FAILED'
  | 'AUTH_REQUIRED';

export type Source = MediaMeta['source'] | 'unknown';

export type DownloadJob = {
  id: string;
  url: string;
  source: Source;
  target: 'audio' | 'video';
  audio_fmt?: EnqueueDownloadPayload['audioFmt'];
  video_fmt?: EnqueueDownloadPayload['videoFmt'];
  state: JobState;
  progress: number;
  rate_bps?: number;
  eta_sec?: number;
  error?: JobError;
  video_id?: string;
  title?: string;
  uploader?: string;
  license_label?: string;
  thumb_url?: string;
  webpage_url?: string;
  fmt?: string;
  path?: string;
  duration_sec?: number;
  size_bytes?: number;
  playlist_total?: number;
  playlist_completed?: number;
  playlist_items?: string;
  created_at: string;
  updated_at: string;
  playlist_id?: string;
  playlist_name?: string;
  folder_id?: string;
  folder_name?: string;
  folder_path?: string;
  folder_kind?: 'audio' | 'video' | 'mixed';
};

export type QueueSnapshot = {
  jobs: DownloadJob[];
};

export type CommandStatus = {
  ok: boolean;
};

export type QueueEventPayload = (
  { job: DownloadJob } | { jobs: DownloadJob[] }
) & {
  removed: boolean;
};

export type ConversionProbeStream = {
  index: number;
  is_default?: boolean;
  label?: string;
  kind: string;
  codec?: string;
  codec_long?: string;
  bitrate?: number;
  channels?: number;
  sample_rate?: number;
  width?: number;
  height?: number;
  fps?: number;
};

export type ConversionProbeMeta = {
  kind: 'audio' | 'video' | 'unknown';
  container?: string;
  duration_sec?: number;
  bitrate?: number;
  size_bytes?: number;
  title?: string;
  artist?: string;
  album?: string;
  streams: ConversionProbeStream[];
  chapter_count?: number;
  cover_stream?: number | null;
};

export type ConversionSuggestion = {
  id: string;
  label: string;
  kind: 'audio' | 'video';
  container: string;
  video_codec?: string;
  audio_codec?: string;
  mode: 'encode' | 'remux';
  supports_subtitles?: boolean;
  supports_chapters?: boolean;
};

export type ConversionPreparation = {
  meta: ConversionProbeMeta;
  suggestions: ConversionSuggestion[];
};

export type ConversionTargetParamsPayload = {
  videoPreset?: string;
  videoCrf?: number;
  videoBitrate?: number;
  maxHeight?: number;
  fps?: number;
  audioBitrate?: number;
  audioVbrQuality?: number;
  sampleRate?: number;
  channels?: number;
};

export type ConversionTargetPayload = {
  container: string;
  vcodec?: string;
  acodec?: string;
  params?: ConversionTargetParamsPayload;
};

export type ConversionOptionsPayload = {
  remux?: boolean;
  loudnorm?: boolean;
  copySubs?: boolean;
  copyChapters?: boolean;
  audioStream?: number;
  maxHeight?: number;
  fps?: number;
  crf?: number;
  preset?: string;
  abitrate?: number;
  vbrq?: number;
  ar?: number;
  channels?: number;
};

export type ConversionOutputPayload = {
  dir: string;
  template: string;
  overwrite?: boolean;
};

export type ConversionPlanPayload = {
  sourcePath: string;
  target: ConversionTargetPayload;
  out: ConversionOutputPayload;
  options?: ConversionOptionsPayload;
  batch?: {
    id: string;
    profile: ConversionProfile;
    estimatedBytes?: number;
  };
};

export type ConversionProfile = {
  name: string;
  format: 'phone' | 'mp4' | 'mp3' | 'm4a';
  height: number;
  audioBitrate: number;
  maxBytes?: number;
};

export type ConversionJob = {
  id: string;
  source_path: string;
  desired_path: string;
  output_path?: string | null;
  params_json: string;
  status: 'queued' | 'running' | 'paused' | 'error' | 'done' | 'canceled';
  progress: number;
  rate_bps?: number | null;
  eta_sec?: number | null;
  stage?: string | null;
  log_excerpt?: string | null;
  created_at: string;
  updated_at: string;
  error_message?: string | null;
  duration_sec?: number | null;
  size_bytes?: number | null;
  overwrite: boolean;
  source_kind: string;
  target_container: string;
};

export type ConversionEventPayload = {
  job: ConversionJob;
  removed: boolean;
};

export type DiagnosticsInfo = {
  app_version: string;
  tauri_version: string;
  os: string;
  yt_dlp: string;
  ffmpeg: string;
  ffprobe: string;
  mpv: string;
};

export type RuntimeBinarySource = 'runtime' | 'bundled' | 'system' | 'missing';

export type RuntimeHealthStatus =
  'ok' | 'missing' | 'update_available' | 'error';

export type RuntimeBinaryHealth = {
  present: boolean;
  source: RuntimeBinarySource;
  path?: string | null;
  localVersion?: string | null;
  status: RuntimeHealthStatus;
};

export type RuntimeYtDlpHealth = RuntimeBinaryHealth & {
  latestVersion?: string | null;
  channel: string;
  updateAvailable: boolean;
};

export type RuntimeHealthSnapshot = {
  checkedAt: string;
  remoteChecked: boolean;
  remoteError?: string | null;
  ytDlp: RuntimeYtDlpHealth;
  ffmpeg: RuntimeBinaryHealth;
  ffprobe: RuntimeBinaryHealth;
  mpv: RuntimeBinaryHealth;
};

export type SystemInfo = Pick<
  DiagnosticsInfo,
  'app_version' | 'tauri_version' | 'os'
>;

export async function getSystemInfo() {
  return invokeCommand<SystemInfo>('system_info', undefined, (mocks) =>
    mocks.getBrowserDiagnostics()
  );
}

export async function getDiagnostics() {
  return invokeCommand<DiagnosticsInfo>('diagnostics_get', undefined, (mocks) =>
    mocks.getBrowserDiagnostics()
  );
}

export async function checkRuntimeHealth(payload?: {
  includeRemote?: boolean;
}) {
  return invokeCommand<RuntimeHealthSnapshot>(
    'system_check_runtime',
    {
      payload: { includeRemote: payload?.includeRemote ?? false }
    },
    (mocks) => mocks.getBrowserRuntimeHealth(payload?.includeRemote ?? false)
  );
}

export type UpdateProgress = {
  bytes: number;
  total: number | null;
  verifying: boolean;
};

export type PackageKey = 'ytDlp' | 'ffmpeg' | 'mpv' | 'kava';
export type MaintenanceMode = 'automatic' | 'check' | 'install' | 'status';
export type MaintenanceEvent = {
  group: PackageKey;
  phase: 'checking' | 'downloading' | 'verifying';
  progress: UpdateProgress | null;
};
export type MaintenanceReport = {
  packages: Partial<
    Record<
      PackageKey,
      {
        checkedAt: number | null;
        available: boolean;
        latest: string | null;
        error: string | null;
      }
    >
  >;
  nextCheckAt: number | null;
  pendingVersion: string | null;
  installFailed: boolean;
  canStageApp: boolean;
  appUpdate: UpdateStatusSnapshot | null;
  updated: PackageKey[];
  checked: PackageKey[];
};
export function maintainPackages(
  mode: MaintenanceMode,
  onProgress: (value: MaintenanceEvent) => void
) {
  return invokeCommand<MaintenanceReport>('system_maintenance', {
    mode,
    onProgress: new Channel(onProgress)
  });
}

export function cancelUpdate() {
  return invokeCommand<boolean>('system_cancel_update');
}

export async function updateYtdlpRuntime(
  onProgress: (value: UpdateProgress) => void
) {
  return invokeCommand<RuntimeHealthSnapshot>(
    'system_update_ytdlp',
    isTauri() ? { onProgress: new Channel(onProgress) } : undefined,
    (mocks) => mocks.getBrowserRuntimeHealth(true)
  );
}

export async function getQueueSnapshot() {
  return invokeCommand<QueueSnapshot>(
    'get_queue_snapshot',
    undefined,
    (mocks) => mocks.getBrowserQueueSnapshot()
  );
}

export async function openPath(path: string) {
  return invokeCommand<CommandStatus>('shell_open_path', { path }, (mocks) =>
    mocks.getBrowserCommandStatus()
  );
}

export async function convertPrepare(path: string) {
  return invokeCommand<ConversionPreparation>(
    'convert_prepare',
    {
      payload: { path }
    },
    (mocks) => mocks.prepareBrowserConversion(path)
  );
}

export async function convertEnqueue(plan: ConversionPlanPayload) {
  return invokeCommand<{ jobId: string }>(
    'convert_enqueue',
    { plan },
    (mocks) => mocks.enqueueBrowserConversion(plan)
  );
}

export async function convertControl(
  jobId: string,
  cmd: 'pause' | 'resume' | 'cancel'
) {
  return invokeCommand<CommandStatus>(
    'convert_control',
    { payload: { jobId, cmd } },
    (mocks) => mocks.controlBrowserConversion(jobId, false)
  );
}

export async function convertRemove(jobId: string) {
  return invokeCommand<CommandStatus>(
    'convert_remove',
    { payload: { jobId } },
    (mocks) => mocks.controlBrowserConversion(jobId, true)
  );
}

export async function convertList() {
  return invokeCommand<ConversionJob[]>('convert_list', undefined, (mocks) =>
    mocks.getBrowserConversionJobs()
  );
}

export async function pauseJob(payload: { id: string }) {
  return invokeCommand<CommandStatus>('pause_job', { payload }, (mocks) =>
    mocks.controlBrowserJob(payload.id, 'pause')
  );
}

export async function resumeJob(payload: { id: string }) {
  return invokeCommand<CommandStatus>('resume_job', { payload }, (mocks) =>
    mocks.controlBrowserJob(payload.id, 'resume')
  );
}

export async function cancelJob(payload: { id: string }) {
  return invokeCommand<CommandStatus>('cancel_job', { payload }, (mocks) =>
    mocks.controlBrowserJob(payload.id, 'cancel')
  );
}

export async function removeJob(payload: { id: string; deleteFile?: boolean }) {
  return invokeCommand<CommandStatus>('remove_job', { payload }, (mocks) =>
    mocks.controlBrowserJob(payload.id, 'remove')
  );
}

export type DownloadsSetPlaylistPayload = (
  { id: string } | { ids: string[] }
) & {
  playlistId?: string | null;
};

export type PlaylistAssociationResponse = {
  playlistId?: string | null;
  playlistName?: string | null;
};

export async function setDownloadPlaylist(
  payload: DownloadsSetPlaylistPayload
) {
  return invokeCommand<PlaylistAssociationResponse>(
    'downloads_set_playlist',
    { payload },
    (mocks) =>
      mocks.getBrowserPlaylistAssociation(
        payload.playlistId,
        'ids' in payload ? payload.ids : [payload.id]
      )
  );
}

export type DownloadsSetFolderPayload = {
  id: string;
  folderId?: string | null;
  path?: string | null;
  kind?: 'audio' | 'video' | 'mixed' | null;
};

export type FolderAssociationResponse = {
  folderId?: string | null;
  folderName?: string | null;
  folderPath?: string | null;
  folderKind?: 'audio' | 'video' | 'mixed' | null;
  folderCreatedAt?: string | null;
  folderUpdatedAt?: string | null;
  resolvedPath?: string | null;
};

export async function setDownloadFolder(payload: DownloadsSetFolderPayload) {
  return invokeCommand<FolderAssociationResponse>(
    'downloads_set_folder',
    { payload },
    (mocks) => mocks.getBrowserFolderAssociation(payload)
  );
}

export type LibraryFolder = {
  id: string;
  name: string;
  kind: 'audio' | 'video' | 'mixed';
  path: string;
  createdAt: string;
  updatedAt: string;
};

export async function fetchLibraryFolders() {
  return invokeCommand<LibraryFolder[]>(
    'library_get_folders',
    undefined,
    (mocks) => mocks.getBrowserLibraryFolders()
  );
}

export type CreateLibraryFolderPayload = {
  name: string;
  kind: 'audio' | 'video' | 'mixed';
  path: string;
};

export async function createLibraryFolder(payload: CreateLibraryFolderPayload) {
  return invokeCommand<LibraryFolder>(
    'library_create_folder',
    { payload },
    (mocks) => mocks.saveBrowserFolder(payload)
  );
}

export type UpdateLibraryFolderPayload = {
  id: string;
  name: string;
  kind: 'audio' | 'video' | 'mixed';
  path: string;
};

export async function updateLibraryFolder(payload: UpdateLibraryFolderPayload) {
  return invokeCommand<LibraryFolder>(
    'library_update_folder',
    { payload },
    (mocks) => mocks.saveBrowserFolder(payload)
  );
}

export async function deleteLibraryFolder(payload: { id: string }) {
  return invokeCommand<CommandStatus>(
    'library_delete_folder',
    { payload },
    (mocks) => mocks.deleteBrowserFolder(payload.id)
  );
}

export type DefaultDownloadPaths = {
  audio: string;
  video: string;
};

export async function getDefaultDownloadPaths() {
  return invokeCommand<DefaultDownloadPaths>(
    'library_get_default_paths',
    undefined,
    (mocks) => mocks.getBrowserDefaultDownloadPaths()
  );
}

export type PreferencesSnapshot = {
  audioDir: string;
  audioDirCustom: boolean;
  videoDir: string;
  videoDirCustom: boolean;
  audioDefault?: string | null;
  videoDefault?: string | null;
  downloadQuality: string;
  parallelDownloads: number;
  theme?: string | null;
  language: string;
  languageAuto: boolean;
  updatesAuto: boolean;
  filenameTemplate?: string | null;
  normLoudness?: number | null;
  telemetry?: number | null;
  savedAt?: string | null;
  systemLanguage: string;
};

export type PreferencesUpdatePayload = {
  audioDir?: string;
  videoDir?: string;
  audioDefault?: string;
  videoDefault?: string;
  downloadQuality?: string;
  parallelDownloads?: number;
  theme?: string;
  lang?: string;
  langAuto?: boolean;
  updatesAuto?: boolean;
  filenameTemplate?: string;
  normLoudness?: number;
  telemetry?: number;
};

export async function getPreferences() {
  return invokeCommand<PreferencesSnapshot>('prefs_get', undefined, (mocks) =>
    mocks.getBrowserPreferences()
  );
}

export async function updatePreferences(payload: PreferencesUpdatePayload) {
  return invokeCommand<PreferencesSnapshot>('prefs_set', { payload }, (mocks) =>
    mocks.updateBrowserPreferences(payload)
  );
}

export type LicenseStatusSnapshot = {
  status: string;
  plan: string;
  tokenPresent: boolean;
  expiresAt?: string | null;
  lastCheckedAt?: string | null;
  deviceCount?: number | null;
  deviceLimit?: number | null;
  email?: string | null;
  quotaRemaining?: number | null;
  quotaLimit?: number | null;
};

export type LicenseActivatePayload = {
  key: string;
  email?: string;
};

export async function getLicenseStatus() {
  return invokeCommand<LicenseStatusSnapshot>(
    'license_status',
    undefined,
    () => ({
      status: 'mock',
      plan: 'free',
      tokenPresent: false,
      quotaRemaining: 10,
      quotaLimit: 10
    })
  );
}

export async function activateLicense(payload: LicenseActivatePayload) {
  return invokeCommand<LicenseStatusSnapshot>(
    'license_activate',
    { payload },
    () => ({
      status: 'active',
      plan: payload.key.startsWith('LIFE-') ? 'lifetime' : 'monthly',
      tokenPresent: true,
      email: payload.email ?? 'demo@kava.app'
    })
  );
}

export async function verifyLicense() {
  return invokeCommand<LicenseStatusSnapshot>(
    'license_verify',
    undefined,
    () => ({
      status: 'mock',
      plan: 'free',
      tokenPresent: false,
      quotaRemaining: 10,
      quotaLimit: 10
    })
  );
}

export async function removeLicense() {
  return invokeCommand<LicenseStatusSnapshot>(
    'license_remove',
    undefined,
    () => ({
      status: 'removed',
      plan: 'free',
      tokenPresent: false
    })
  );
}

export type UpdateStatusSnapshot = {
  status: 'update_available' | 'up_to_date';
  currentVersion: string;
  availableVersion: string;
  canDownload: boolean;
};

export function checkForUpdatesNow() {
  return invokeCommand<UpdateStatusSnapshot>('system_check_update');
}

export function downloadAppUpdate(
  version: string,
  onProgress: (value: UpdateProgress) => void
) {
  return invokeCommand<string>('system_download_update', {
    version,
    onProgress: new Channel(onProgress)
  });
}

export function showReleases() {
  return invokeCommand<void>('system_show_releases');
}

export async function openLogsFolder() {
  return invokeCommand<CommandStatus>('system_open_logs', undefined, (mocks) =>
    mocks.getBrowserCommandStatus()
  );
}
