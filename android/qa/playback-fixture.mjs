// A single silent test pattern for AdaptivePlaybackTest and PlayerWindowDeviceTest.
// Serve only the generated files over loopback. No adb or physical device is selected here.
import { execFileSync } from 'node:child_process';
import {
  createReadStream,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ffmpeg =
  process.env.KAVA_FFMPEG ??
  fileURLToPath(
    new URL('../../src-tauri/resources/bin/win-x64/ffmpeg.exe', import.meta.url)
  );
const root = realpathSync(tmpdir());
const dir = mkdtempSync(join(root, 'kava-silent-fixture-'));
const run = (...args) =>
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], {
    cwd: dir,
    windowsHide: true,
    stdio: 'inherit'
  });

process.once('exit', () => {
  if (dirname(realpathSync(dir)) !== root) return;
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (item.isFile()) unlinkSync(join(dir, item.name));
  }
  if (readdirSync(dir).length === 0) rmdirSync(dir);
});

run(
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=320x180:rate=20:duration=10',
  '-f',
  'lavfi',
  '-i',
  'anullsrc=sample_rate=44100:channel_layout=mono:d=10',
  '-c:v',
  'libx264',
  '-pix_fmt',
  'yuv420p',
  '-threads',
  '1',
  '-g',
  '40',
  '-keyint_min',
  '40',
  '-sc_threshold',
  '0',
  '-c:a',
  'aac',
  '-b:a',
  '96k',
  '-movflags',
  '+faststart',
  '-shortest',
  'video.mp4'
);
run(
  '-i',
  'video.mp4',
  '-map',
  '0',
  '-t',
  '8',
  '-codec',
  'copy',
  '-movflags',
  '+faststart',
  'short.mp4'
);
run(
  '-i',
  'video.mp4',
  '-map',
  '0',
  '-codec',
  'copy',
  '-hls_time',
  '2',
  '-hls_playlist_type',
  'vod',
  '-hls_segment_filename',
  'part-%02d.ts',
  'variant.m3u8'
);
writeFileSync(
  join(dir, 'video.m3u8'),
  [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=320x180,CODECS="avc1.64000c,mp4a.40.2"',
    'variant.m3u8',
    ''
  ].join('\n')
);
run(
  '-i',
  'video.mp4',
  '-map',
  '0',
  '-codec',
  'copy',
  '-use_template',
  '1',
  '-use_timeline',
  '1',
  '-seg_duration',
  '2',
  '-adaptation_sets',
  'id=0,streams=v id=1,streams=a',
  '-f',
  'dash',
  'video.mpd'
);

const types = new Map([
  ['.mp4', 'video/mp4'],
  ['.ts', 'video/mp2t'],
  ['.m3u8', 'application/vnd.apple.mpegurl'],
  ['.m4s', 'video/iso.segment'],
  ['.mpd', 'application/dash+xml']
]);
const names = new Set(
  readdirSync(dir).filter((name) => types.has(extname(name)))
);
const server = createServer((req, res) => {
  const name = req.url?.slice(1);
  if (!['GET', 'HEAD'].includes(req.method) || !names.has(name)) {
    res.writeHead(404).end();
    return;
  }
  const path = join(dir, name);
  const size = statSync(path).size;
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end || start >= size) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end();
    return;
  }
  const headers = {
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1,
    'Content-Type': types.get(extname(name))
  };
  if (range)
    headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD') res.end();
  else createReadStream(path, { start, end }).pipe(res);
});
server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  console.log('Mire locale · ' + join(dir, 'video.mp4'));
  console.log('kavaAdaptiveHost · http://127.0.0.1:' + port);
  console.log('Arrêt par Ctrl+C et nettoyage de la mire.');
  if (process.argv.includes('--check')) {
    const req = fetch('http://127.0.0.1:' + port + '/video.mp4', {
      headers: { Range: 'bytes=0-15' }
    });
    req
      .then(async (response) => {
        if (
          response.status !== 206 ||
          (await response.arrayBuffer()).byteLength !== 16
        )
          process.exitCode = 1;
      })
      .catch(() => {
        process.exitCode = 1;
      })
      .finally(() => server.close());
  }
});
process.once('SIGINT', () => server.close());
process.once('SIGTERM', () => server.close());
