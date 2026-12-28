// node scripts/library-benchmark.mjs [reference commit]
// Example: node scripts/library-benchmark.mjs 6e346c6a21c7186d731884c67a833145143760d0
// Build both production frontends with the same local, synthetic IPC fixture.
// Native folder measurements use scripts/library-index-benchmark.ps1.
// No checkout, existing profile, remote media or test code in a release build.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { build, preview } from 'vite';

const repo = resolve(import.meta.dirname, '..');
const git = (...args) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const ref = process.argv[2] ?? 'HEAD';
assert.match(ref, /^(HEAD|[\da-f]{7,40})$/);
const commit = git('rev-parse', '--verify', ref + '^{commit}');
const repeats = Number(process.env.KAVA_BENCH_REPEATS ?? 3);
assert(Number.isInteger(repeats) && repeats > 0 && repeats <= 10);
git('check-ignore', 'target/library-benchmark');
const root = join(repo, 'target', 'library-benchmark');
await mkdir(root, { recursive: true });
const work = await mkdtemp(join(root, 'run-'));
const original = join(work, 'reference');
await mkdir(original);
const archive = join(work, 'reference.tar');
git(
  'archive',
  '--format=tar',
  '--output',
  archive,
  commit,
  '--',
  'src',
  'index.html',
  'package.json',
  'vite.config.ts',
  'tailwind.config.ts',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.node.json'
);
execFileSync('tar', ['-xf', archive, '-C', original], { cwd: repo });

