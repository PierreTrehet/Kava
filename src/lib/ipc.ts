import { invoke } from '@tauri-apps/api/tauri';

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
  | 'audio'
  | 'video'
  | 'progressive'
  | 'subtitle'
  | 'other';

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
  id: string;
  title: string;
  url: string;
  durationSec?: number;
  uploader?: string;
  thumbUrl?: string;
  index?: number;
};

export async function analyzeUrl(payload: AnalyzeUrlPayload) {
  return invoke<AnalyzeUrlResponse>('analyze_url', { payload });
}

export type EnqueueDownloadPayload = {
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
  return invoke<{ id: string; ids: string[] }>('enqueue_download', { payload });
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
  | 'NETWORK_ERROR'
  | 'DISK_FULL'
  | 'FFMPEG_MISSING'
  | 'VLC_MISSING'
  | 'UPDATE_REQUIRED'
  | 'PERMISSION_DENIED'
  | 'PATH_INVALID'
  | 'INTERRUPTED'
  | 'AUTH_REQUIRED';

export type Source = MediaMeta['source'] | 'unknown';

export type DownloadJob = {
  id: string;
  url: string;
  source: Source;
  target: 'audio' | 'video';
  audio_fmt?: 'mp3' | 'flac' | 'aac' | 'ogg' | 'wav';
  video_fmt?: 'mp4' | 'webm';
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

export type QueueEventPayload = {
  job: DownloadJob;
  removed: boolean;
};

export type ConversionProbeStream = {
  index: number;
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
};

export type ConversionSuggestion = {
  id: string;
  label: string;
  kind: 'audio' | 'video';
  container: string;
  video_codec?: string;
  audio_codec?: string;
  mode: 'encode' | 'remux';
};

export type ConversionPreparation = {
  meta: ConversionProbeMeta;
  suggestions: ConversionSuggestion[];
};

export type ConversionTargetParamsPayload = {
  videoPreset?: string;
  videoCrf?: number;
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
  mpv: string;
};

export type RuntimeBinarySource = 'runtime' | 'bundled' | 'system' | 'missing';

export type RuntimeHealthStatus =
  | 'ok'
  | 'missing'
  | 'update_available'
  | 'error';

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
  mpv: RuntimeBinaryHealth;
};

export async function getDiagnostics() {
  return invoke<DiagnosticsInfo>('diagnostics_get');
}

export async function checkRuntimeHealth(payload?: {
  includeRemote?: boolean;
}) {
  return invoke<RuntimeHealthSnapshot>('system_check_runtime', {
    payload: { includeRemote: payload?.includeRemote ?? false }
  });
}

export async function updateYtdlpRuntime() {
  return invoke<RuntimeHealthSnapshot>('system_update_ytdlp');
}

export async function getQueueSnapshot() {
  return invoke<QueueSnapshot>('get_queue_snapshot');
}

export async function openPath(path: string) {
  return invoke<CommandStatus>('shell_open_path', { path });
}

export async function convertPrepare(path: string) {
  return invoke<ConversionPreparation>('convert_prepare', {
    payload: { path }
  });
}

export async function convertEnqueue(plan: ConversionPlanPayload) {
  return invoke<{ jobId: string }>('convert_enqueue', { plan });
}

export async function convertControl(
  jobId: string,
  cmd: 'pause' | 'resume' | 'cancel'
) {
  return invoke<CommandStatus>('convert_control', { payload: { jobId, cmd } });
}

export async function convertRemove(jobId: string) {
  return invoke<CommandStatus>('convert_remove', { payload: { jobId } });
}

export async function convertList() {
  return invoke<ConversionJob[]>('convert_list');
}

export async function pauseJob(payload: { id: string }) {
  return invoke<CommandStatus>('pause_job', { payload });
}

export async function resumeJob(payload: { id: string }) {
  return invoke<CommandStatus>('resume_job', { payload });
}

export async function cancelJob(payload: { id: string }) {
  return invoke<CommandStatus>('cancel_job', { payload });
}

export async function removeJob(payload: { id: string; deleteFile?: boolean }) {
  return invoke<CommandStatus>('remove_job', { payload });
}

export type DownloadsSetPlaylistPayload = {
  id: string;
  playlistId?: string | null;
};

export type PlaylistAssociationResponse = {
  playlistId?: string | null;
  playlistName?: string | null;
};

export async function setDownloadPlaylist(
  payload: DownloadsSetPlaylistPayload
) {
  return invoke<PlaylistAssociationResponse>('downloads_set_playlist', {
    payload
  });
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
  return invoke<FolderAssociationResponse>('downloads_set_folder', { payload });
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
  return invoke<LibraryFolder[]>('library_get_folders');
}

export type CreateLibraryFolderPayload = {
  name: string;
  kind: 'audio' | 'video' | 'mixed';
  path: string;
};

export async function createLibraryFolder(payload: CreateLibraryFolderPayload) {
  return invoke<LibraryFolder>('library_create_folder', { payload });
}

export type UpdateLibraryFolderPayload = {
  id: string;
  name: string;
  kind: 'audio' | 'video' | 'mixed';
  path: string;
};

export async function updateLibraryFolder(payload: UpdateLibraryFolderPayload) {
  return invoke<LibraryFolder>('library_update_folder', { payload });
}

export async function deleteLibraryFolder(payload: { id: string }) {
  return invoke<CommandStatus>('library_delete_folder', { payload });
}

export type DefaultDownloadPaths = {
  audio: string;
  video: string;
};

export async function getDefaultDownloadPaths() {
  return invoke<DefaultDownloadPaths>('library_get_default_paths');
}

export type PreferencesSnapshot = {
  audioDir: string;
  audioDirCustom: boolean;
  videoDir: string;
  videoDirCustom: boolean;
  audioDefault?: string | null;
  videoDefault?: string | null;
  downloadQuality: string;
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
  theme?: string;
  lang?: string;
  langAuto?: boolean;
  updatesAuto?: boolean;
  filenameTemplate?: string;
  normLoudness?: number;
  telemetry?: number;
};

export async function getPreferences() {
  return invoke<PreferencesSnapshot>('prefs_get');
}

export async function updatePreferences(payload: PreferencesUpdatePayload) {
  return invoke<PreferencesSnapshot>('prefs_set', { payload });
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
  return invoke<LicenseStatusSnapshot>('license_status');
}

export async function activateLicense(payload: LicenseActivatePayload) {
  return invoke<LicenseStatusSnapshot>('license_activate', { payload });
}

export async function verifyLicense() {
  return invoke<LicenseStatusSnapshot>('license_verify');
}

export async function removeLicense() {
  return invoke<LicenseStatusSnapshot>('license_remove');
}

export type UpdateStatusSnapshot = {
  status: 'update_available' | 'up_to_date' | string;
  availableVersion?: string | null;
};

export async function checkForUpdatesNow() {
  return invoke<UpdateStatusSnapshot>('system_check_update');
}

export async function openLogsFolder() {
  return invoke<CommandStatus>('system_open_logs');
}
