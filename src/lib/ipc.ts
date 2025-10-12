import { invoke } from "@tauri-apps/api/tauri";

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

export type MediaFormatKind = "audio" | "video" | "progressive" | "subtitle" | "other";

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
  source: "youtube" | "soundcloud" | "tiktok" | "twitch" | "instagram" | "twitter" | "rss";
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
  source: MediaMeta["source"] | "unknown";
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
  return invoke<AnalyzeUrlResponse>("analyze_url", { payload });
}

export type EnqueueDownloadPayload = {
  url: string;
  source?: MediaMeta["source"];
  target: "audio" | "video";
  formatId?: string;
  audioFmt?: "mp3" | "flac" | "aac" | "ogg" | "wav" | "opus";
  videoFmt?: "mp4" | "webm" | "mkv";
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
  return invoke<{ id: string; ids: string[] }>("enqueue_download", { payload });
}

export type JobState = "queued" | "probing" | "downloading" | "postproc" | "done" | "error" | "paused";

export type JobError =
  | "LICENSE_UNKNOWN"
  | "YTDLP_ERROR"
  | "NETWORK_ERROR"
  | "DISK_FULL"
  | "FFMPEG_MISSING"
  | "VLC_MISSING"
  | "UPDATE_REQUIRED"
  | "PERMISSION_DENIED"
  | "PATH_INVALID"
  | "INTERRUPTED"
  | "AUTH_REQUIRED";

export type Source = MediaMeta["source"] | "unknown";

export type DownloadJob = {
  id: string;
  url: string;
  source: Source;
  target: "audio" | "video";
  audio_fmt?: "mp3" | "flac" | "aac" | "ogg" | "wav";
  video_fmt?: "mp4" | "webm";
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
  folder_kind?: "audio" | "video" | "mixed";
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

export type DiagnosticsInfo = {
  app_version: string;
  tauri_version: string;
  os: string;
  yt_dlp: string;
  ffmpeg: string;
  libvlc: string;
};

export async function getDiagnostics() {
  return invoke<DiagnosticsInfo>("diagnostics_get");
}

export async function getQueueSnapshot() {
  return invoke<QueueSnapshot>("get_queue_snapshot");
}

export async function pauseJob(payload: { id: string }) {
  return invoke<CommandStatus>("pause_job", { payload });
}

export async function resumeJob(payload: { id: string }) {
  return invoke<CommandStatus>("resume_job", { payload });
}

export async function cancelJob(payload: { id: string }) {
  return invoke<CommandStatus>("cancel_job", { payload });
}

export async function removeJob(payload: { id: string; deleteFile?: boolean }) {
  return invoke<CommandStatus>("remove_job", { payload });
}

export type DownloadsSetPlaylistPayload = {
  id: string;
  playlistId?: string | null;
};

export type PlaylistAssociationResponse = {
  playlistId?: string | null;
  playlistName?: string | null;
};

export async function setDownloadPlaylist(payload: DownloadsSetPlaylistPayload) {
  return invoke<PlaylistAssociationResponse>("downloads_set_playlist", { payload });
}

export type DownloadsSetFolderPayload = {
  id: string;
  folderId?: string | null;
};

export type FolderAssociationResponse = {
  folderId?: string | null;
  folderName?: string | null;
  folderPath?: string | null;
  folderKind?: "audio" | "video" | "mixed" | null;
  folderCreatedAt?: string | null;
  folderUpdatedAt?: string | null;
};

export async function setDownloadFolder(payload: DownloadsSetFolderPayload) {
  return invoke<FolderAssociationResponse>("downloads_set_folder", { payload });
}

export type LibraryFolder = {
  id: string;
  name: string;
  kind: "audio" | "video" | "mixed";
  path: string;
  createdAt: string;
  updatedAt: string;
};

export async function fetchLibraryFolders() {
  return invoke<LibraryFolder[]>("library_get_folders");
}

export type CreateLibraryFolderPayload = {
  name: string;
  kind: "audio" | "video" | "mixed";
  path: string;
};

export async function createLibraryFolder(payload: CreateLibraryFolderPayload) {
  return invoke<LibraryFolder>("library_create_folder", { payload });
}

export type UpdateLibraryFolderPayload = {
  id: string;
  name: string;
  kind: "audio" | "video" | "mixed";
  path: string;
};

export async function updateLibraryFolder(payload: UpdateLibraryFolderPayload) {
  return invoke<LibraryFolder>("library_update_folder", { payload });
}

export async function deleteLibraryFolder(payload: { id: string }) {
  return invoke<CommandStatus>("library_delete_folder", { payload });
}

export type DefaultDownloadPaths = {
  audio: string;
  video: string;
};

export async function getDefaultDownloadPaths() {
  return invoke<DefaultDownloadPaths>("library_get_default_paths");
}