function seed(count) {
  const at = Date.UTC(2026, 0, 15, 14);
  return Array.from({ length: count }, (_, i) => {
    const suffix = String(i + 1).padStart(5, '0');
    const list = i % 3 === 0;
    return {
      id: 'bench-' + suffix,
      title: 'Été à Hawaï ' + suffix,
      uploader: 'ABCDÉFGHIJKLMNOPQRSTUVWXYZ'[i % 26] + ' Studio ' + suffix,
      playlistId: list ? 'playlist-tropics' : 'playlist-focus',
      playlistName: list ? 'Tropical Escape' : 'Studio Focus',
      source: 'unknown',
      sourceLabel: 'Local',
      kind: 'audio',
      path: 'C:/Kava-Test/' + suffix + '.wav',
      durationSec: 60,
      sizeBytes: 480044,
      createdAt: new Date(at - i * 1000).toISOString()
    };
  });
}
async function compile(label, root) {
  const outDir = join(work, label + '-dist');
  const fixture = {
    name: 'isolated-catalog',
    enforce: 'pre',
    transform(code, id) {
      if (id.endsWith('/src/lib/browserMocks.ts')) {
        return (
          code +
          '\nlibraryItems.splice(0,libraryItems.length,...(' +
          seed.toString() +
          ')(window.benchCount));' +
          'for(const p of playlistState)p.itemIds=libraryItems.filter(t=>t.playlistId===p.id).map(t=>t.id);'
        );
      }
      if (id.endsWith('/src/store/libraryStore.ts'))
        return code + '\nwindow.benchStore=useLibraryStore;';
    }
  };
  await build({
    root,
    mode: 'production',
    logLevel: 'error',
    envFile: false,
    plugins: [fixture],
    cacheDir: join(work, label + '-cache'),
    build: { outDir, emptyOutDir: false, copyPublicDir: false }
  });
  return preview({
    configFile: false,
    root,
    build: { outDir },
    preview: { host: '127.0.0.1', port: 0 }
  });
}
function silentAudio() {
  const bytes = 60 * 8000;
  const wav = Buffer.alloc(44 + bytes, 128);
  wav.write('RIFF');
  wav.writeUInt32LE(bytes + 36, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  return wav;
}
const wav = silentAudio();
const viewport = { width: 1440, height: 900 };
const channel =
  process.env.KAVA_BROWSER ||
  (process.platform === 'win32' ? 'msedge' : undefined);
async function exercise(browser, server, count, label) {
  const base = 'http://127.0.0.1:' + server.httpServer.address().port;
  const context = await browser.newContext({
    locale: 'fr-FR',
    viewport,
    serviceWorkers: 'block'
  });
  const page = await context.newPage();
  const errors = [];
  page.setDefaultTimeout(9000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (route) => {
    const req = route.request();
    if (req.url() === base + '/sample-tone.wav') {
      const start = Number(
        req.headers().range?.match(/^bytes=(\d+)-/)?.[1] ?? 0
      );
      return route.fulfill({
        status: 206,
        contentType: 'audio/wav',
        body: wav.subarray(start),
        headers: {
          'accept-ranges': 'bytes',
          'content-range':
            'bytes ' + start + '-' + (wav.length - 1) + '/' + wav.length
        }
      });
    }
    return req.url().startsWith(base + '/') ? route.continue() : route.abort();
  });
  await page.addInitScript((count) => {
    window.benchCount = count;
    const observer = new MutationObserver(() => {
      if (!document.querySelector('main [data-media-id="bench-00001"]')) return;
      window.firstResult = performance.now();
      observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true });
    document.addEventListener(
      'playing',
      (e) => {
        if (e.target.tagName === 'AUDIO')
          window.audioPlaying = performance.now();
      },
      true
    );
  }, count);
  const btn = (name, node = page) =>
    node.getByRole('button', { name, exact: true }).first();
  const first = page.locator('main [data-media-id="bench-00001"]');
  const rows = page.locator('main [data-media-id]');
  const timings = {};
  // Start at the actual DOM event, not at the automation request. Stop on
  // the first animation frame displaying the requested state.
  const measure = async (name, event, action, ready) => {
    await page.evaluate((event) => {
      window.started = null;
      document.addEventListener(
        event,
        () => {
          window.started = performance.now();
        },
        { capture: true, once: true }
      );
    }, event);
    await action();
    const end = await page.waitForFunction(ready);
    const elapsed = await end.evaluate((t) =>
      window.started === null ? NaN : t - window.started
    );
    assert(Number.isFinite(elapsed) && elapsed >= 0, name);
    timings[name] = Math.round(elapsed);
  };
  try {
    await page.goto(base + '/#library');
    await first.waitFor();
    timings.firstResult = Math.round(
      await page.evaluate(() => window.firstResult)
    );
    const mounted = await rows.count();
    assert(mounted > 0 && mounted < 100);
    await page.waitForFunction(
      () =>
        window.benchStore.getState().lastRescannedAt != null &&
        !window.benchStore.getState().backgroundRefreshing
    );
    assert.equal(
      await page.evaluate(() => window.benchStore.getState().items.length),
      count
    );
    assert(timings.firstResult > 0);
    await btn('Vue liste').click();
    const query = page.getByRole('searchbox').first();
    await measure(
      'search',
      'input',
      () => query.fill('ete hawai ' + String(count).padStart(5, '0')),
      () => {
        const entries = document.querySelectorAll('main [data-media-id]');
        return (
          entries.length === 1 &&
          entries[0].dataset.mediaId ===
            'bench-' + String(window.benchCount).padStart(5, '0') &&
          performance.now()
        );
      }
    );
    await query.fill('');
    await first.waitFor();
    await first.getByRole('checkbox').click();
    const selection = page.locator('.media-selection');
    await measure(
      'selectAll',
      'click',
      () => btn('Tout sélectionner', selection).click(),
      () => {
        const message = document.querySelector(
          '.media-selection [role=status]'
        )?.innerText;
        return (
          message?.replace(/\D/g, '') === String(window.benchCount) &&
          performance.now()
        );
      }
    );
    await btn('Fermer', selection).click();
    await page.locator('.sort-button select').selectOption('artist');
    const rail = page.locator('.artist-letters');
    await rail.locator('[data-letter="E"]').click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll('main .media-by')].some((el) =>
        el.innerText.trim().startsWith('É')
      )
    );
    await measure(
      'indexZ',
      'pointerdown',
      () => rail.locator('[data-letter="Z"]').click(),
      () =>
        [...document.querySelectorAll('main .media-by')].some((el) => {
          if (!el.innerText.trim().startsWith('Z')) return false;
          const rect = el.getBoundingClientRect();
          const viewport = el
            .closest('[data-virtuoso-scroller]')
            .getBoundingClientRect();
          return rect.top >= viewport.top && rect.bottom <= viewport.bottom;
        }) && performance.now()
    );
    assert((await rows.count()) < 100);
    await page.locator('.sort-button select').selectOption('recent');
    await first.waitFor();
    await measure(
      'play',
      'click',
      () => btn('Lire', first).click(),
      () => window.audioPlaying
    );
    await page.waitForFunction(() => {
      const el = document.querySelector('audio');
      return el && !el.paused && el.currentTime > 0.1;
    });
    await btn('Mettre en pause', first).click();
    await page.waitForFunction(() => document.querySelector('audio').paused);
    await btn('Filtres et gestion').click();
    await btn('Gérer les playlists', page.getByRole('dialog')).click();
    const list = page.locator('.collection-row[aria-label="Tropical Escape"]');
    const find = page.getByRole('searchbox', {
      name: 'Rechercher une playlist'
    });
    await find.fill('tropi');
    await page
      .locator('.collection-row[aria-label="Studio Focus"]')
      .waitFor({ state: 'detached' });
    await list.locator('.collection-title').click();
    await first.waitFor();
    await measure(
      'playlistBack',
      'click',
      () =>
        btn('Toutes les playlists', page.locator('.collection-header')).click(),
      () =>
        document.querySelector(
          '.collection-row[aria-label="Tropical Escape"]'
        ) && performance.now()
    );
    assert.equal(await find.inputValue(), 'tropi');
    assert.deepEqual(errors, []);
    return { label, count, mounted, ms: timings };
  } catch (error) {
    console.error({ label, count, timings, errors });
    await page.screenshot({ path: join(work, 'failure.png') });
    throw error;
  } finally {
    await context.close();
  }
}
const servers = {};
let browser;
const samples = [];
console.log({ work, commit, channel, repeats });
try {
  servers.reference = await compile('reference', original);
  servers.current = await compile('current', repo);
  browser = await chromium.launch({ headless: true, channel });
  const version = browser.version();
  for (const count of [5000, 25000]) {
    for (let pass = 0; pass < repeats; pass++) {
      const labels =
        pass % 2 === 0 ? Object.keys(servers) : Object.keys(servers).reverse();
      for (const label of labels) {
        const result = await exercise(browser, servers[label], count, label);
        samples.push(result);
        console.log(result);
      }
    }
  }
  const median = (values) => {
    const sorted = values.sort((a, b) => a - b),
      mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  const medians = [];
  for (const count of [5000, 25000])
    for (const label of Object.keys(servers)) {
      const group = samples.filter(
        (s) => s.count === count && s.label === label
      );
      medians.push({
        count,
        label,
        ...Object.fromEntries(
          Object.keys(group[0].ms).map((metric) => [
            metric,
            median(group.map((s) => s.ms[metric]))
          ])
        )
      });
    }
  console.table(medians);
  await writeFile(
    join(work, 'measurements.json'),
    JSON.stringify(
      { commit, channel, version, viewport, repeats, medians, samples },
      null,
      2
    ) + '\n'
  );
} finally {
  await browser?.close();
  for (const server of Object.values(servers)) await server.close();
}
