// Exercise real WebView2 decoding, a manual bitrate and a replacement live feed.
import { startLab, generate, fixtureServer, until } from './windows-lab.mjs';
import { join } from 'node:path';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const lab = await startLab();
let server, page;
const errors = [];
try {
  const root = join(lab.dir, 'synthetic');
  await mkdir(root);
  for (const rate of [64, 160]) {
    const name = 'audio' + rate;
    generate(root, [
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=' + rate * 4 + ':duration=72',
      '-c:a',
      'aac',
      '-b:a',
      rate + 'k',
      '-f',
      'hls',
      '-hls_time',
      '4',
      '-hls_list_size',
      '0',
      '-hls_segment_type',
      'fmp4',
      '-hls_fmp4_init_filename',
      name + '-init.mp4',
      '-hls_segment_filename',
      name + '-%03d.m4s',
      name + '.m3u8'
    ]);
  }
  await writeFile(
    join(root, 'mix.m3u8'),
    '#EXTM3U\n#EXT-X-VERSION:7\n' +
      [64, 160]
        .map(
          (r) =>
            '#EXT-X-STREAM-INF:BANDWIDTH=' +
            r +
            '000,CODECS="mp4a.40.2"\naudio' +
            r +
            '.m3u8\n'
        )
        .join('')
  );
  const live = (await readFile(join(root, 'audio64.m3u8'), 'utf8')).replace(
    /#EXT-X-ENDLIST.*/,
    ''
  );
  await writeFile(join(root, 'live.m3u8'), live);
  server = await fixtureServer(root);
  page = await lab.start();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 140));
  });
  await page.locator('.kava-rail').waitFor();
  const invoke = (cmd, args = {}) =>
    page.evaluate(
      ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
      [cmd, args]
    );
  const button = (label, root = page) =>
    root.getByRole('button', { name: label, exact: true });
  const bar = page.locator('.k-player');
  const keep = button('Conserver hors connexion', bar);
  async function play(title, file) {
    await invoke('online_save', {
      link: { url: server.origin + '/' + file, kind: 'audio', title }
    });
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog').last();
    await dialog.getByRole('searchbox').fill(title);
    await button('Lire · ' + title, dialog).click();
    await bar.getByText(title, { exact: true }).first().waitFor();
    await page.waitForFunction(
      () => {
        const a = document.querySelector('audio');
        return (
          !a.paused &&
          a.readyState >= 2 &&
          a.currentTime > 0.4 &&
          a.webkitAudioDecodedByteCount > 0
        );
      },
      null,
      { timeout: 12000 }
    );
  }
  await play('Flash test', 'live.m3u8');
  assert.equal(await keep.count(), 0, 'No offline action for a live broadcast');
  assert.match(await bar.innerText(), /Direct · HLS/);
  console.log('PASS HLS live audio label, no offline copy button');
  await play('Atelier audio', 'mix.m3u8');
  await keep.waitFor({ timeout: 4000 });
  assert.doesNotMatch(await bar.innerText(), /Direct/);
  const selector = page.getByRole('combobox', {
    name: 'Qualité et langue',
    exact: true
  });
  async function openSettings() {
    await button('Repères et outils de lecture', bar).click();
    await button('Lecture').click();
    await selector.waitFor({ timeout: 3000 });
  }
  await openSettings();
  const options = await selector.locator('option').allTextContents();
  assert.equal(options.length, 3, JSON.stringify(options));
  const selected = server.received
    .filter((r) => r.name.endsWith('.m4s'))
    .at(-1)
    ?.name.includes('160')
    ? 64
    : 160;
  const at = options.findIndex((text) => text.includes(selected.toString()));
  assert.ok(at > 0);
  const before = server.received.length;
  await selector.selectOption({ index: at });
  const choice = await selector.inputValue();
  await until(
    () =>
      server.received
        .slice(before)
        .some(
          (r) =>
            r.name.startsWith('audio' + selected + '-') &&
            r.name.endsWith('.m4s')
        ),
    'The requested bitrate is used',
    10500
  );
  await page.keyboard.press('Escape');
  await selector.waitFor({ state: 'detached' });
  await openSettings();
  assert.equal(await selector.inputValue(), choice);
  await selector.selectOption({ index: 0 });
  assert.deepEqual(errors, []);
  console.log(
    'PASS HLS manual bitrate changed, selection retained after menu close, back to automatic',
    options
  );
} catch (error) {
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-600),
      errors,
      server?.received.slice(-5).map((r) => r.name)
    );
  throw error;
} finally {
  server?.close();
  await lab.dispose();
}
