// A failed link or decoder must be retryable from the bar, including after repair.
import { startLab, generate, fixtureServer, until } from './windows-lab.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const lab = await startLab();
let server, page;
const invoke = (cmd, args = {}) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [cmd, args]
  );
const audio = () =>
  page
    .locator('audio')
    .evaluate((el) => ({
      time: el.currentTime,
      playing: !el.paused,
      duration: el.duration,
      url: el.currentSrc,
      failed: !!el.error
    }));
const loaded = (duration) =>
  until(
    async () => {
      const result = await audio();
      return (
        result.playing &&
        result.time > 0.2 &&
        Math.abs(result.duration - duration) < 0.3 &&
        result
      );
    },
    'Expected to play the ' + duration + 's track after retry',
    8500
  );
try {
  const root = join(lab.dir, 'synthetic');
  await mkdir(root);
  const tone = (name, duration) =>
    generate(root, [
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=323:duration=' + duration,
      '-c:a',
      'aac',
      name
    ]);
  await writeFile(join(root, 'invalid.m4a'), Buffer.alloc(64000));
  tone('repaired.m4a', 30);
  tone('second.m4a', 38);
  server = await fixtureServer(root);
  page = await lab.start();
  await page.locator('.kava-rail').waitFor();
  const bar = page.locator('.k-player');
  const toggle = bar.locator('.k-main-play');
  async function attempt(file, title) {
    const { id } = await invoke('online_save', {
      link: { url: server.origin + '/' + file, title, kind: 'audio' }
    });
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog').last();
    await dialog.getByRole('searchbox').fill(title);
    await dialog
      .getByRole('button', { name: 'Lire · ' + title, exact: true })
      .click();
    await bar
      .getByText(title, { exact: true })
      .first()
      .waitFor({ timeout: 7000 });
    await bar
      .getByRole('button', { name: 'Lire', exact: true })
      .waitFor({ timeout: 8000 });
    await delay(500);
    assert.equal((await audio()).playing, false);
    return id;
  }
  await attempt('lost.m4a', 'Premier essai');
  tone('lost.m4a', 24);
  await toggle.click();
  await loaded(24);
  await toggle.click();
  const paused = await audio();
  assert.equal(paused.playing, false);
  await toggle.click();
  assert.equal(
    (await loaded(24)).url,
    paused.url,
    'Pause and resume reuse the current decoder'
  );
  console.log(
    'PASS audio resolution failure → retry and pause/resume without opening a new source'
  );
  const faulty = await attempt('invalid.m4a', 'Deuxième essai');
  assert(server.received.some((r) => r.name === 'invalid.m4a'));
  const replace = (file) =>
    invoke('online_replace', { id: faulty, url: server.origin + '/' + file });
  await replace('repaired.m4a');
  await delay(650);
  assert.equal(
    (await audio()).playing,
    false,
    'Repair must not start playback'
  );
  await toggle.click();
  await loaded(30);
  console.log(
    'PASS decoder failure → repair and play without changing the item'
  );
  await page.locator('audio').evaluate((el) => {
    el.currentTime = 4;
  });
  await until(async () => (await audio()).time > 4.05, 'seek');
  await toggle.click();
  const original = await audio();
  await replace('second.m4a');
  await delay(850);
  assert.equal((await audio()).playing, false, 'A paused item stays paused');
  await toggle.click();
  const second = await loaded(38);
  assert.ok(
    second.time >= original.time - 0.25 && second.time < original.time + 1.5,
    'Resume the same position'
  );
  console.log(
    'PASS paused link replacement keeps its time and opens the new source',
    original.time,
    second.time
  );
} catch (error) {
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1200 })
          .catch(() => '')
      ).slice(-460),
      await audio().catch(() => {})
    );
  throw error;
} finally {
  server?.close();
  await lab.dispose();
}
