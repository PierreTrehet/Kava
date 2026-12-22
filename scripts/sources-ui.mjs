// Browser integration with the exact files fetched by sources-smoke.
// Local server only. No network, user folders, system audio or desktop profile.
import { strict as assert } from 'node:assert';
import { mkdir, copyFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { build, preview } from 'vite';
import { chromium } from 'playwright';

export async function testSourcePlayback(root, media, tools) {
  const outDir = join(root, 'ui');
  const dir = resolve('output/playwright');
  await mkdir(dir, { recursive: true });
  const providers = {
    'youtube-mp3': 'YouTube',
    youtube: 'YouTube',
    x: 'X',
    instagram: 'Instagram'
  };
  const titles = {
    'youtube-mp3': 'Kīlauea · Piste audio',
    youtube: 'Fontaines du Kīlauea',
    x: 'Mauna Loa',
    instagram: 'Small Business Week'
  };
  const fixtures = media.map(
    ({ id, seconds, file, url, picture, audio }, i) => ({
      id,
      title: titles[id],
      source: id === 'x' ? 'unknown' : id.split('-')[0],
      uploader: id === 'instagram' ? 'Office of Rep. Dan Goldman' : 'USGS',
      kind: audio ? 'audio' : 'video',
      path: file,
      webpageUrl: url,
      artworkPath: picture
        ? id + '.' + (picture === 'png' ? 'png' : 'jpg')
        : undefined,
      durationSec: Math.round(seconds),
      createdAt: new Date(Date.now() - i * 1000).toISOString()
    })
  );
  const testData = {
    name: 'source-test',
    enforce: 'pre',
    transform(source, id) {
      if (!id.endsWith('/src/lib/browserMocks.ts')) return;
      return (
        source +
        '\nlibraryItems.splice(0,libraryItems.length,...' +
        JSON.stringify(fixtures) +
        '.map(e=>({...e,path:location.origin+"/"+e.path,artworkPath: e.artworkPath && location.origin+"/"+e.artworkPath})));'
      );
    }
  };
  await build({
    plugins: [testData],
    logLevel: 'error',
    build: { outDir, emptyOutDir: false }
  });
  for (const item of fixtures) {
    await copyFile(join(root, item.path), join(outDir, item.path));
    if (!item.artworkPath) continue;
    const stream = item.kind === 'video' ? '0:v:1' : '0:v:0';
    execFileSync(
      join(tools, 'ffmpeg.exe'),
      [
        '-v',
        'error',
        '-y',
        '-nostdin',
        '-i',
        item.path,
        '-map',
        stream,
        '-frames:v',
        '1',
        '-c',
        'copy',
        join(outDir, item.artworkPath)
      ],
      { cwd: root, windowsHide: true }
    );
  }
  const server = await preview({
    configFile: false,
    build: { outDir },
    preview: { host: '127.0.0.1', port: 0 }
  });
  const url = 'http://127.0.0.1:' + server.httpServer.address().port;
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      channel: process.env.KAVA_BROWSER || 'msedge',
      args: ['--mute-audio']
    });
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      locale: 'fr-FR'
    });
    page.setDefaultTimeout(8500);
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (m) => {
      if (['error', 'warning'].includes(m.type()))
        errors.push(m.text().slice(0, 200));
    });
    await page.route('**/*', (route) =>
      route
        .request()
        .url()
        .startsWith(url + '/')
        ? route.continue()
        : route.abort()
    );
    const button = (name, within = page) =>
      within.getByRole('button', { name, exact: true });
    await page.goto(url + '/#library', { waitUntil: 'networkidle' });
    await page.evaluate((entries) => {
      // Only video probing and URL translation require the Tauri bridge.
      window.__TAURI_INTERNALS__ = {
        convertFileSrc: (path) => path,
        async invoke(cmd, args) {
          if (cmd !== 'video_prepare') throw new Error('Unexpected IPC ' + cmd);
          const item = entries.find((entry) =>
            args.path.endsWith('/' + entry.file)
          );
          return {
            path: args.path,
            durationSec: item.seconds,
            streams: [
              {
                kind: 'video',
                index: 0,
                codec: item.video[0],
                width: item.video[1],
                height: item.video[2]
              },
              { kind: 'audio', index: 1, codec: item.sound }
            ]
          };
        }
      };
    }, media);
    for (const item of fixtures) {
      const row = page.getByRole('group', { name: item.title, exact: true });
      const cover = row.locator('img[alt]').filter({ visible: true }).last();
      await cover.waitFor();
      assert.ok(
        await cover.evaluate(async (el) => {
          await el.decode();
          return (
            el.naturalHeight > 16 &&
            getComputedStyle(el).objectFit === 'contain'
          );
        })
      );
    }
    await page.screenshot({ path: join(dir, 'sources-library.png') });
    await button('Vue liste').click();
    for (const [index, item] of fixtures.entries()) {
      const row = page.getByRole('group', { name: item.title, exact: true });
      assert.equal(
        await row.locator('.media-source').innerText(),
        providers[item.id]
      );
      const recording = media[index];
      const video = item.kind === 'video';
      await button('Lire', row).click();
      await page.waitForFunction(
        ({ kind, seconds }) => {
          const el = document.querySelector(kind);
          return (
            el &&
            !el.paused &&
            el.readyState >= 2 &&
            el.currentTime > 0.2 &&
            Math.abs(el.duration - seconds) < 0.6
          );
        },
        { kind: item.kind, seconds: recording.seconds }
      );
      const player = page.locator(item.kind);
      const dialog = page.getByRole('dialog');
      if (video) {
        assert.deepEqual(
          await player.evaluate((el) => [
            el.videoWidth,
            el.videoHeight,
            getComputedStyle(el).objectFit
          ]),
          [...recording.video.slice(1), 'contain']
        );
      }
      if (video) {
        assert.ok(
          (await dialog.locator('header p').innerText())
            .split(' · ')
            .includes(providers[item.id])
        );
        await page.waitForFunction(
          (at) => document.querySelector('video').currentTime > at,
          item.id === 'youtube' ? 8 : 1
        );
      }
      await button('Mettre en pause', video ? dialog : row).click();
      await page.waitForFunction(
        (kind) => document.querySelector(kind).paused,
        item.kind
      );
      if (video) {
        await page.screenshot({
          path: join(dir, 'source-' + item.id + '.png')
        });
        await button('Fermer', dialog).click();
        await dialog.waitFor({ state: 'hidden' });
      }
      console.log(
        'OK Kava provider, thumbnail, actual playback and pause',
        item.id
      );
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise((ok) => server.httpServer.close(ok));
  }
}
