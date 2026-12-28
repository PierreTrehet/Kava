// A real, muted WebView2 with its own synthetic catalog. Requires a custom-protocol debug build.
import { createHash } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { startLab, generate, until } from './windows-lab.mjs';

const lab = await startLab();
const folder = resolve('output/playwright');
const debug = [];
let page;
const call = (cmd, params = {}) =>
  page.evaluate(
    ([command, args]) => window.__TAURI_INTERNALS__.invoke(command, args),
    [cmd, params]
  );
const dialog = () => page.getByRole('dialog').last();
const button = (name, root = page) =>
  root.getByRole('button', { name, exact: true });
const digest = async (path) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
const native = () => call('player_state');
const files = ['Jonction 1.flac', 'Jonction 2.flac', 'Mesure.wav', 'Ecran.mp4'];

async function fixtures() {
  await mkdir(folder, { recursive: true });
  for (const [i, delta] of [-8, 8].entries()) {
    generate(lab.dir, [
      '-f',
      'lavfi',
      '-i',
      'sine=f=500:r=48000:d=12',
      '-af',
      'volume=' + delta + 'dB',
      '-metadata',
      'title=Jonction ' + (i + 1),
      '-metadata',
      'artist=Kava',
      '-metadata',
      'album=Laboratoire',
      '-metadata',
      'REPLAYGAIN_TRACK_GAIN=' + -delta + ' dB',
      '-metadata',
      'REPLAYGAIN_ALBUM_GAIN=-3.5 dB',
      '-metadata',
      'REPLAYGAIN_TRACK_PEAK=0.35',
      '-metadata',
      'REPLAYGAIN_ALBUM_PEAK=0.4',
      '-c:a',
      'flac',
      join('audio', files[i])
    ]);
  }
  generate(lab.dir, [
    '-f',
    'lavfi',
    '-i',
    'sine=f=700:r=44100:d=14',
    '-af',
    'volume=-6dB',
    'audio/Mesure.wav'
  ]);
  generate(lab.dir, [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=480x270:rate=20:duration=12',
    '-f',
    'lavfi',
    '-i',
    'sine=f=450:r=44100:d=12',
    '-c:v',
    'libx264',
    '-threads',
    '2',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'ultrafast',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    'video/Ecran.mp4'
  ]);
}

async function boot(html) {
  process.env.KAVA_FORCE_HTML = html ? '1' : '0';
  page = await lab.start();
  page.on('pageerror', (error) => debug.push('error ' + error.message));
  page.on('console', (m) => {
    if (m.type() === 'warning' || m.type() === 'error')
      debug.push(m.text().slice(0, 280));
  });
  await page.locator('.kava-rail').waitFor();
  await call('library_rescan_items');
  const rows = await until(async () => {
    const items = await call('library_get_items');
    return items.length === 4 && items;
  }, 'Expected four local fixtures');
  return files.map((file) => {
    const row = rows.find((item) => basename(item.path) === file);
    assert.ok(row && row.path.startsWith(lab.dir));
    return row;
  });
}

async function launch(query) {
  await page.keyboard.press('Control+k');
  await dialog().getByRole('searchbox').fill(query);
  const results = dialog().getByRole('button', {
    name: new RegExp('^Lire · ' + query)
  });
  await results.first().waitFor();
  const labels = await results.evaluateAll((buttons) =>
    buttons.map((b) => b.getAttribute('aria-label').slice('Lire · '.length))
  );
  await results.first().click();
  return labels;
}

async function controls(root = page.locator('.k-player-track')) {
  await button('Repères et outils de lecture', root).click();
  await button('Lecture', dialog()).click();
  return dialog().getByRole('combobox', { name: /Équilibrage sonore/ });
}

