import type {
  ConversionPlanPayload,
  ConversionProbeMeta,
  ConversionSuggestion,
  DefaultDownloadPaths
} from './ipc';

export type Operation = 'video' | 'audio' | 'remux';
export function operationOf(choice: ConversionSuggestion): Operation {
  return choice.mode === 'remux' ? 'remux' : choice.kind;
}

export function conversionTracks(meta: ConversionProbeMeta) {
  const audio = meta.streams.filter((s) => s.kind === 'audio');
  return {
    video: meta.streams.find((s) => s.kind === 'video'),
    audio,
    preferred: audio.find((s) => s.is_default) ?? audio[0],
    subs: meta.streams.filter((s) => s.kind === 'subtitle')
  };
}

export const outputHeights = (source?: number) =>
  [2160, 1440, 1080, 720, 540, 480, 360, 240].filter(
    (n) => !source || n < source
  );
export const frameRates = (source?: number) =>
  [60, 50, 48, 30, 25, 24, 20, 15].filter((n) => !source || n < source - 0.01);
export const formatRate = (fps: number) => String(Number(fps.toFixed(2)));

export const hasBitrate = (choice: ConversionSuggestion) =>
  choice.kind === 'audio' &&
  !!choice.audio_codec &&
  !['flac', 'pcm_s16le'].includes(choice.audio_codec);

export const videoQualities = ['compact', 'balanced', 'high'] as const;
export type VideoQuality = (typeof videoQualities)[number];
const crfs: Record<string, Record<VideoQuality, number>> = {
  libx264: { compact: 26, balanced: 21, high: 18 },
  libx265: { compact: 28, balanced: 23, high: 20 },
  'libvpx-vp9': { compact: 35, balanced: 30, high: 24 }
};
export const qualityValues = (choice: ConversionSuggestion) =>
  crfs[choice.video_codec ?? ''] ?? crfs.libx264;

export function initialOptions(
  choice: ConversionSuggestion,
  meta: ConversionProbeMeta
) {
  const { preferred } = conversionTracks(meta);
  return {
    crf: String(qualityValues(choice).balanced),
    preset: 'medium',
    maxHeight: '',
    fps: '',
    bitrate:
      choice.audio_codec === 'aac'
        ? 192
        : choice.audio_codec === 'libopus'
          ? 160
          : 320,
    audioStream:
      choice.kind === 'audio' && preferred ? String(preferred.index) : '',
    normalize: false,
    copySubs: !!choice.supports_subtitles,
    copyChapters: !!choice.supports_chapters
  };
}

export type ConversionSettings = ReturnType<typeof initialOptions>;

// Keep useful choices across compatible formats without carrying hidden
// encoder settings or a track selection into an unrelated operation.
export function changeFormat(
  current: ConversionSuggestion,
  next: ConversionSuggestion,
  meta: ConversionProbeMeta,
  options: ConversionSettings
) {
  const defaults = initialOptions(next, meta);
  if (operationOf(current) !== operationOf(next)) return defaults;
  const values = qualityValues(current);
  const quality = videoQualities.find(
    (key) => String(values[key]) === options.crf
  );
  return {
    ...defaults,
    ...(next.video_codec
      ? {
          crf: quality ? String(qualityValues(next)[quality]) : defaults.crf,
          preset:
            next.video_codec === 'libvpx-vp9'
              ? defaults.preset
              : options.preset,
          fps: options.fps,
          maxHeight: options.maxHeight
        }
      : {}),
    audioStream: options.audioStream,
    normalize: options.normalize,
    copyChapters:
      current.supports_chapters && next.supports_chapters
        ? options.copyChapters
        : defaults.copyChapters,
    copySubs:
      current.supports_subtitles && next.supports_subtitles
        ? options.copySubs
        : defaults.copySubs
  };
}

export function conversionPlan(
  sourcePath: string,
  meta: ConversionProbeMeta,
  choice: ConversionSuggestion,
  settings: ConversionSettings,
  out: ConversionPlanPayload['out']
): ConversionPlanPayload {
  const video = operationOf(choice) === 'video';
  const remux = operationOf(choice) === 'remux';
  const { audio, preferred } = conversionTracks(meta);
  const audioStream =
    settings.audioStream !== ''
      ? Number(settings.audioStream)
      : choice.kind === 'audio'
        ? preferred?.index
        : undefined;
  return {
    sourcePath,
    target: {
      container: choice.container,
      ...(choice.video_codec && { vcodec: choice.video_codec }),
      ...(choice.audio_codec && { acodec: choice.audio_codec }),
      params: {
        ...(video && {
          videoCrf: Number(settings.crf),
          ...(choice.video_codec !== 'libvpx-vp9' && {
            videoPreset: settings.preset
          }),
          ...(settings.maxHeight && { maxHeight: Number(settings.maxHeight) }),
          ...(settings.fps && { fps: Number(settings.fps) })
        }),
        ...(hasBitrate(choice) && { audioBitrate: settings.bitrate })
      }
    },
    out: {
      ...out,
      dir: out.dir.trim(),
      template: out.template.trim() || defaultTemplate(meta)
    },
    options: {
      remux,
      loudnorm: !!audio.length && !remux && settings.normalize,
      ...(audio.length > 1 && audioStream !== undefined && { audioStream }),
      copySubs: !!choice.supports_subtitles && settings.copySubs,
      copyChapters: !!choice.supports_chapters && settings.copyChapters
    }
  };
}

const sanitize = (value: string) =>
  value.replace(/[\\/:*?"<>|]|\p{Cc}/gu, '').trim();
export const defaultTemplate = (meta: ConversionProbeMeta) =>
  (sanitize(meta.artist ?? '') ? '%(uploader)s - ' : '') +
  '%(title)s [conv-%(fmt)s].%(ext)s';

export function previewName(
  path: string,
  meta: ConversionProbeMeta,
  container: string,
  template: string,
  id = '…'
) {
  const ext = container.toLowerCase();
  const stem = path
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.[^.]+$/, '');
  const tokens: Record<string, string> = {
    title: sanitize(meta.title?.trim() || stem || id),
    uploader: sanitize(meta.artist ?? ''),
    id,
    container,
    fmt: container,
    ext
  };
  const name =
    sanitize(
      (template.trim() || defaultTemplate(meta))
        .replace(
          /%\((title|uploader|id|container|fmt|ext)\)s/g,
          (_, key: string) => tokens[key]
        )
        .trim()
        .replace(/^\.+|\.+$/g, '')
    ) || id;
  return name.toLowerCase().endsWith('.' + ext) ? name : name + '.' + ext;
}

export function outputDirectory(
  source: { kind: 'audio' | 'video'; folderPath?: string | null },
  choice: ConversionSuggestion,
  defaults?: DefaultDownloadPaths | null
) {
  return (
    (choice.kind === source.kind && source.folderPath) ||
    defaults?.[choice.kind] ||
    ''
  );
}

export const outputPath = (dir: string, name: string) =>
  dir.trim() && name
    ? dir.trim().replace(/[\\/]+$/, '') +
      (dir.includes('\\') ? '\\' : '/') +
      name
    : '';

export const conversionPathKey = (value: string) =>
  value.replace(/[\\/]+/g, '/').toLowerCase();

export function pathsMatch(path: string, source: string) {
  return conversionPathKey(path) === conversionPathKey(source);
}
