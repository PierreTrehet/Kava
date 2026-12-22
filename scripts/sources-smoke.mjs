// Explicit opt-in. Public posts can disappear or require sign-in.
// Matches the single-item commands in src-tauri/src/worker.rs. Never reads browser cookies.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';

import { media } from './public-samples.mjs';

const keep = process.argv.includes('--keep');
const parent = keep ? resolve('target') : tmpdir();
const root = await mkdtemp(join(parent, 'kava-sources-'));
const tools = resolve('src-tauri/resources/bin/win-x64');
const binary = (name) => join(tools, name + '.exe');
const run = async (name, args) =>
  (
    await promisify(execFile)(binary(name), args, {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 120_000
    })
  ).stdout;

async function verify(entry) {
  const { id, url, audio } = entry;
  const stdout = await run('yt-dlp', [
    '--newline',
    '--ignore-config',
    '--no-warnings',
    '--no-simulate',
    '--no-plugin-dirs',
    '--no-cache-dir',
    '--socket-timeout',
    '20',
    '--retries',
    '2',
    '--extractor-retries',
    '2',
    '--progress-delta',
    '0.25',
    '--encoding',
    'utf-8',
    '--progress',
    '--print',
    'after_move:KAVA_FILE:%(filepath)j',
    '--output',
    join(root, id + '.%(ext)s'),
    '--continue',
    '--no-force-overwrites',
    '--no-playlist',
    '--ffmpeg-location',
    binary('ffmpeg'),
    ...(audio
      ? [
          '--check-formats',
          '-f',
          'bestaudio/best',
          '-x',
          '--audio-format',
          'mp3',
          '--audio-quality',
          '0'
        ]
      : ['-f', 'bv*+ba/b', '--merge-output-format', 'mp4']),
    '--embed-thumbnail',
    '--add-metadata',
    '--',
    url
  ]);
  const result = stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith('KAVA_FILE:'));
  assert.equal(result.length, 1, 'Expected a single output');
  const path = JSON.parse(result[0].slice(10));
  assert.equal(dirname(resolve(path)), resolve(root));
  const { streams, format } = JSON.parse(
    await run('ffprobe', [
      '-v',
      'error',
      '-show_format',
      '-show_streams',
      '-of',
      'json',
      path
    ])
  );
  const video = streams.find(
    (s) => s.codec_type === 'video' && !s.disposition.attached_pic
  );
  const sound = streams.find((s) => s.codec_type === 'audio');
  const cover = streams.find((s) => s.disposition.attached_pic);
  assert.ok(
    Math.abs(Number(format.duration) - entry.duration) < 2,
    'Unexpected duration'
  );
  if (audio) {
    assert.equal(sound?.codec_name, 'mp3');
    assert.equal(video, undefined);
    assert.ok(cover, 'Missing embedded artwork');
  } else {
    assert.ok(video, 'No playable video stream');
    assert.equal(video.height > video.width ? 'portrait' : 'wide', entry.shape);
  }
  // Decode the entire file and its sound, omitting any embedded picture from playback.
  await run('ffmpeg', [
    '-v',
    'error',
    '-xerror',
    '-nostdin',
    '-i',
    path,
    '-map',
    '0:V?',
    '-map',
    '0:a?',
    '-f',
    'null',
    '-'
  ]);
  const info = {
    ...entry,
    file: basename(path),
    seconds: Number(format.duration),
    picture: cover?.codec_name ?? null,
    video: video ? [video.codec_name, video.width, video.height] : null,
    sound: sound?.codec_name ?? null
  };
  console.log(
    'OK',
    id,
    info.seconds,
    's',
    info.video,
    info.sound,
    'cover',
    info.picture
  );
  return info;
}

try {
  const verified = [];
  for (const entry of media) {
    try {
      verified.push(await verify(entry));
    } catch (error) {
      console.error(
        'FAIL',
        entry.id,
        error.stderr?.trim().slice(-750) || error.message
      );
      process.exitCode = 1;
    }
  }
  if (verified.length && !process.argv.includes('--download-only')) {
    const { testSourcePlayback } = await import('./sources-ui.mjs');
    await testSourcePlayback(root, verified, tools);
  }
  if (keep) {
    await writeFile(
      join(root, 'sources.json'),
      JSON.stringify(verified, null, 2) + '\n'
    );
    console.log(root);
  }
} finally {
  if (
    !keep &&
    dirname(resolve(root)) === resolve(parent) &&
    basename(root).startsWith('kava-sources-')
  ) {
    await rm(root, { recursive: true, force: true });
  }
}