async function broker([a, b, c, video]) {
  const levels = [];
  for (const row of [a, b]) {
    const meta = await call('listening_metadata', { id: row.id });
    const measurement = await call('player_analyze_level', { id: row.id });
    assert.equal(meta.gain.album, -3.5);
    assert.equal(meta.gain.track, row === a ? 8 : -8);
    assert.ok(Math.abs(measurement.duration - 12) < 0.1);
    levels.push(measurement.gain);
  }
  assert.ok(Math.abs(levels[0] - levels[1] - 16) < 0.2);
  await assert.rejects(call('player_analyze_level', { id: 'unknown-media' }));
  const loaded = await call('player_load', {
    payload: { path: a.path, kind: 'audio', startMs: 9500, gainDb: 8 }
  });
  assert.equal(loaded.engine, 'mpv');
  const plan = { id: a.id, path: a.path, db: 8, continuous: true };
  const next = { id: b.id, path: b.path, db: -8, fade: 0 };
  const prepare = (overrides) =>
    call('player_mix', { plan: { ...plan, next: { ...next, ...overrides } } });
  assert.equal(await prepare({ id: video.id, path: video.path }), false);
  assert.equal(await prepare({ id: 'unknown-media' }), false);
  assert.equal(await prepare({ path: c.path }), false);
  assert.equal(await prepare({}), true);
  await call('player_unqueue', { ids: [b.id] });
  await call('player_play');
  await until(
    async () => (await native()).state === 'ended',
    'Deleted successor still open',
    5000
  );
  assert.equal((await native()).path, a.path);
  await call('player_load', {
    payload: { path: a.path, kind: 'audio', startMs: 9900, gainDb: 8 }
  });
  assert.equal(await prepare({}), true);
  await call('player_play');
  const joined = await until(
    async () => {
      const snap = await native();
      return snap.path === b.path && snap.positionMs > 50 && snap;
    },
    'mpv failed to transition',
    5500
  );
  assert.deepEqual(joined.joined, { from: a.id, id: b.id });
  assert.equal(joined.state, 'playing');
  assert.ok(joined.positionMs < 950);
  // Remove the successor exactly after mpv started it and before the UI could acknowledge the change.
  await call('player_unqueue', { ids: [b.id] });
  assert.equal((await native()).state, 'idle');
  console.log(
    'Native sequence, boundary removal, FFmpeg and metadata OK',
    levels,
    joined.positionMs,
    'ms'
  );
}

async function mpvUi() {
  const [first, second] = await launch('Jonction');
  assert.ok(first && second);
  await until(
    async () => (await native()).state === 'playing',
    'No native playback'
  );
  const mode = await controls();
  await mode.selectOption('album');
  await dialog()
    .getByText(/ReplayGain · album · .*3,5 dB/)
    .waitFor();
  await mode.selectOption('track');
  await dialog()
    .getByText(/ReplayGain · piste · .*8,0 dB/)
    .waitFor();
  await dialog()
    .getByRole('checkbox', { name: /Enchaîner la musique locale/ })
    .check();
  await dialog()
    .getByRole('combobox', { name: /Fondus entre les titres/ })
    .selectOption('3');
  await page.screenshot({ path: join(folder, 'audio-levels.png') });
  await page.keyboard.press('Escape');
  await delay(300);
  await call('player_seek', { payload: { positionMs: 9000 } });
  const start = performance.now();
  await page
    .locator('.k-player-track')
    .getByText(second, { exact: true })
    .first()
    .waitFor({ timeout: 6000 });
  const elapsed = performance.now() - start;
  const state = await native();
  assert.equal(basename(state.path), second + '.flac');
  assert.equal(state.state, 'playing');
  assert.ok(state.positionMs < 1800);
  assert.ok(await page.locator('audio').evaluate((el) => el.paused));
  console.log(
    'WebView2 retained the native successor',
    first,
    second,
    Math.round(elapsed),
    'ms'
  );
  await launch('Mesure');
  const local = await controls();
  assert.equal(await local.inputValue(), 'track');
  await button('Analyser le volume', dialog()).click();
  await dialog()
    .getByText(/Analyse locale · piste/)
    .waitFor();
  await page.keyboard.press('Escape');
}

