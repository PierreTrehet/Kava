// Recreate a link-only video without a muxed format. This uses the real
// extractor, broker, Shaka and WebView2. Nothing leaves the loopback server.
import { startLab, samples, generate, fixtureServer } from './windows-lab.mjs';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const lab = await startLab();
let server;
try {
  const root = await samples(lab.dir);
  for (const track of ['picture', 'sound']) {
    generate(root, [
      '-i',
      'sample.mp4',
      '-map',
      track === 'picture' ? '0:v' : '0:a',
      '-c',
      'copy',
      '-f',
      'hls',
      '-hls_time',
      '4',
      '-hls_playlist_type',
      'vod',
      track + '.m3u8'
    ]);
  }
  const master = (audio) =>
    [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Main",LANGUAGE="en",DEFAULT=YES,AUTOSELECT=YES,URI="' +
        audio +
        '"',
      '#EXT-X-STREAM-INF:BANDWIDTH=2800000,CODECS="avc1.42C01E,mp4a.40.2",RESOLUTION=640x360,AUDIO="a"',
      'picture.m3u8',
      ''
    ].join('\n');
  await writeFile(join(root, 'pair.m3u8'), master('sound.m3u8'));
  await writeFile(
    join(root, 'post.html'),
    '<title>Essai</title><video controls><source src="pair.m3u8" type="application/x-mpegURL"></video>'
  );
  server = await fixtureServer(root);
  let page = await lab.start();
  const notifications = [];
  page.on('pageerror', (e) => notifications.push(e.message));
  const invoke = (cmd, args = {}) =>
    page.evaluate(
      ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
      [cmd, args]
    );
  const title = 'Pistes de test';
  const { id } = await invoke('online_save', {
    link: {
      title,
      kind: 'video',
      url: server.origin + '/post.html',
      durationSec: 24
    }
  });
  assert.equal(server.received.length, 0);
  const plan = await invoke('online_open', { id });
  assert.equal(plan.kind, 'hls');
  assert.equal(plan.master, 'https://kava.invalid/paired');
  assert.ok(server.received.every((r) => !r.name.endsWith('.ts')));
  await assert.rejects(
    invoke('online_segment', {
      id: plan.id,
      route: server.origin + '/sample.mp4',
      manifest: false
    })
  );
  await invoke('online_close', { id: plan.id });
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog').last();
  await dialog.getByRole('searchbox').fill(title);
  await dialog
    .getByRole('button', { name: 'Lire · ' + title, exact: true })
    .click();
  const decoded = async (seconds) =>
    page.waitForFunction(
      (min) => {
        const el = document.querySelector('video');
        return (
          el &&
          !el.paused &&
          el.currentTime > min &&
          el.videoWidth === 640 &&
          el.webkitAudioDecodedByteCount > 0
        );
      },
      seconds,
      { timeout: 25000 }
    );
  await decoded(0.7);
  const video = page.locator('video').first();
  const before = await video.evaluate((el) => {
    el.currentTime = 13;
    return el.webkitAudioDecodedByteCount;
  });
  await decoded(14);
  assert.ok(
    await video.evaluate((el, n) => el.webkitAudioDecodedByteCount > n, before)
  );
  assert.ok(
    server.received.some((r) => r.sent && /^picture\d+\.ts$/.test(r.name))
  );
  assert.ok(
    server.received.some((r) => r.sent && /^sound\d+\.ts$/.test(r.name))
  );
  assert.ok(!server.received.some((r) => r.name === 'sample.mp4'));
  const picture = server.received.filter((r) =>
    /^picture\d+\.ts$/.test(r.name)
  );
  assert.ok(picture.length > 1);
  assert.ok(
    new Set(picture.map((r) => r.clientPort)).size < picture.length,
    'The video track can reuse a validated HTTP connection'
  );
  const saved = await invoke('library_get_items');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].id, id);
  assert.ok(!saved[0].path);
  assert.deepEqual(notifications, []);
  console.log(
    'OK link only, separate audio and video, bounded aliases and seek in WebView2'
  );

  // Keep only the audio of the very same post. Even when the extractor
  // points both formats at the master, do not fetch a video segment.
  await lab.stop();
  page = await lab.start();
  const first = server.received.length;
  const audio = 'Uniquement le son';
  await invoke('online_save', {
    link: {
      title: audio,
      kind: 'audio',
      url: server.origin + '/post.html',
      durationSec: 24
    }
  });
  await page.keyboard.press('Control+k');
  const find = page.getByRole('dialog').last();
  await find.getByRole('searchbox').fill(audio);
  await find
    .getByRole('button', { name: 'Lire · ' + audio, exact: true })
    .click();
  await page.waitForFunction(
    () => {
      const el = document.querySelector('audio');
      return (
        el &&
        !el.paused &&
        el.currentTime > 1 &&
        el.webkitAudioDecodedByteCount > 0
      );
    },
    null,
    { timeout: 20000 }
  );
  const requests = server.received.slice(first).filter((r) => r.sent);
  assert.ok(requests.some((r) => /^sound\d+\.ts$/.test(r.name)));
  assert.ok(
    !requests.some((r) => /^picture\d+\.ts$/.test(r.name)),
    'Do not stream the picture for an audio-only link'
  );
  assert.ok((await invoke('library_get_items')).every((i) => !i.path));
  console.log(
    'OK audio-only link using the audio rendition without fetching any frames'
  );
} finally {
  server?.close();
  await lab.dispose();
}
