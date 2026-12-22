// Build the production UI with a test-only fixture. No test API ships in dist.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { build, preview } from 'vite';

const dir = resolve('output/playwright');
const outDir = resolve('target/library-smoke');
await mkdir(dir, { recursive: true });
const fixture = () => {
  // Fixed-size media, without starting a GPU canvas encoder on the first
  // render. That one-off cost is unrelated to library lookup or decoding.
  const rect = (width, height, first, second) => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' +
      width +
      '" height="' +
      height +
      '"><rect width="100%" height="100%" fill="' +
      first +
      '"/><rect x="2" y="2" width="' +
      Math.max(1, width - 4) +
      '" height="' +
      Math.max(1, height - 4) +
      '" fill="' +
      second +
      '"/></svg>';
    return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg);
  };
  const samples = [
    ['YouTube', 'youtube', 'mp4', rect(160, 90, '#fc0', '#29464a')],
    ['Instagram', 'instagram', 'mkv', rect(90, 160, '#eefded', '#8c3421')],
    ['X', 'twitter', 'webm', rect(100, 100, '#cd5', '#215179')],
    ['SoundCloud', 'soundcloud', 'flac', rect(1, 1, '#eee', '#ddd')],
    ['YouTube', 'youtube', 'mp3', null]
  ];
  const now = Date.now();
  return Array.from({ length: 5000 }, (_, i) => {
    const [sourceLabel, source, format, artworkPath] =
      samples[i % samples.length];
    const n = String(i + 1).padStart(4, '0');
    return {
      id: 'test-' + n,
      playlistId: i === 1 ? 'playlist-focus' : undefined,
      playlistName: i === 1 ? 'Studio Focus' : undefined,
      source,
      sourceLabel,
      kind: i % samples.length < 3 ? 'video' : 'audio',
      title: 'Été à Hawaï ' + n,
      uploader: 'Kava ' + sourceLabel,
      path: 'C:/Test/' + n + '.' + format,
      artworkPath,
      durationSec: 121 + i,
      sizeBytes: 1234567 + i,
      createdAt: new Date(now - i * 1000).toISOString()
    };
  });
};
const hooks = {
  name: 'kava-library-test',
  enforce: 'pre',
  transform(source, id) {
    if (id.endsWith('/src/lib/browserMocks.ts')) {
      const save = /const\s+prior\s*=\s*edit\.action\b/;
      const assign = /const\s+match\s*=\s*playlistState\.find\b/;
      assert.match(source, save, 'missing simulated write failure hook');
      assert.match(source, assign, 'missing batch counter hook');
      return (
        source
          .replace(assign, 'window.playlistUpdates.push(ids.length); $&')
          .replace(
            save,
            "if (window.failEdit) throw new Error('No space'); $&"
          ) +
        '\nlibraryItems.splice(0,libraryItems.length,...(' +
        fixture.toString() +
        ')());for(const p of playlistState) p.itemIds=libraryItems.filter(t=>t.playlistId===p.id).map(t=>t.id);'
      );
    }
    if (id.endsWith('/src/store/libraryStore.ts'))
      return source + '\nwindow.libraryStore = useLibraryStore;';
    if (id.endsWith('/src/pages/Library/ipc.ts'))
      return source.replace(
        'return invokeCommand<LibrarySnapshot>',
        'if (scan) await window.recordScan?.(); return invokeCommand<LibrarySnapshot>'
      );
  }
};
await build({
  logLevel: 'error',
  plugins: [hooks],
  build: { outDir, emptyOutDir: false }
});
const server = await preview({
  configFile: false,
  build: { outDir },
  preview: { host: '127.0.0.1', port: 0 }
});
const url = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser, page;
const errors = [];
try {
  browser = await chromium.launch({
    headless: true,
    channel:
      process.env.KAVA_BROWSER ||
      (process.platform === 'win32' ? 'msedge' : undefined)
  });
  page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    locale: 'fr-FR'
  });
  page.setDefaultTimeout(6500);
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error('Page failure', e.stack?.slice(0, 650));
  });
  page.on('console', (e) => {
    if (['warning', 'error'].includes(e.type()))
      errors.push(e.text().slice(0, 200));
  });
  await page.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(url + '/')
      ? route.continue()
      : route.abort()
  );
  const rows = page.locator('main [role=group][tabindex]');
  const row = (n) =>
    page.getByRole('group', { name: 'Été à Hawaï ' + n, exact: true });
  const click = (name) =>
    page.getByRole('button', { name, exact: true }).first().click();
  // The browser preview uses one local WAV for every audio entry. Give it a
  // silent ten-minute fixture so the HTML player can actually seek to 2:03.
  const length = 624 * 8000;
  const wav = Buffer.alloc(44 + length, 128);
  wav.write('RIFF');
  wav.writeUInt32LE(length + 36, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(length, 40);
  await page.route('**/sample-tone.wav', (route) => {
    const start = Number(
      route
        .request()
        .headers()
        .range?.match(/^bytes=(\d+)-/)?.[1] ?? 0
    );
    return route.fulfill({
      status: 206,
      body: wav.subarray(start),
      contentType: 'audio/wav',
      headers: {
        'accept-ranges': 'bytes',
        'content-range':
          'bytes ' + start + '-' + (wav.length - 1) + '/' + wav.length
      }
    });
  });
  await page.addInitScript(() => {
    // Time DOM insertion directly. Locator polling can add hundreds of ms.
    const firstRow = new MutationObserver(() => {
      if (!document.querySelector('main [data-media-id="test-0001"]')) return;
      window.firstRowAt = performance.now();
      firstRow.disconnect();
    });
    firstRow.observe(document, { subtree: true, childList: true });
    window.scanCount = 0;
    window.playlistUpdates = [];
    window.recordScan = () => {
      window.scanCount++;
    };
    localStorage.setItem(
      'kava.media.positions.v1',
      JSON.stringify([{ id: 'test-0504', duration: 624, position: 123 }])
    );
  });
  await page.goto(url + '/#library');
  await row('0001').waitFor();
  const start = Math.round(await page.evaluate(() => window.firstRowAt));
  assert(start > 0);
  await page.waitForFunction(
    () =>
      window.scanCount > 0 &&
      !window.libraryStore.getState().backgroundRefreshing
  );
  assert.equal(
    await page.evaluate(() => window.libraryStore.getState().items.length),
    5000
  );
  const rendered = await rows.count();
  assert(rendered < 55);
  const checkCovers = async () => {
    for (const [i, shape] of [
      'wide',
      'portrait',
      'square',
      'fallback',
      'fallback'
    ].entries()) {
      const cell = row('000' + (i + 1));
      await cell.locator('[data-artwork="' + shape + '"]').waitFor();
      if (i < 3)
        assert.equal(
          await cell
            .locator('img:not([aria-hidden])')
            .evaluate((el) => getComputedStyle(el).objectFit),
          'contain'
        );
    }
  };
  await checkCovers();
  for (const [n, shape, ratio] of [
    ['0001', 'wide', 16 / 9],
    ['0002', 'portrait', 9 / 16],
    ['0003', 'square', 1]
  ]) {
    const image = row(n).locator(
      '[data-artwork="' + shape + '"] img:not([aria-hidden])'
    );
    await image.waitFor();
    const { width, height } = await image.evaluate((el) => ({
      width: el.naturalWidth,
      height: el.naturalHeight
    }));
    assert(Math.abs(width / height - ratio) < 0.02, shape);
  }
  await row('0003').getByRole('checkbox').click();
  await click('Tout sélectionner');
  const associate = page
    .getByRole('button', { name: 'Associer à une playlist', exact: true })
    .first();
  await associate.click();
  const modal = page.getByRole('dialog');
  const confirm = modal.getByRole('button', { name: 'Confirmer' });
  assert(await confirm.isDisabled());
  await modal.getByRole('button', { name: 'Aucune playlist' }).click();
  assert(await confirm.isEnabled());
  await modal.getByRole('button', { name: /Tropical Escape/ }).click();
  await click('Confirmer');
  await modal.waitFor({ state: 'hidden' });
  await page.waitForFunction(() =>
    window.libraryStore
      .getState()
      .items.every((item) => item.playlistId === 'playlist-tropics')
  );
  assert.deepEqual(await page.evaluate(() => window.playlistUpdates), [5000]);
  console.log('OK 5000 selected items assigned to one playlist in one request');

  await page
    .locator('main')
    .getByRole('button', { name: 'Fermer', exact: true })
    .click();
  await click('Vue mosaïque');
  await checkCovers();
  assert((await rows.count()) < 80);
  await page.screenshot({
    path: resolve(dir, 'library-aspects.png'),
    animations: 'disabled'
  });
  const scroller = page.locator('main [data-virtuoso-scroller]').first();
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: width === 1024 ? 660 : 900 });
    await checkCovers();
    await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await row('5000').waitFor({ state: 'attached' });
    assert((await rows.count()) < 80);
    assert(
      await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
    );
    await scroller.evaluate((el) => (el.scrollTop = 0));
    await row('0001').waitFor();
  }
  console.log('OK grid resizing, horizontal bounds and access to item 5000');
  await click('Vue liste');
  await row('0001').waitFor();
  await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await row('5000').waitFor({ state: 'attached' });
  await row('4999').getByRole('checkbox').click();
  for (const mode of ['Vue compacte', 'Vue mosaïque', 'Vue liste']) {
    await click(mode);
    await row('4999').waitFor();
    const el = row('4999');
    assert.equal(await el.getAttribute('aria-current'), 'true');
    await page.waitForFunction(() => {
      const selected = document.querySelector(
        'main [data-media-id][aria-current=true]'
      );
      const list = selected?.closest('[data-virtuoso-scroller]');
      if (!list) return false;
      const rect = selected.getBoundingClientRect();
      const view = list.getBoundingClientRect();
      return rect.top < view.bottom && rect.bottom > view.top;
    });
  }
  console.log('OK item 4999 still in view when changing layouts');
  const previous = await scroller.evaluate((el) => el.scrollTop);
  assert(previous > 100000);
  await click('Réglages');
  await click('Bibliothèque');
  await row('5000').waitFor({ state: 'attached' });
  assert(
    Math.abs(previous - (await scroller.evaluate((el) => el.scrollTop))) < 220
  );
  await page.keyboard.press('Control+f');
  const before = await page.evaluate(() => performance.now());
  await page.getByRole('searchbox').fill('ete hawai 2582 instagram');
  await row('2582').waitFor();
  const latency = Math.round(
    (await page.evaluate(() => performance.now())) - before
  );
  assert.equal(await rows.count(), 1);
  console.log(
    'OK 5000 entries, first row ' +
      start +
      ' ms, ' +
      rendered +
      ' mounted, full text search ' +
      latency +
      ' ms, scroll retained'
  );
  const count = await page.evaluate(async () => {
    const rescan = window.libraryStore.getState().rescanInBackground;
    const before = window.scanCount;
    let drain;
    window.recordScan = () => {
      window.scanCount++;
      if (window.scanCount === before + 1)
        return new Promise((ok) => {
          drain = ok;
        });
    };
    const initial = rescan({ force: true });
    await Promise.resolve();
    const pending = Array.from({ length: 5 }, () => rescan({ force: true }));
    drain();
    await Promise.all([initial, ...pending]);
    return window.scanCount - before;
  });
  assert.equal(count, 2);
  await page.getByRole('searchbox').fill('');

  await click('Filtres et gestion');
  await modal.getByRole('button', { name: 'Reprendre la lecture' }).click();
  await modal.getByRole('button', { name: /^Appliquer/ }).click();
  await row('0504').getByRole('button', { name: 'Lire', exact: true }).click();
  await page.waitForFunction(
    () => {
      const el = document.querySelector('audio');
      return el && !el.paused && el.currentTime >= 123;
    },
    null,
    { timeout: 4000 }
  );
  assert(await page.locator('audio').evaluate((el) => el.currentTime < 128));
  await row('0504')
    .getByRole('button', { name: 'Mettre en pause', exact: true })
    .click();
  console.log('OK long audio restarts at 2:03 from the saved bookmark');

  await click('Réinitialiser');

  await row('0001').getByRole('checkbox').click();
  await click('Filtres et gestion');
  await modal.getByRole('button', { name: 'Gérer les playlists' }).click();
  await page
    .locator('main')
    .getByRole('button', { name: 'Créer une playlist' })
    .click();
  const create = modal.getByRole('textbox', { name: 'Nom de la playlist' });
  await create.fill('Été au crépuscule');
  assert(await modal.getByRole('checkbox').isChecked());
  await page.evaluate(() => (window.failEdit = true));

  await modal.getByRole('button', { name: 'Créer une playlist' }).click();
  await modal.getByRole('alert').waitFor();
  assert.equal(await create.inputValue(), 'Été au crépuscule');

  const list = (name) =>
    page.locator('main').getByRole('group', { name, exact: true });
  assert.equal(await list('Été au crépuscule').count(), 0);
  assert.equal(
    await page.evaluate(
      () => window.libraryStore.getState().items[0].playlistName
    ),
    'Tropical Escape'
  );
  await page.evaluate(() => (window.failEdit = false));
  await create.press('Enter');
  const first = list('Été au crépuscule');
  await first.waitFor();

  const findList = page.getByRole('searchbox', {
    name: 'Rechercher une playlist'
  });
  await findList.fill('ete');
  await first.waitFor();
  assert.equal(await list('Tropical Escape').count(), 0);
  await findList.fill('');
  await first.getByRole('button', { name: 'Renommer' }).click();
  const rename = modal.getByRole('textbox');
  await rename.fill('Soirée');
  await rename.press('Enter');
  const renamed = list('Soirée');
  await renamed.waitFor();
  assert((await list('Tropical Escape').textContent()).includes('4999'));
  await page.screenshot({
    path: resolve(dir, 'playlist-manager.png'),
    animations: 'disabled'
  });
  await renamed.getByRole('button', { name: /Soirée/ }).click();
  await modal.waitFor({ state: 'hidden' });
  await row('0001').waitFor();
  assert((await row('0001').textContent()).includes('Soirée'));
  assert.equal(await rows.count(), 1);
  await click('Gérer les playlists');

  await renamed.getByRole('button', { name: 'Supprimer' }).click();
  await modal.getByRole('button', { name: 'Annuler' }).click();
  assert(await renamed.getByRole('button', { name: 'Renommer' }).isVisible());
  await renamed.getByRole('button', { name: 'Supprimer' }).click();
  await modal.getByText(/Les fichiers resteront/).waitFor();
  await modal.getByRole('button', { name: 'Supprimer' }).click();
  await renamed.waitFor({ state: 'detached' });
  await click('Bibliothèque');
  await row('0002').waitFor();
  assert.equal(
    await page.evaluate(() => window.libraryStore.getState().items.length),
    5000
  );
  assert(!(await row('0001').textContent()).includes('Soirée'));
  console.log(
    'OK failed edit, retry, rename, filter by playlist, cancel, delete and 5000 files retained'
  );
  assert.deepEqual(errors, []);
  console.log(
    'OK five refreshes coalesced, 16:9 / 9:16 / square / missing artwork in list and grid'
  );
} catch (e) {
  if (page) {
    await page
      .screenshot({ path: resolve(dir, 'library-stress-error.png') })
      .catch(() => undefined);
    console.log(
      (await page.locator('body').innerText()).slice(0, 240),
      errors.slice(0, 3)
    );
  }
  throw e;
} finally {
  await browser?.close();
  await new Promise((done) => server.httpServer.close(done));
}
