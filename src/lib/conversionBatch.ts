import {
  conversionPathKey,
  conversionTracks,
  outputPath
} from './conversion.ts';
import type {
  ConversionJob,
  ConversionPlanPayload,
  ConversionPreparation,
  ConversionProfile,
  DefaultDownloadPaths
} from './ipc';

export const builtInProfiles: Record<'phone' | 'audio', ConversionProfile> = {
  phone: { name: '', format: 'phone', height: 720, audioBitrate: 128 },
  audio: { name: '', format: 'mp3', height: 720, audioBitrate: 192 }
};
export const profileHeights = [360, 480, 540, 720, 1080, 1440, 2160];
export const profileBitrates = [64, 96, 128, 160, 192, 256, 320];
export const profileFormats = ['phone', 'mp4', 'm4a', 'mp3'] as const;
export const profileStorageKey = 'kava.conversionProfiles.v1';
export const maxProfiles = 24;

export function targetBytes(text: string) {
  const normalized = text.trim().replace(',', '.');
  if (!/^\d{1,6}(\.\d{1,3})?$/.test(normalized)) return null;
  const n = Math.round(Number(normalized) * 1_000_000);
  return n >= 100_000 && n <= 100_000_000_000 ? n : null;
}

function validProfile(value: unknown): ConversionProfile | undefined {
  if (!value || typeof value !== 'object') return;
  const { name, format, height, audioBitrate, maxBytes } =
    value as ConversionProfile;
  if (
    typeof name !== 'string' ||
    name.length > 60 ||
    /\p{Cc}/u.test(name) ||
    !profileFormats.includes(format) ||
    !profileHeights.includes(height) ||
    !profileBitrates.includes(audioBitrate) ||
    (maxBytes != null &&
      (!Number.isSafeInteger(maxBytes) ||
        maxBytes < 100_000 ||
        maxBytes > 100_000_000_000))
  )
    return;
  return {
    name: name.trim(),
    format,
    height,
    audioBitrate,
    ...(maxBytes != null && { maxBytes })
  };
}

export function parseProfiles(raw: string | null) {
  const profiles: ConversionProfile[] = [];
  try {
    const input = JSON.parse(raw || '[]');
    if (Array.isArray(input))
      for (const item of input) {
        const profile = validProfile(item);
        if (
          !profile?.name ||
          profiles.some(
            (p) => p.name.toLowerCase() === profile.name.toLowerCase()
          )
        )
          continue;
        profiles.push(profile);
        if (profiles.length === maxProfiles) break;
      }
  } catch {
    /* Damaged preferences leave the built-in profiles available. */
  }
  return profiles;
}

export type BatchSource = {
  id: string;
  title: string;
  path: string;
  missing?: boolean;
  preparation?: ConversionPreparation;
  failed?: boolean;
};

export type BatchRow = {
  source: BatchSource;
  issue?:
    | 'missing'
    | 'unreadable'
    | 'noAudio'
    | 'noVideo'
    | 'duration'
    | 'tooSmall'
    | 'duplicate'
    | 'unsupported'
    | 'folder';
  plan?: ConversionPlanPayload;
};

