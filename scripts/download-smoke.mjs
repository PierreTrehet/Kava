import { execFile } from 'node:child_process';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve, join, dirname, basename } from 'node:path';
import { promisify } from 'node:util';
import { strict as assert } from 'node:assert';

const tools = resolve('src-tauri/resources/bin/win-x64');
const root = await mkdtemp(join(tmpdir(), 'kava-formats-'));
const run = async (command, args) =>
  (
    await promisify(execFile)(join(tools, command + '.exe'), args, {
      encoding: 'utf8',
      windowsHide: true,
      cwd: root,
      timeout: 30000
    })
  ).stdout;
let server;
try {
  await run('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=220:duration=2',
    'fixture.wav'
  ]);
  const wav = await readFile(join(root, 'fixture.wav'));
  server = createServer((req, res) => {
    res.writeHead(200, {
      'content-type': 'audio/wav',
      'content-length': wav.length
    });
    res.end(wav);
  });
  await new Promise((ok, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', ok)
  );
  const args = [
    '--newline',
    '--ignore-config',
    '--no-warnings',
    '--no-simulate',
    '--no-plugin-dirs',
    '--encoding',
    'utf-8',
    '--progress',
    '--print',
    'after_move:KAVA_FILE:%(filepath)j',
    '--progress-template',
    '{"status":"%(progress.status)s","downloaded":"%(progress.downloaded_bytes)s","total":"%(progress.total_bytes,progress.total_bytes_estimate)s","speed":"%(progress.speed)s","eta":"%(progress.eta)s"}',
    '--output',
    join(root, 'id__Été.f251.%(ext)s'),
    '--continue',
    '--no-force-overwrites',
    '--no-playlist',
    '--ffmpeg-location',
    join(tools, 'ffmpeg.exe'),
    '--check-formats',
    '-f',
    'bestaudio/best',
    '-x',
    '--audio-format',
    'mp3',
    '--audio-quality',
    '0',
    '--embed-thumbnail',
    '--add-metadata',
    '--',
    'http://127.0.0.1:' + server.address().port + '/fixture.wav'
  ];
  for (const stage of ['initial', 'resume']) {
    const lines = (await run('yt-dlp', args)).split(/\r?\n/);
    if (stage === 'initial')
      assert(
        lines.some((line) => line.includes('"status":"finished"')),
        lines.join('\n')
      );
    const results = lines
      .filter((line) => line.startsWith('KAVA_FILE:'))
      .map((line) => JSON.parse(line.slice(10)));
    assert.deepEqual(
      results,
      [join(root, 'id__Été.f251.mp3')],
      lines.join('\n')
    );
    const probe = JSON.parse(
      await run('ffprobe', [
        '-v',
        'error',
        '-of',
        'json',
        '-show_entries',
        'stream=codec_name,duration',
        results[0]
      ])
    );
    assert.equal(probe.streams[0].codec_name, 'mp3');
    assert(Math.abs(Number(probe.streams[0].duration) - 2) < 0.1);
    console.log('OK yt-dlp ' + stage + ', correct final file, actual MP3');
  }
  // Reproduce X's codec metadata with generated media only, served on loopback.
  await run('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=160x180:rate=15:duration=2',
    '-i',
    'fixture.wav',
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-c:v',
    'libx264',
    '-g',
    '15',
    '-preset',
    'ultrafast',
    '-c:a',
    'aac',
    'direct.mp4'
  ]);
  const files = new Map([
    ['/direct.mp4', [await readFile(join(root, 'direct.mp4')), 'video/mp4']]
  ]);
  for (const track of ['video', 'audio']) {
    await run('ffmpeg', [
      '-v',
      'error',
      '-i',
      'direct.mp4',
      '-map',
      '0:' + track[0],
      '-c',
      'copy',
      '-hls_time',
      '1',
      '-hls_list_size',
      '0',
      '-f',
      'hls',
      track + '.m3u8'
    ]);
    const list = await readFile(join(root, track + '.m3u8'));
    files.set('/' + track + '.m3u8', [list, 'application/vnd.apple.mpegurl']);
    for (const name of list
      .toString()
      .split(/\r?\n/)
      .filter((s) => /^(video|audio)\d+\.ts$/.test(s)))
      files.set('/' + name, [await readFile(join(root, name)), 'video/mp2t']);
  }
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    const data = files.get(req.url);
    if (!data) {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, {
        'content-type': data[1],
        'content-length': data[0].length
      })
      .end(data[0]);
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const info = join(root, 'metadata.json');
  await writeFile(
    info,
    JSON.stringify({
      id: 'kava-test',
      title: 'Kava test',
      extractor: 'generic',
      extractor_key: 'Generic',
      webpage_url: origin + '/direct.mp4',
      duration: 2,
      formats: [
        {
          format_id: 'hls-audio-128000-Audio',
          url: origin + '/audio.m3u8',
          protocol: 'm3u8_native',
          ext: 'mp4',
          abr: 128,
          vcodec: 'none'
        },
        {
          format_id: 'hls-9916',
          url: origin + '/video.m3u8',
          protocol: 'm3u8_native',
          ext: 'mp4',
          width: 160,
          height: 180,
          vcodec: 'avc1.640032',
          acodec: 'none'
        },
        {
          format_id: 'http-25128',
          url: origin + '/direct.mp4',
          protocol: 'http',
          ext: 'mp4',
          width: 160,
          height: 180
        }
      ]
    })
  );
  for (const [key, selector, codecs] of [
    ['direct', 'http-25128', ['aac', 'h264']],
    ['merged', 'hls-9916+hls-audio-128000-Audio', ['aac', 'h264']],
    ['silent', 'hls-9916', ['h264']]
  ]) {
    const out = join(root, key + '-out.mp4');
    await run('yt-dlp', [
      '--ignore-config',
      '--no-plugin-dirs',
      '--no-cache-dir',
      '--no-playlist',
      '--no-simulate',
      '--ffmpeg-location',
      join(tools, 'ffmpeg.exe'),
      '--load-info-json',
      info,
      '-f',
      selector,
      '--merge-output-format',
      'mp4',
      '--embed-thumbnail',
      '--add-metadata',
      '-o',
      out
    ]);
    const result = JSON.parse(
      await run('ffprobe', [
        '-v',
        'error',
        '-of',
        'json',
        '-show_entries',
        'stream=codec_name:format=duration',
        out
      ])
    );
    assert.deepEqual(result.streams.map((s) => s.codec_name).sort(), codecs);
    assert(Math.abs(Number(result.format.duration) - 2) < 0.18);
    console.log('OK MP4 ' + key + ', ' + codecs.join(' + '));
  }
} finally {
  server?.close();
  if (
    dirname(resolve(root)) === resolve(tmpdir()) &&
    basename(root).startsWith('kava-formats-')
  ) {
    await rm(root, { recursive: true, force: true });
  }
}
