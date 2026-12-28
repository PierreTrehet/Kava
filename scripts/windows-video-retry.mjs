// The docked player must handle a retry and a same-id link change without
// recreating the viewer or starting a paused selection.
import { startLab, generate, fixtureServer, until } from './windows-lab.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const lab = await startLab();
let server, page;
const invoke = (cmd, args = {}) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [cmd, args]
  );
const video = () =>
  page
    .locator('video')
    .evaluate((el) => ({
      time: el.currentTime,
      playing: !el.paused,
      width: el.videoWidth,
      url: el.currentSrc.slice(0, 20)
    }));
const loaded = (width) =>
  until(
    async () => {
      const snapshot = await video();
      return (
        snapshot.playing &&
        snapshot.time > 0.3 &&
        snapshot.width === width &&
        snapshot
      );
    },
    'Expected video ' + width + ' in docked player',
    8500
  );
try {
  const root = join(lab.dir, 'synthetic');
  await mkdir(root);
  const film = (name, width) =>
    generate(root, [
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=' + width + 'x180:rate=15:duration=32',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=' + width + ':duration=32',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-threads',
      '2',
      '-movflags',
      '+faststart',
      '-c:a',
      'aac',
      name
    ]);
  film('new.mp4', 480);
  server = await fixtureServer(root);
  page = await lab.start();
  await page.locator('.kava-rail').waitFor();
  const toggle = page.locator('.k-player .k-main-play');
  const title = 'Atelier vidéo';
  const { id } = await invoke('online_save', {
    link: { url: server.origin + '/lost.mp4', title, kind: 'video' }
  });
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog').last();
  await dialog.getByRole('searchbox').fill(title);
  await dialog
    .getByRole('button', { name: 'Lire · ' + title, exact: true })
    .click();
  await page
    .locator('[role=alert] button')
    .filter({ hasText: /R[ée]essayer/i })
    .first()
    .waitFor({ timeout: 7000 });
  await page
    .getByRole('button', { name: 'Activer le mini-lecteur', exact: true })
    .click();
  const element = await page.locator('.video-docked video').elementHandle();
  film('lost.mp4', 320);
  await toggle.click();
  await loaded(320);
  console.log('PASS docked video retries after a failed open');
  await page.locator('video').evaluate((el) => {
    el.currentTime = 8;
  });
  await until(async () => (await video()).time > 8.1, 'seek');
  await toggle.click();
  const before = await video();
  assert.equal(before.playing, false);
  await invoke('online_replace', { id, url: server.origin + '/new.mp4' });
  await delay(1000);
  assert.equal((await video()).playing, false);
  await toggle.click();
  const after = await loaded(480);
  assert.ok(
    after.time >= before.time - 0.25 && after.time < before.time + 1.5,
    'Position should survive repair'
  );
  assert.equal(
    await element.evaluate(
      (el) => el === document.querySelector('.video-docked video')
    ),
    true
  );
  console.log(
    'PASS docked video replacement respects pause, same element and position',
    before.time,
    after.time
  );
} catch (error) {
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1200 })
          .catch(() => '')
      ).slice(-430),
      await video().catch(() => {})
    );
  throw error;
} finally {
  server?.close();
  await lab.dispose();
}