async function htmlUi() {
  // Read the real PCM downstream of the local gain graph. Direct HTML outputs are observed
  // only after the controls have settled. No test oscillator is attached to the WebView.
  await page.evaluate(() => {
    const meters = new WeakMap();
    const routes = new WeakMap();
    const original = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (dest, ...args) {
      const result = original.call(this, dest, ...args);
      if (this instanceof GainNode && dest instanceof WaveShaperNode)
        routes.set(this, dest);
      if (this instanceof MediaElementAudioSourceNode && routes.has(dest)) {
        const node = this.context.createAnalyser();
        original.call(routes.get(dest), node);
        meters.set(this.mediaElement, node);
      }
      return result;
    };
    window.readSyntheticRms = async () => {
      const audio = document.querySelector('audio');
      let node = meters.get(audio);
      if (!node) {
        const ctx = new AudioContext();
        node = ctx.createAnalyser();
        ctx.createMediaElementSource(audio).connect(node);
        node.connect(ctx.destination);
        meters.set(audio, node);
      }
      node.fftSize = 4096;
      await new Promise((done) => setTimeout(done, 250));
      const samples = new Float32Array(node.fftSize);
      node.getFloatTimeDomainData(samples);
      return (
        10 * Math.log10(samples.reduce((a, s) => a + s * s, 0) / samples.length)
      );
    };
  });
  const [first, second] = await launch('Jonction');
  assert.ok(first && second);
  const output = page.locator('audio');
  await page.waitForFunction(() => {
    const a = document.querySelector('audio');
    return a && !a.paused && a.currentTime > 0.4;
  });
  assert.equal((await native()).engine, 'mediaElement');
  const mode = await controls();
  assert.equal(await mode.inputValue(), 'track');
  await dialog()
    .getByText(/ReplayGain · piste · .*8,0 dB/)
    .waitFor();
  await page.keyboard.press('Escape');
  const audible = await output.evaluate((a) => ({
    volume: a.volume,
    origin: a.crossOrigin,
    position: a.currentTime
  }));
  assert.equal(audible.origin, 'anonymous');
  assert.ok(audible.volume > 0);
  const beforeRms = await page.evaluate(() => window.readSyntheticRms());
  await output.evaluate((a) => {
    a.currentTime = a.duration - 1;
  });
  await page
    .locator('.k-player-track')
    .getByText(second, { exact: true })
    .first()
    .waitFor({ timeout: 6000 });
  await page.waitForFunction(() => {
    const a = document.querySelector('audio');
    return a && !a.paused && a.currentTime > 0.6;
  });
  const after = await output.evaluate((a) => ({
    volume: a.volume,
    position: a.currentTime
  }));
  const afterRms = await page.evaluate(() => window.readSyntheticRms());
  console.log('HTML audio', first, audible, beforeRms, second, after, afterRms);
  assert.ok(
    Number.isFinite(beforeRms) &&
      Number.isFinite(afterRms) &&
      Math.abs(beforeRms - afterRms) < 0.25
  );
  await launch('Ecran');
  const video = page.locator('video');
  await page.waitForFunction(() => {
    const v = document.querySelector('video');
    return v && !v.paused && v.currentTime > 0.4 && v.videoWidth > 0;
  });
  assert.ok(await output.evaluate((a) => a.paused));
  const settings = await controls(page.locator('.video-header'));
  assert.equal(await settings.inputValue(), 'track');
  await button('Analyser le volume', dialog()).click();
  await dialog()
    .getByText(/Analyse locale · piste/)
    .waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await video.evaluate((v) => !v.paused && v.videoWidth === 480));
  console.log('One active HTML video and generated analysis OK');
}

try {
  await fixtures();
  const rows = await boot(false);
  const fingerprints = await Promise.all(rows.map((row) => digest(row.path)));
  await broker(rows);
  await mpvUi();
  await lab.stop();
  const reopened = await boot(true);
  await htmlUi();
  assert.deepEqual(
    await Promise.all(reopened.map((row) => digest(row.path))),
    fingerprints
  );
  assert.deepEqual(
    debug.filter((s) => s.startsWith('error ')),
    []
  );
  console.log('Desktop audio lab passed, four originals unchanged');
} catch (e) {
  console.log('Audio debug', debug.slice(-10), lab.logs.slice(-250));
  console.log(
    'Visible UI',
    await page
      ?.locator('body')
      .innerText({ timeout: 1500 })
      .then((t) => t.slice(-750))
      .catch(() => undefined)
  );
  await page
    ?.screenshot({ path: join(folder, 'audio-error.png') })
    .catch(() => undefined);
  throw e;
} finally {
  await lab.dispose();
}
