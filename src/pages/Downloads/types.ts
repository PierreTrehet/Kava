export type LicenseLabel = "Creative Commons" | "Standard" | "Unknown";

export interface AnalyzeMeta {
  videoId: string;
  url: string;
  title: string;
  uploader: string;
  duration: number;
  license: LicenseLabel;
  thumbUrl?: string;
}

export type AnalysisStatus = "idle" | "loading" | "success" | "error";

export type DownloadFormat =
  | "mp3"
  | "m4a"
  | "opus"
  | "mp4"
  | "flac"
  | "aac"
  | "ogg"
  | "wav";

export type DownloadState =
  | "queued"
  | "analyzing"
  | "ready"
  | "downloading"
  | "postprocessing"
  | "completed"
  | "paused"
  | "canceled"
  | "error";

export interface QueueItem {
  id: string;
  url: string;
  meta?: AnalyzeMeta;
  format: DownloadFormat;
  outPath?: string;
  progress?: number;
  rateKBps?: number;
  etaSec?: number;
  state: DownloadState;
  createdAt: number;
  errorReason?: string;
}
