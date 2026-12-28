// Run after npm run build and cargo build --manifest-path src-tauri/Cargo.toml.
// Uses the actual WebView2 and Rust broker with synthetic local media.
import { readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { startLab, fixtureServer, samples, until } from './windows-lab.mjs';
const lab = await startLab();
const dir = 'output/playwright';
await mkdir(dir, { recursive: true });
let page, server;
const messages = [];
const invoke = (cmd, args = {}) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [cmd, args]
  );
const role = (name, root = page) =>
  root.getByRole('button', { name, exact: true });
async function start() {
  page = await lab.start();
  page.on('pageerror', (e) => messages.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning')
      messages.push(m.text().slice(0, 300));
  });
  await page.waitForFunction(() => document.querySelector('.kava-rail'));
}
async function play(title, kind) {
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog').last();
  await dialog.getByRole('searchbox').fill(title);
  await role('Lire · ' + title, dialog).click();
  await page.waitForFunction(
    (tag) => {
      const el = document.querySelector(tag);
      return (
        el &&
        !el.paused &&
        el.readyState >= 2 &&
        el.currentTime > 0.3 &&
        (tag === 'audio' || el.videoWidth > 0)
      );
    },
    kind,
    { timeout: 17000 }
  );
  const stream = await page
    .locator(kind)
    .evaluate((el) => ({
      seconds: el.duration,
      width: el.videoWidth || 0,
      hasAudio: (el.webkitAudioDecodedByteCount ?? 0) > 0
    }));
  assert.ok(Math.abs(stream.seconds - 24) < 1, JSON.stringify(stream));
  if (kind === 'video') assert.equal(stream.width, 640);
  console.log('PLAY', title, stream);
}
async function stopVideo() {
  await role(
    'Fermer',
    page.getByRole('dialog').filter({ has: page.locator('video') })
  ).click();
  await page.locator('video').waitFor({ state: 'detached', timeout: 4000 });
}
try {
  const root = await samples(lab.dir);
  server = await fixtureServer(root);
  await start();
  const address = (name) => server.origin + '/' + name;
  const list = await invoke('library_edit_playlist', {
    payload: { action: 'collect', name: 'Atelier', ids: [] }
  });
  const saved = {};
  for (const [file, title, kind] of [
    ['sample.mp4', 'Instant direct', 'video'],
    ['sample.m4a', 'Signal audio', 'audio'],
    ['sample.m3u8', 'Instant HLS', 'video'],
    ['sample.mpd', 'Instant DASH', 'video']
  ]) {
    const item = await invoke('online_save', {
      link: { title, kind, url: address(file), durationSec: 24 },
      playlistId: list.id
    });
    saved[file] = item;
  }
  assert.equal((await invoke('library_get_items')).length, 4);
  assert.equal(
    server.received.length,
    0,
    'Saving links must not resolve or download media'
  );
  await assert.rejects(
    invoke('online_open', {
      preview: { url: address('locked.m3u8'), title: 'Chiffré', kind: 'video' }
    }),
    /protég/i
  );
  assert.ok(!server.received.some((r) => r.name === 'unused'));
  await play('Instant direct', 'video');
  const streamed = server.received.filter(
    (e) => e.name === 'sample.mp4' && e.sent
  );
  assert.ok(
    !streamed.some((r) => r.end >= 4 * 1024 * 1024),
    'Expected an early frame before the last range'
  );
  console.log('First frame arrived with', streamed.length, 'range(s) sent');
  const original = await page.locator('video').elementHandle();
  await role('Activer le mini-lecteur').click();
  await page.locator('.video-docked video').waitFor();
  assert.equal(
    await original.evaluate((el) => el === document.querySelector('video')),
    true
  );
  await page.locator('.k-player-cover').click();
  await page.waitForFunction(
    () => !document.querySelector('.video-docked video')
  );
  await page.locator('video').evaluate((el) => {
    el.currentTime = 17;
  });
  await page.waitForFunction(
    () => document.querySelector('video').currentTime > 17.2
  );
  const overview = await invoke('storage_overview');
  assert.ok(overview.cache > 0 && overview.cache <= 32 * 1024 * 1024);
  const direct = saved['sample.mp4'];
  await invoke('library_set_favorite', { id: direct.id, favorite: true });
  await invoke('online_offline', { id: direct.id });
  const local = await until(
    async () => {
      const item = (await invoke('library_get_items')).find(
        (v) => v.id === direct.id
      );
      return item?.path ? item : null;
    },
    'No validated offline copy',
    30000
  );
  assert.ok(local.path.startsWith(lab.dir));
  const expected = await readFile(join(root, 'sample.mp4'));
  assert.ok(
    expected.equals(await readFile(local.path)),
    'Direct MP4 bytes changed'
  );
  assert.ok((await invoke('library_get_favorites')).includes(direct.id));
  assert.equal(
    (await invoke('library_get_items')).filter((i) => i.id === direct.id)
      .length,
    1
  );
  assert.ok(
    (await invoke('library_get_playlists'))
      .find((p) => p.id === list.id)
      ?.itemIds.includes(direct.id),
    'Offline operation moved playlist item'
  );
  const entries = server.received.filter((r) => r.name === 'sample.mp4');
  console.log(
    'OFFLINE',
    expected.length,
    'bytes',
    overview.cache,
    'cached',
    entries.length,
    'requests'
  );
  assert.ok(
    entries.some((r) => r.ifMatch),
    'No strong ETag verification'
  );
  assert.equal(
    entries.filter((r) => r.start === 0 && r.end > 1024).length,
    1,
    'Initial range fetched twice'
  );
  assert.equal(
    (await invoke('storage_check', { ids: [direct.id] }))[0].state,
    'ready'
  );
  if (await page.locator('video').count()) await stopVideo();
  await play('Signal audio', 'audio');
  await play('Instant HLS', 'video');
  await page.locator('video').evaluate((v) => {
    v.currentTime = 10;
  });
  await page.waitForFunction(
    () => document.querySelector('video').currentTime > 10.4
  );
  await stopVideo();
  await play('Instant DASH', 'video');
  await stopVideo();
  assert.equal((await invoke('online_list')).length, 4);
  await lab.stop();
  await start();
  assert.equal((await invoke('online_list')).length, 4);
  assert.ok((await invoke('library_get_favorites')).includes(direct.id));
  assert.equal(
    (await invoke('library_get_playlists')).find((l) => l.id === list.id)
      .itemIds.length,
    4
  );
  console.log('OK SQLite links, favorites and playlist order after restart');
  if (process.argv.includes('--complete')) {
    const { verifyHybrid } = await import('./verify-hybrid.mjs');
    await verifyHybrid({
      page,
      lab,
      invoke,
      play,
      stopVideo,
      saved,
      list,
      root,
      address
    });
  }
  assert.deepEqual(
    messages.filter((m) => !/preloaded|Tracking Prevention/i.test(m)),
    []
  );
} catch (error) {
  if (page) {
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1200 })
          .catch(() => '')
      ).slice(-1000),
      messages
    );
    console.error(
      await page
        .evaluate(() =>
          [...document.querySelectorAll('video,audio')].map((e) => [
            e.currentSrc.slice(0, 32),
            e.error?.message,
            e.currentTime,
            e.duration,
            e.paused,
            e.readyState
          ])
        )
        .catch(() => null)
    );
    await page
      .screenshot({ path: join(dir, 'native-failure.png'), timeout: 3000 })
      .catch(() => {});
  }
  console.error(
    'Local fixture',
    server?.received.slice(-10),
    lab.logs.slice(-950)
  );
  throw error;
} finally {
  server?.close();
  await lab.dispose();
}