function uniqueName(
  path: string,
  dir: string,
  extension: string,
  used: Set<string>
) {
  // Use a plain filename. A real filename containing e.g. %(title)s must
  // not be interpreted as a template by the single-file conversion engine.
  const base = (path.split(/[\\/]/).pop() || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[\\/:*?"<>|%]|\p{Cc}/gu, '')
    .replace(/^\.+/, '')
    .trim();
  const stem = Array.from(base).slice(0, 100).join('') || 'Kava';
  for (let index = 0; ; index++) {
    const name =
      stem + ' [Kava]' + (index ? ' (' + index + ')' : '') + '.' + extension;
    const key = conversionPathKey(outputPath(dir, name));
    if (!used.has(key)) {
      used.add(key);
      return name;
    }
  }
}

function planRow(
  source: BatchSource,
  paths: DefaultDownloadPaths | null,
  profile: ConversionProfile,
  id: string,
  used: Set<string>
): BatchRow {
  if (!source.path || source.missing) return { source, issue: 'missing' };
  if (!source.preparation)
    return { source, ...(source.failed && { issue: 'unreadable' as const }) };
  const { meta, suggestions } = source.preparation;
  const { video, preferred } = conversionTracks(meta);
  const container =
    profile.format === 'phone' ? (video ? 'mp4' : 'm4a') : profile.format;
  const picture = container === 'mp4';
  if (picture && !video) return { source, issue: 'noVideo' };
  if (!picture && !preferred) return { source, issue: 'noAudio' };
  const choice = suggestions.find(
    (s) => s.container === container && s.mode === 'encode'
  );
  if (
    !choice ||
    (picture && !choice.video_codec) ||
    (preferred && !choice.audio_codec)
  )
    return { source, issue: 'unsupported' };
  const dir = paths?.[choice.kind]?.trim();
  if (!dir) return { source, issue: 'folder' };
  const seconds = meta.duration_sec || 0;
  if (!seconds && profile.maxBytes) return { source, issue: 'duration' };
  // Reserve 6% + 64 KiB for container overhead, metadata and short clips.
  // FFprobe duration is rounded to the nearest second in the native engine.
  const budget = profile.maxBytes
    ? Math.floor((profile.maxBytes * 0.94 - 65_536) / ((seconds + 0.5) * 125))
    : Infinity;
  const audioCeiling = picture ? Math.min(budget - 180, budget * 0.25) : budget;
  const audioRate = preferred
    ? [...profileBitrates]
        .reverse()
        .find((n) => n <= audioCeiling && n <= profile.audioBitrate)
    : 0;
  if (audioRate === undefined) return { source, issue: 'tooSmall' };

  const params: NonNullable<ConversionPlanPayload['target']['params']> = {};
  let videoRate = 0;
  if (picture && video) {
    const height =
      Math.floor(Math.min(profile.height, video.height || profile.height) / 2) *
      2;
    const ratio =
      video.width && video.height ? video.width / video.height : 16 / 9;
    const fps = Math.min(video.fps || 30, 30);
    // Approximation for H.264 at normal motion. The audio bitrate is separate.
    // Skip resolutions that would leave too few bits for each frame.
    const rate = (h: number) =>
      Math.max(180, Math.ceil((h * h * ratio * fps * 0.085) / 1_000));
    const available = budget - audioRate;
    const selected = [
      height,
      1440,
      1080,
      720,
      540,
      480,
      360,
      240,
      180,
      144
    ].find(
      (n) => n >= 2 && n <= height && Math.max(180, rate(n) * 0.72) <= available
    );
    if (!selected) return { source, issue: 'tooSmall' };
    videoRate = Math.min(rate(selected), available, 80_000);
    params.videoPreset = 'fast';
    params.maxHeight = selected;
    if ((video.fps || 0) > 30) params.fps = 30;
    if (profile.maxBytes) params.videoBitrate = videoRate;
    else params.videoCrf = 22;
  }
  if (audioRate) {
    params.audioBitrate = audioRate;
    if ((preferred?.channels || 0) > 2) params.channels = 2;
  }
  const estimatedBytes = seconds
    ? Math.ceil((audioRate + videoRate) * 125 * seconds * 1.025) + 8192
    : undefined;
  const template = uniqueName(source.path, dir, container, used);
  return {
    source,
    plan: {
      sourcePath: source.path,
      out: { dir, template, overwrite: false },
      target: {
        container,
        params,
        ...(choice.video_codec && { vcodec: choice.video_codec }),
        ...(choice.audio_codec && { acodec: choice.audio_codec })
      },
      options: {
        ...(preferred && { audioStream: preferred.index }),
        copySubs: !!choice.supports_subtitles,
        copyChapters: !!choice.supports_chapters
      },
      batch: { id, profile, estimatedBytes }
    }
  };
}

export function conversionRows(
  sources: BatchSource[],
  paths: DefaultDownloadPaths | null,
  profile: ConversionProfile,
  id: string,
  reserved: string[] = []
): BatchRow[] {
  const used = new Set(
    [...reserved, ...sources.map((item) => item.path)].map(conversionPathKey)
  );
  const seen = new Set<string>();
  return sources.map((source) => {
    const key = conversionPathKey(source.path);
    if (key && seen.has(key)) return { source, issue: 'duplicate' };
    seen.add(key);
    return planRow(source, paths, profile, id, used);
  });
}

export async function enqueueRows(
  rows: BatchRow[],
  send: (plan: ConversionPlanPayload) => Promise<unknown>,
  onProgress?: (source: BatchSource, ok: boolean) => void
) {
  const failed: BatchSource[] = [];
  for (const { source, plan } of rows) {
    if (!plan) continue;
    let ok = false;
    try {
      await send(plan);
      ok = true;
    } catch {
      failed.push(source);
    }
    onProgress?.(source, ok);
  }
  return failed;
}

export function resultFor(
  job: Pick<ConversionJob, 'params_json' | 'size_bytes' | 'status'>
) {
  let batch: ConversionPlanPayload['batch'];
  try {
    const saved = JSON.parse(job.params_json)?.batch;
    const profile = validProfile(saved?.profile);
    if (profile && typeof saved.id === 'string')
      batch = { id: saved.id, profile, estimatedBytes: saved.estimatedBytes };
  } catch {
    /* Legacy jobs may have no parameters. */
  }
  const limit = batch?.profile.maxBytes;
  return {
    batch,
    exceeded: !!limit && job.status === 'done' && (job.size_bytes ?? 0) > limit
  };
}
