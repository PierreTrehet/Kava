import type { DiagnosticsInfo } from './ipc';
import type { QueueItem } from '../pages/Downloads/types';
import labels from '../locales/intake/fr.json' with { type: 'json' };

// Pure formatting is shared with command-line checks. The UI supplies the
// current translator, including for previews that may be copied as text.
export type TransferText = (
  key: keyof typeof labels,
  values?: Record<string, string | number>
) => string;
const french: TransferText = (key, values) =>
  labels[key].replace(/{{(\w+)}}/g, (_, name: string) =>
    String(values?.[name] ?? '')
  );

export const minuteLabel = (value: number) =>
  String(Math.floor(value / 60)).padStart(2, '0') +
  ':' +
  String(value % 60).padStart(2, '0');
export function readMinute(raw: string) {
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw)) return;
  const [h, m] = raw.split(':').map(Number);
  return h * 60 + m;
}
type Cause =
  | 'network'
  | 'auth'
  | 'access'
  | 'changed'
  | 'track'
  | 'path'
  | 'engine'
  | 'interrupted'
  | 'unknown';
function category(reason?: string): Cause {
  switch ((reason || '').toUpperCase().replaceAll('_', '')) {
    case 'NETWORKERROR':
    case 'SERVICEUNAVAILABLE':
      return 'network';
    case 'AUTHREQUIRED':
      return 'auth';
    case 'SOURCEREFUSED':
    case 'LICENSEUNKNOWN':
      return 'access';
    case 'SOURCECHANGED':
      return 'changed';
    case 'FORMATUNAVAILABLE':
    case 'AUDIOUNAVAILABLE':
    case 'PLAYLISTINCOMPLETE':
      return 'track';
    case 'PATHINVALID':
    case 'PERMISSIONDENIED':
    case 'SAVEFAILED':
    case 'DISKFULL':
      return 'path';
    case 'FFMPEGBLOCKED':
    case 'FFMPEGMISSING':
    case 'FFPROBEMISSING':
    case 'POSTPROCESSINGFAILED':
    case 'YTDLPMISSING':
    case 'UPDATEREQUIRED':
      return 'engine';
    case 'RECOVERED':
    case 'INTERRUPTED':
      return 'interrupted';
    default:
      return 'unknown';
  }
}
export function transferCause(reason?: string, tr: TransferText = french) {
  const key = category(reason);
  return { title: tr(`${key}Cause`), advice: tr(`${key}Advice`) };
}
export function localReport(
  job: Pick<QueueItem, 'kind' | 'state' | 'errorReason'>,
  tools: Partial<DiagnosticsInfo> = {},
  tr: TransferText = french
) {
  const version = (raw?: string) =>
    /^(?:(?:ffmpeg|ffprobe|mpv|yt-dlp) (?:version )?)?v?(\d+(?:\.\d+){1,4})(?:[-+][\w.-]{1,32})?(?:\s|$)/i.exec(
      raw?.trim() || ''
    )?.[1] || tr('check');
  const step = tr(
    job.state === 'error'
      ? 'failed'
      : job.state === 'canceled'
        ? 'canceled'
        : 'transfer'
  );
  return [
    'Kava Windows ' + version(tools.app_version),
    step + ' · ' + tr(job.kind === 'audio' ? 'audio' : 'video'),
    transferCause(job.errorReason, tr).title,
    'yt-dlp ' + version(tools.yt_dlp),
    'FFmpeg ' + version(tools.ffmpeg),
    'FFprobe ' + version(tools.ffprobe),
    'mpv ' + version(tools.mpv)
  ].join('\n');
}

export type Quality = {
  target?: number;
  source?: number;
  silent?: boolean;
  selector?: string;
};
export type Verified = { height?: number; audio?: boolean; bitrate?: number };
export function qualitySummary(
  kind: 'audio' | 'video',
  q: Quality,
  file?: Verified,
  tr: TransferText = french,
  showFile = true
) {
  const unit = kind === 'video' ? 'p' : ' kb/s';
  const actual = kind === 'video' ? file?.height : file?.bitrate;
  const quality = (value: number) => Math.round(value) + unit;
  return [
    q.target ? tr('target', { value: quality(q.target) }) : null,
    q.source ? tr('source', { value: quality(q.source) }) : tr('checkSource'),
    q.target && q.source && q.source > q.target ? tr('overTarget') : null,
    showFile
      ? actual
        ? tr('file', { value: quality(actual) })
        : tr('checkFile')
      : null,
    file?.audio === false || (!file && q.silent) ? tr('silent') : null
  ]
    .filter(Boolean)
    .join(' · ');
}
export function totalSelection(
  parts: { size?: number; approximate?: boolean }[]
) {
  let bytes = 0,
    unknown = 0,
    approximate = false;
  for (const p of parts)
    if (p.size && Number.isFinite(p.size) && p.size > 0) {
      bytes += p.size;
      if (p.approximate) approximate = true;
    } else unknown++;
  return { bytes, unknown, approximate };
}
const historyKey = 'kava.quality.v1';
function plainQuality(quality: Quality): Quality {
  const { target, source, silent, selector } = quality;
  return {
    target: Number.isFinite(target) ? target : undefined,
    source: Number.isFinite(source) ? source : undefined,
    silent: typeof silent === 'boolean' ? silent : undefined,
    selector:
      typeof selector === 'string' &&
      /^[a-zA-Z0-9_.+:-]{1,80}$/.test(selector) &&
      !/(?:https?|file|blob|data|token|cookie|session|sig|auth|key|secret|password):/i.test(
        selector
      )
        ? selector
        : undefined
  };
}
export function recordedQuality(id: string): Quality {
  try {
    return plainQuality(
      JSON.parse(localStorage.getItem(historyKey) ?? '{}')[id] ?? {}
    );
  } catch {
    return {};
  }
}
export function rememberQuality(id: string, quality: Quality) {
  try {
    const previous = JSON.parse(localStorage.getItem(historyKey) ?? '{}');
    const kept = Object.entries<Quality>(previous)
      .slice(-499)
      .map(([id, value]) => [id, plainQuality(value ?? {})]);
    const picked = plainQuality(quality);
    localStorage.setItem(
      historyKey,
      JSON.stringify({ ...Object.fromEntries(kept), [id]: picked })
    );
  } catch {
    /* A full preference store cannot invalidate a successful enqueue. */
  }
}
