import type { MediaFormat } from './ipc';
// Anonymous metadata for the browser preview and regression tests.
// Desktop downloads always use the actual yt-dlp response.
export function previewXFormats(): MediaFormat[] {
  const dimensions = [
    [1920, 2160, 25128, 9916, 'avc1.640032'],
    [1080, 1214, 10368, 3387, 'avc1.640028'],
    [720, 810, 2176, 926, 'avc1.64001f'],
    [480, 540, 950, 429, 'avc1.4d401e'],
    [320, 360, 632, 213, 'avc1.4d4015']
  ] as const;
  return [
    ...[32, 64, 128].map((abr) => ({
      formatId: 'hls-audio-' + abr + '000-Audio',
      kind: 'audio' as const,
      abr,
      tbr: abr
    })),
    ...dimensions.flatMap(([width, height, rate, abr, videoCodec]) => [
      {
        formatId: 'http-' + rate,
        kind: 'progressive' as const,
        width,
        height,
        tbr: rate,
        protocol: 'https'
      },
      {
        formatId: 'hls-' + abr,
        kind: 'video' as const,
        width,
        height,
        tbr: abr,
        videoCodec,
        dynamicRange: 'SDR'
      }
    ])
  ].map((f) => ({
    displayExt: 'mp4',
    isDrm: false,
    protocol: 'm3u8_native',
    ...f
  }));
}
