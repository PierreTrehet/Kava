// Real Edge/Chromium playback of synthetic files. Only the desktop IPC is simulated.
// All videos are local, silent and disposable. The real FFmpeg pipe is tested in Rust.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { preview } from 'vite';

const fixture = resolve('output/playwright/fixtures');
await mkdir(fixture, { recursive: true });
const ffmpeg =
  process.env.KAVA_FFMPEG ||
  (process.platform === 'win32'
    ? resolve('src-tauri/resources/bin/win-x64/ffmpeg.exe')
    : 'ffmpeg');
for (const [name, size] of [
  ['direct', '640x360'],
  ['adapted', '270x480'],
  ['square', '360x360']
]) {
  execFileSync(
    ffmpeg,
    [
      '-y',
      '-nostdin',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=duration=16:rate=12:size=' + size,
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=44100:cl=stereo',
      '-t',
      '16',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-threads',
      '2',
      '-pix_fmt',
      'yuv420p',
      '-profile:v',
      'high',
      '-crf',
      '28',
      '-g',
      '12',
      '-c:a',
      'aac',
      '-movflags',
      name === 'adapted'
        ? '+empty_moov+default_base_moof+frag_keyframe'
        : '+faststart',
      '-f',
      'mp4',
      resolve(fixture, name + '.mp4')
    ],
    { cwd: fixture, windowsHide: true }
  );
}
// Simulate a container the browser recognizes, but whose picture it cannot decode.
execFileSync(
  ffmpeg,
  [
    '-y',
    '-nostdin',
    '-loglevel',
    'error',
    '-i',
    resolve(fixture, 'adapted.mp4'),
    '-vn',
    '-c:a',
    'copy',
    resolve(fixture, 'only-audio.mp4')
  ],
  { cwd: fixture, windowsHide: true }
);
const server = await preview({
  configFile: false,
  preview: { host: '127.0.0.1', port: 0 }
});
const url = 'http://127.0.0.1:' + server.httpServer.address().port;
const errors = [];
let browser;
let page;
try {
  browser = await chromium.launch({
    headless: true,
    channel:
      process.env.KAVA_BROWSER ||
      (process.platform === 'win32' ? 'msedge' : undefined)
  });
  page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    locale: 'fr-FR'
  });
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (msg) => {
    if (['warning', 'error'].includes(msg.type()))
      errors.push(msg.text().slice(0, 240));
  });
  await page.route('**/*', (route) => {
    if (
      !route
        .request()
        .url()
        .startsWith(url + '/')
    )
      return route.abort();
    return route.continue();
  });
  await page.goto(url + '/#library', { waitUntil: 'networkidle' });
  const track = page.getByRole('group', {
    name: 'Tropical House Live Set',
    exact: true
  });
  await track.waitFor();
  const button = (name, root = page) =>
    root.getByRole('button', { name, exact: true });
  const dialog = page.locator('[role=dialog][aria-modal="false"]');
  const settings = page.getByRole('dialog', { name: 'Réglages de lecture' });
  const shortcuts = page.getByRole('dialog', { name: 'Raccourcis clavier' });
  const video = dialog.locator('video');
  const ready = () =>
    page.waitForFunction(() => {
      const el = document.querySelector('video');
      return el && el.readyState >= 2 && !el.paused && el.currentTime > 0.15;
    });
  // Install the mock only after the browser demonstration profile was loaded.
  await page.evaluate(() => {
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      convertFileSrc: () => window.mediaUrl,
      async invoke(cmd, args) {
        if (cmd === 'library_sync') return { revision: 'browser' };
        if (cmd === 'player_load') return { engine: 'mediaElement' };
        if (cmd === 'video_prepare' && window.rejectProbe) {
          window.rejectProbe = false;
          throw new Error('Temporary probe failure');
        }
        if (cmd === 'video_prepare')
          return {
            path: args.path,
            durationSec: 16,
            streams: [
              {
                kind: 'video',
                index: 0,
                codec: window.adapted ? 'mpeg4' : 'h264',
                width: window.shape[0],
                height: window.shape[1]
              },
              { kind: 'audio', index: 1, codec: 'aac', label: 'Français' },
              ...(window.adapted
                ? [{ kind: 'audio', index: 3, codec: 'aac', label: 'English' }]
                : []),
              { kind: 'subtitle', index: 2, codec: 'subrip', label: 'Français' }
            ]
          };
        if (cmd === 'video_captions')
          return 'WEBVTT\n\n00:00:00.000 --> 00:00:14.000\nAloha\n';
        if (cmd === 'video_stream_open') {
          window.selectedAudio = args.audio;
          window.offset = 0;
          return 'session';
        }
        if (cmd === 'video_stream_next') {
          const start = window.offset;
          window.offset += 65536;
          return window.bytes.slice(start, window.offset).buffer;
        }
        if (cmd === 'video_stream_close') return;
        if (cmd === 'media_thumbnail') return null;
        if (cmd === 'system_check_runtime') {
          const binary = { present: true, status: 'ok', source: 'bundled' };
          return {
            checkedAt: new Date().toISOString(),
            remoteChecked: false,
            ytDlp: { ...binary, updateAvailable: false },
            ffmpeg: binary,
            ffprobe: binary,
            mpv: binary
          };
        }
        throw new Error('Unmocked IPC ' + cmd);
      }
    };
  });
  for (const [name, width, height] of [
    ['direct', 640, 360],
    ['adapted', 270, 480],
    ['square', 360, 360]
  ]) {
    const bytes = (await readFile(resolve(fixture, name + '.mp4'))).toString(
      'base64'
    );
    await page.evaluate(
      ({ bytes, name, width, height }) => {
        window.shape = [width, height];
        window.bytes = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0));
        window.adapted = name === 'adapted';
        window.mediaUrl = URL.createObjectURL(
          new Blob([window.bytes], { type: 'video/mp4' })
        );
        localStorage.removeItem('kava.media.positions.v1');
      },
      { bytes, name, width, height }
    );
    if (name === 'direct') {
      const bar = page.locator('.k-player');
      const audioTrack = page.getByRole('group', {
        name: 'Paradise Sunset',
        exact: true
      });
      await button('Lire', audioTrack).click();
      await page.waitForFunction(() => !document.querySelector('audio').paused);
      for (const action of ['Ajouter à la file de lecture', 'Lire ensuite']) {
        await button('Plus d’actions', track).click();
        await page.getByRole('menuitem', { name: action, exact: true }).click();
        await button('File de lecture', bar).click();
        await page
          .locator('.k-queue-item .k-queue-track strong')
          .filter({ hasText: 'Tropical House Live Set' })
          .waitFor();
        const titles = await page
          .locator('.k-queue-item .k-queue-track strong')
          .allTextContents();
        assert.equal(
          titles.at(action === 'Lire ensuite' ? 0 : -1),
          'Tropical House Live Set'
        );
        await button('Masquer le volet de lecture').click();
      }
      await page.locator('audio').evaluate((el) => {
        el.currentTime = el.duration - 0.1;
      });
      await ready();
      assert(await page.locator('audio').evaluate((el) => el.paused));
      await page.evaluate(() => {
        window.originalVideo = document.querySelector('video');
      });
      const back = () => button('Activer le mini-lecteur', dialog).click();
      const restore = () => bar.locator('.k-player-cover').click();
      await back();
      const preview = page.locator('.video-docked video');
      await preview.waitFor();
      assert.match(await bar.innerText(), /Tropical House Live Set/);
      await button('Mettre en pause', bar).click();
      await page.waitForFunction(() => window.originalVideo.paused);
      await bar.locator('.kava-range-seek').fill('3');
      await restore();
      await dialog.waitFor();
      assert(
        await video.evaluate(
          (el) => el.paused && Math.abs(el.currentTime - 3) < 0.2
        )
      );
      await button('Lire', dialog).click();
      for (const title of [
        'Transferts',
        'Favoris',
        'Conversions',
        'Bibliothèque'
      ]) {
        const before = await video.evaluate((el) => el.currentTime);
        await button(title, page.locator('.kava-rail')).click();
        await preview.waitFor();
        await page.waitForFunction(
          (at) => window.originalVideo.currentTime > at + 0.1,
          before
        );
        assert(
          await preview.evaluate(
            (el) => el === window.originalVideo && !el.paused
          )
        );
        const box = await preview.boundingBox();
        const slot = await bar.locator('.video-slot').boundingBox();
        for (const key of ['x', 'y', 'width', 'height'])
          assert(Math.abs(box[key] - slot[key]) < 2);
        if (title === 'Favoris')
          await page.screenshot({ path: 'output/playwright/video-bar.png' });
        await restore();
        await dialog.waitFor();
      }
      await back();
      for (const width of [420, 720, 1280]) {
        await page.setViewportSize({ width, height: 650 });
        const slot = await bar.locator('.video-slot').boundingBox();
        const previewBox = await preview.boundingBox();
        assert(
          Math.abs(slot.width - previewBox.width) < 2 &&
            Math.abs(slot.y - previewBox.y) < 2
        );
        assert(
          await bar.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
        );
        if (width === 420)
          await page.screenshot({
            path: 'output/playwright/video-bar-narrow.png'
          });
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      await button('Suivant', bar).click();
      await page.waitForFunction(
        () =>
          !document.querySelector('video') &&
          !document.querySelector('audio').paused
      );
      assert.match(await bar.innerText(), /Ocean Breeze/);
      await button('Précédent', bar).click();
      await ready();
      await video.evaluate((el) => {
        el.currentTime = el.duration - 0.15;
      });
      await page.waitForFunction(
        () =>
          !document.querySelector('video') &&
          !document.querySelector('audio').paused
      );
      assert.match(await bar.innerText(), /Ocean Breeze/);
      console.log(
        'OK mixed queue, automatic transitions, back, dock, seek, restore and navigation'
      );
    }
    await button('Lire', track).click();
    await ready();
    assert.deepEqual(
      await video.evaluate((el) => [
        el.videoWidth,
        el.videoHeight,
        getComputedStyle(el).objectFit
      ]),
      [width, height, 'contain']
    );
    await button('Mettre en pause', dialog).click();
    await page.waitForFunction(() => document.querySelector('video').paused);
    if (name === 'adapted') {
      await button('Réglages de lecture', dialog).click();
      await settings.getByLabel('Piste audio').selectOption('1');
      await page.waitForFunction(
        () =>
          window.selectedAudio === 1 &&
          document.querySelector('video').readyState >= 2
      );
      assert(await video.evaluate((el) => el.paused));
      await button('Fermer', settings).click();
      await page.setViewportSize({ width: 860, height: 540 });
      await button('Réglages de lecture', dialog).click();
      assert.ok(await button('Raccourcis clavier', settings).isVisible());
      await button('Fermer', settings).click();
      for (const control of await dialog
        .locator('footer button:visible, footer select:visible')
        .all()) {
        const box = await control.boundingBox();
        assert(
          box &&
            box.x >= 0 &&
            box.x + box.width <= 861 &&
            box.y + box.height <= 541,
          await control.getAttribute('aria-label')
        );
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      console.log(
        'OK audio track switch while paused and narrow player controls'
      );
    }
    await dialog.getByLabel('Vitesse').selectOption('1.5');
    assert.equal(await video.evaluate((el) => el.playbackRate), 1.5);
    await button('Réglages de lecture', dialog).click();
    await settings
      .getByRole('combobox', { name: 'Sous-titres' })
      .selectOption('0');
    if (name === 'adapted')
      await page.screenshot({ path: 'output/playwright/video-settings.png' });
    await button('Raccourcis clavier', settings).click();
    await shortcuts.waitFor();
    await button('Retour au lecteur', shortcuts).click();
    await shortcuts.waitFor({ state: 'hidden' });
    await page.waitForFunction(
      () =>
        document.querySelector('video').textTracks[0]?.cues?.[0]?.text ===
        'Aloha'
    );
    await button('Couper le son', dialog).click();
    await page.waitForFunction(() => document.querySelector('video').muted);
    await button('Réactiver le son', dialog).click();
    await button('Avancer de 10 s', dialog).click();
    await page.waitForFunction(() => {
      const el = document.querySelector('video');
      return (
        el.readyState >= 2 &&
        document.querySelector('[role=dialog] header') &&
        document.querySelector('[role=dialog] footer input[type=range]')
          ?.valueAsNumber >= 9
      );
    });
    if (name === 'direct') {
      await page.keyboard.press('?');
      await shortcuts.waitFor();
      await page.screenshot({ path: 'output/playwright/video-shortcuts.png' });
      await page.keyboard.press('Escape');
      await shortcuts.waitFor({ state: 'hidden' });
      await dialog.waitFor();
      await page.keyboard.press('c');
      await page.waitForFunction(
        () => document.querySelector('video').textTracks.length === 0
      );
      await page.keyboard.press('c');
      await page.waitForFunction(
        () => document.querySelector('video').textTracks[0]?.cues?.length > 0
      );
    }
    if (
      name === 'direct' &&
      (await page.evaluate(() => document.pictureInPictureEnabled))
    ) {
      await button('Image dans l’image', dialog).click();
      await page.waitForFunction(
        () =>
          document.pictureInPictureElement === document.querySelector('video'),
        null,
        { timeout: 5000 }
      );
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await page.locator('.video-floating[inert]').count());
      await page.evaluate(() => document.exitPictureInPicture());
      await dialog.waitFor();
      await page.waitForFunction(() => !document.pictureInPictureElement);
      console.log('OK real picture-in-picture entry, background and return');
    }
    await button('Plein écran', dialog).click();
    await page.waitForFunction(() => !!document.fullscreenElement);
    if (name === 'direct') {
      const cdp = await page.context().newCDPSession(page);
      const viewport = await video.boundingBox();
      const fingers = (spread) =>
        [-1, 1].map((direction, id) => ({
          id,
          x: Math.round(
            viewport.x + viewport.width * (0.5 + direction * spread)
          ),
          y: Math.round(viewport.y + viewport.height * 0.45)
        }));
      const touch = (type, touchPoints) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
      const paused = await video.evaluate((el) => el.paused);
      for (const [from, to, fit] of [
        [0.06, 0.25, 'cover'],
        [0.25, 0.06, 'contain']
      ]) {
        await touch('touchStart', fingers(from));
        await touch('touchMove', fingers(to));
        await touch('touchEnd', []);
        await page.waitForFunction(
          (expected) =>
            getComputedStyle(document.querySelector('video')).objectFit ===
            expected,
          fit
        );
        assert.equal(await video.evaluate((el) => el.paused), paused);
      }
      await cdp.detach();
      console.log('OK two-finger fill and fit without toggling playback');
    }
    await page.keyboard.press('z');
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector('video')).objectFit === 'cover'
    );
    await page.keyboard.press('z');
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector('video')).objectFit ===
        'contain'
    );
    await button('Quitter le plein écran', dialog).click();
    await page.waitForFunction(() => !document.fullscreenElement);
    await page.screenshot({
      path: 'output/playwright/video-' + name + '.png',
      animations: 'disabled'
    });
    await button('Fermer', dialog).click();
    await dialog.waitFor({ state: 'hidden' });
    if (name === 'direct') {
      await button('Lire', track).click();
      await ready();
      assert.ok(await video.evaluate((el) => el.currentTime >= 9));
      await button('Recommencer', dialog).click();
      await page.waitForFunction(
        () => document.querySelector('video').currentTime < 2
      );
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await button('Fermer', page.locator('.k-player')).click();
    }
    await page.evaluate(() => URL.revokeObjectURL(window.mediaUrl));
    console.log(
      'OK',
      name,
      width,
      height,
      'playback, pause, speed, captions, mute, seek, fullscreen, close'
    );
  }
  await page.evaluate(
    ({ audio, fallback }) => {
      window.bytes = Uint8Array.from(atob(fallback), (c) => c.charCodeAt(0));
      const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
      window.mediaUrl = URL.createObjectURL(
        new Blob([bytes], { type: 'video/mp4' })
      );
      window.rejectProbe = true;
      window.adapted = false;
      window.shape = [270, 480];
    },
    {
      audio: (await readFile(resolve(fixture, 'only-audio.mp4'))).toString(
        'base64'
      ),
      fallback: (await readFile(resolve(fixture, 'adapted.mp4'))).toString(
        'base64'
      )
    }
  );
  await button('Lire', track).click();
  await button('Réessayer', dialog).click();
  await dialog.getByText('Lecture adaptée', { exact: false }).waitFor();
  await ready();
  assert.deepEqual(
    await video.evaluate((el) => [el.videoWidth, el.videoHeight]),
    [270, 480]
  );
  await button('Fermer', dialog).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.evaluate(() => URL.revokeObjectURL(window.mediaUrl));
  console.log(
    'OK retry on metadata error and automatic recovery from audio-only decoding'
  );
  assert.deepEqual(errors, []);
} catch (err) {
  if (page) {
    await page.screenshot({ path: 'output/playwright/video-test-failure.png' });
    console.error(
      errors,
      await page
        .locator('video')
        .evaluateAll((els) =>
          els.map((el) => [
            el.error?.message,
            el.currentTime,
            el.paused,
            el.readyState
          ])
        )
    );
    console.error((await page.locator('body').innerText()).slice(-350));
  }
  throw err;
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
