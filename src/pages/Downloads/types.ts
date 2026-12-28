import type { MediaFormat } from '@/lib/ipc';
import type { RetryInfo } from '@/lib/intakeRetry';

export type LicenseLabel = 'Creative Commons' | 'Standard' | 'Unknown';

export interface PlaylistEntrySummary {
  formats?: MediaFormat[];
  videoId: string;
  audioIssue?: 'music' | 'missing';
  url: string;
  title: string;
  uploader?: string;
  duration: number;
  thumbUrl?: string;
  index?: number;
  license?: LicenseLabel;
}

export interface PlaylistSummary {
  id: string;
  title: string;
  source: string;
  count: number;
  entries: PlaylistEntrySummary[];
  uploader?: string;
  thumbUrl?: string;
}

export interface AnalyzeMeta {
  retry?: RetryInfo;
  kind: 'single' | 'playlist';
  videoId: string;
  source: string;
  url: string;
  title: string;
  uploader: string;
  duration: number;
  license: LicenseLabel;
  thumbUrl?: string;
  playlist?: PlaylistSummary;
  formats: MediaFormat[];
}

export type AnalysisStatus = 'idle' | 'loading' | 'success' | 'error';

export type DownloadFormat =
  | 'mp3'
  | 'm4a'
  | 'opus'
  | 'mp4'
  | 'webm'
  | 'mkv'
  | 'flac'
  | 'aac'
  | 'ogg'
  | 'wav';

export type DownloadState =
  | 'queued'
  | 'analyzing'
  | 'ready'
  | 'downloading'
  | 'postprocessing'
  | 'completed'
  | 'paused'
  | 'canceled'
  | 'error';

export interface QueueItem {
  id: string;
  url: string;
  requestUrl?: string;
  partSelection?: string;
  meta?: AnalyzeMeta;
  format: DownloadFormat;
  kind: 'audio' | 'video';
  outPath?: string;
  sizeBytes?: number;
  progress?: number;
  rateKBps?: number;
  etaSec?: number;
  state: DownloadState;
  createdAt: number;
  errorReason?: string;
  sourceLabel: string;
  playlistProgress?: {
    done: number;
    total: number;
  };
  playlistId?: string;
  playlistName?: string;
  folderId?: string;
  folderName?: string;
  folderPath?: string;
  folderKind?: 'audio' | 'video' | 'mixed';
}

export type DownloadPlan = {
  format: MediaFormat;
  audioId?: string | null;
  videoOnly?: boolean;
  formatSelector?: string;
  audioOutputFormat?: 'mp3' | 'flac' | 'aac' | 'ogg' | 'wav' | 'opus';
  isConversion?: boolean;
};

export type StandardChoice = {
  id: string;
  label: string;
  plan: DownloadPlan;
  kind: 'audio' | 'video';
};
