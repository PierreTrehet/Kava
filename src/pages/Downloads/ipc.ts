import {
  analyzeUrl as invokeAnalyzeUrl,
  enqueueDownload as invokeEnqueueDownload,
  retryPart,
  type EnqueueDownloadPayload
} from '@/lib/ipc';
import type { AnalyzeMeta, LicenseLabel } from './types';
import { i18n } from '@/lib/i18n';
import { serviceIssue } from '@/lib/platformHealth';
import { recordServiceUse } from '@/lib/platformChecks';

const LICENSE_MAP: Record<string, LicenseLabel> = {
  'creative commons': 'Creative Commons',
  cc: 'Creative Commons',
  standard: 'Standard',
  '': 'Unknown'
};

const normalizeLicense = (label?: string | null): LicenseLabel => {
  if (!label) {
    return 'Unknown';
  }
  const key = label.trim().toLowerCase();
  return LICENSE_MAP[key] ?? 'Standard';
};

const formatAnalyzeErrorMessage = (reason?: string) => {
  const translate = (key: string, variables?: Record<string, unknown>) =>
    i18n.t(key, variables ?? {});
  if (!reason) {
    return translate('downloads.analysis.errors.default');
  }
  if (reason === 'SOURCE_CHANGED')
    return translate('downloads.issues.SOURCE_CHANGED');
  if (reason === 'AUDIO_UNAVAILABLE') return translate('instagram.noSound');
  if (reason === 'INSTAGRAM_MUSIC') return translate('instagram.musicNotice');
  if (reason === 'INSTAGRAM_UNAVAILABLE' || reason === 'INSTAGRAM_EMPTY')
    return translate('instagram.unavailable');
  const lower = reason.toLowerCase();
  if (lower.includes('not a valid url') || lower.includes('invalid url')) {
    return translate('downloads.analysis.errors.invalidUrl');
  }
  const withoutPrefix = reason.replace(/^ytdlp_error:\s*/i, '').trim();
  if (withoutPrefix.length === 0) {
    return translate('downloads.analysis.errors.ytdlpGeneric');
  }
  const errorCodePrefix =
    /^yt-?dlp (?:a retourné|a retourne|returned|has returned)\s*(?:un )?(?:code d'?erreur|error code)\s*:\s*/i;
  const generalIntro =
    /^yt-?dlp (?:a retourné|a retourne|returned|has returned)/i;
  const cleaned = withoutPrefix.replace(errorCodePrefix, '').trim();
  const normalized = (
    cleaned.length > 0 ? cleaned : withoutPrefix
  ).toLowerCase();
  if (
    normalized.includes('drm protected') ||
    normalized.includes('drm-protected')
  )
    return translate('directory.protected');

  if (
    normalized.includes('private') ||
    normalized.includes('members only') ||
    normalized.includes('sign in') ||
    normalized.includes('login required') ||
    normalized.includes('account required') ||
    normalized.includes('premium')
  ) {
    return translate('downloads.analysis.errors.privateContent');
  }
  if (
    normalized.includes('unsupported url') ||
    normalized.includes('unsupported') ||
    normalized.includes('no suitable extractor')
  ) {
    return translate('downloads.analysis.errors.unsupported');
  }
  if (
    /geo(?:graphical|[ -]?restricted|[ -]?blocked)/.test(normalized) ||
    normalized.includes('country') ||
    normalized.includes('region') ||
    normalized.includes('not available in your country')
  ) {
    return translate('downloads.analysis.errors.geoRestricted');
  }
  if (
    normalized.includes('http error') ||
    normalized.includes('internal server error') ||
    normalized.includes('unable to download json metadata') ||
    normalized.includes('unable to download webpage') ||
    normalized.includes('unable to extract') ||
    normalized.includes('extractor error') ||
    normalized.includes('temporarily unavailable')
  ) {
    return translate('downloads.analysis.errors.temporarilyUnavailable');
  }
  if (cleaned !== withoutPrefix || generalIntro.test(withoutPrefix)) {
    return translate('downloads.analysis.errors.ytdlpGeneric');
  }
  return translate('downloads.analysis.errors.default');
};

export async function analyzeMedia(url: string): Promise<AnalyzeMeta> {
  const response = await invokeAnalyzeUrl({ url });
  if (!response.ok || !response.meta) {
    if (serviceIssue(response.reason)) recordServiceUse(url, 'failure');
    throw new Error(formatAnalyzeErrorMessage(response.reason));
  }
  const meta = response.meta;
  if (
    meta.formats?.some(
      (f) =>
        !f.isDrm &&
        (f.kind === 'progressive' || f.kind === 'video' || f.kind === 'audio')
    ) ||
    response.playlist?.entries.length
  )
    recordServiceUse(url, 'analysis');
  const playlist = response.playlist;
  const normalizedPlaylist =
    playlist && playlist.entries.length > 0
      ? {
          id: playlist.id,
          title: playlist.title,
          source: playlist.source,
          count: playlist.count,
          uploader: playlist.uploader ?? undefined,
          thumbUrl: playlist.thumbUrl ?? undefined,
          entries: playlist.entries.map((entry) => ({
            videoId: entry.id,
            formats: entry.formats,
            audioIssue: entry.audioIssue,
            url: entry.url,
            title: entry.title,
            uploader: entry.uploader ?? undefined,
            duration: entry.durationSec ?? 0,
            thumbUrl: entry.thumbUrl ?? undefined,
            index: entry.index ?? undefined,
            license: 'Unknown' as LicenseLabel
          }))
        }
      : undefined;

  return {
    kind: normalizedPlaylist ? 'playlist' : 'single',
    videoId: meta.id,
    source: meta.source,
    url: meta.webpageUrl ?? url,
    title: meta.title,
    uploader: meta.uploader,
    duration: meta.durationSec ?? 0,
    license: normalizeLicense(meta.licenseLabel),
    thumbUrl: meta.thumbUrl ?? undefined,
    playlist: normalizedPlaylist,
    formats: meta.formats ?? []
  };
}

export async function enqueueWithFormat(options: {
  playlistId?: string;
  folderId?: string;
  url: string;
  formatSelector: string;
  target: 'audio' | 'video';
  audioFmt?: string;
  videoFmt?: string;
  meta?: AnalyzeMeta;
  source?: AnalyzeMeta['source'];
}) {
  const payload: EnqueueDownloadPayload = {
    url: options.url,
    playlistId: options.playlistId,
    folderId: options.folderId,
    target: options.target,
    formatId: options.formatSelector
  };

  if (options.audioFmt) {
    payload.audioFmt = options.audioFmt as EnqueueDownloadPayload['audioFmt'];
  }
  if (options.videoFmt) {
    payload.videoFmt = options.videoFmt as EnqueueDownloadPayload['videoFmt'];
  }

  const meta = options.meta;
  const inferredSource = options.source ?? meta?.source;
  if (inferredSource) {
    payload.source = inferredSource as EnqueueDownloadPayload['source'];
  }

  if (meta) {
    payload.meta = {
      videoId: meta.videoId,
      title: meta.title,
      uploader: meta.uploader,
      durationSec: meta.duration,
      licenseLabel: meta.license,
      thumbUrl: meta.thumbUrl
    };
    if (
      meta.kind === 'playlist' &&
      !meta.retry?.part &&
      meta.playlist &&
      meta.playlist.entries.length > 0
    ) {
      payload.playlist = {
        id: meta.playlist.id,
        title: meta.playlist.title,
        uploader: meta.playlist.uploader ?? meta.uploader,
        thumbUrl: meta.playlist.thumbUrl ?? meta.thumbUrl,
        entries: meta.playlist.entries.map((entry) => ({
          videoId: entry.videoId,
          url: entry.url,
          title: entry.title,
          uploader: entry.uploader ?? null,
          durationSec: entry.duration,
          licenseLabel: entry.license ?? null,
          thumbUrl: entry.thumbUrl ?? null,
          index: entry.index ?? null
        }))
      };
    }
  }

  return meta?.retry?.part
    ? retryPart(meta.retry.job, meta.retry.part, payload)
    : invokeEnqueueDownload(payload);
}
