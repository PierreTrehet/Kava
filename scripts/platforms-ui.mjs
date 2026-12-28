// Exercise the production UI with an isolated Tauri bridge. No real profiles,
// secrets, cookies, local files, network probes or desktop installers are used.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { exerciseExpertDownloads } from './expert-formats.mjs';
import catalogue from '../src/data/platforms.json' with { type: 'json' };

const artifacts = 'output/playwright';
await mkdir(artifacts, { recursive: true });
const server = await preview({
  configFile: false,
  preview: { host: '127.0.0.1', port: 0, strictPort: false }
});
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;
let page;
const errors = [];
const open = () => button('Plateformes compatibles').click();
const btn = (name, root) => root.getByRole('button', { name, exact: true });
const button = (name) => btn(name, page);
const runCount = (cmd) =>
  page.evaluate(
    (cmd) => window.calls.filter((call) => call.cmd === cmd).length,
    cmd
  );
const snap = async (key) =>
  page.screenshot({
    path: artifacts + '/status-' + key + '.png',
    animations: 'disabled'
  });
try {
  browser = await chromium.launch({
    headless: true,
    channel:
      process.env.KAVA_BROWSER ||
      (process.platform === 'win32' ? 'msedge' : undefined),
    args: ['--mute-audio']
  });
  page = await browser.newPage({
    locale: 'fr-FR',
    viewport: { width: 1060, height: 782 }
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type()))
      errors.push(m.text().slice(0, 235));
  });
  await page.route('**/*', (r) => {
    if (new URL(r.request().url()).origin === origin) return r.continue();
    errors.push('A probe unexpectedly contacted a remote URL via the renderer');
    return r.abort();
  });
  await page.addInitScript((entries) => {
    if (!location.href.startsWith('http:')) return;
    window.isTauri = true;
    window.calls = [];
    const callbacks = new Map();
    let next = 0;
    if (!sessionStorage.firstRun) {
      localStorage.setItem(
        'kava.services.v1',
        JSON.stringify({
          observed: {
            youtube: { download: Date.now() - 5 * 86400000 },
            'not-a-site': { analysis: Date.now() - 60000 },
            'instagram:user': { failure: Date.now() + 50000 }
          }
        })
      );
      sessionStorage.firstRun = 'true';
    }
    const previous = [
      {
        id: 'old',
        url: 'https://www.youtube.com/watch?v=old',
        created_at: new Date(Date.now() - 5 * 86400000).toISOString(),
        updated_at: new Date().toISOString(),
        state: 'done',
        title: 'Old file',
        kind: 'audio',
        source: 'youtube',
        progress: 100
      },
      {
        id: 'recent',
        url: 'https://vimeo.com/123456?private=excluded',
        created_at: new Date(Date.now() - 60000).toISOString(),
        state: 'done',
        title: 'Recent file',
        kind: 'video',
        source: 'vimeo',
        progress: 100
      }
    ];
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: 'main' },
        currentWebview: { windowLabel: 'main', label: 'main' }
      },
      convertFileSrc: () => '',
      transformCallback(fn) {
        callbacks.set(++next, fn);
        return next;
      },
      unregisterCallback(id) {
        callbacks.delete(id);
      },
      async invoke(cmd, args = {}) {
        window.calls.push({
          cmd,
          ...(cmd === 'system_check_platforms' ? { remote: args.remote } : {})
        });
        switch (cmd) {
          case 'plugin:event|listen':
            if (args.event === 'queue://job')
              window.queueEvent = (job) =>
                callbacks.get(args.handler)({
                  payload: { removed: false, job }
                });
            return ++next;
          case 'plugin:event|unlisten':
          case 'window_set_transitions_disabled':
          case 'window_set_mini_player_chrome':
            return;
          case 'prefs_get':
            return {
              language: 'fr',
              languageAuto: false,
              downloadQuality: 'high',
              audioDefault: 'mp3',
              audioDir: 'D:/Audio',
              videoDir: 'D:/Video',
              parallelDownloads: 2,
              updatesAuto: sessionStorage.updates !== 'off'
            };
          case 'system_maintenance':
            return {
              packages: {},
              updated: [],
              checked: [],
              appUpdate: { status: 'up_to_date' }
            };
          case 'library_get_favorites':
          case 'library_get_folders':
          case 'library_get_playlists':
          case 'convert_list':
            return [];
          case 'library_sync':
            return { revision: 'fake', items: [] };
          case 'get_queue_snapshot':
            return { jobs: previous };
          case 'player_state':
            return {
              engine: 'none',
              volume: 0.8,
              state: 'idle',
              positionMs: 0,
              durationMs: 0
            };
          case 'media_thumbnail':
            return null;
          case 'system_check_platforms':
            return window.offline
              ? { installed: null, incidents: null }
              : {
                  installed: entries,
                  recognition: { matched: 1732, embedded: 8, unmatched: [] },
                  incidents: args.remote ? ['twitch:vod'] : null
                };
          case 'system_probe_platforms':
            return window.probeResult ?? ['youtube', 'twitter'];
          case 'intake_space':
            return {
              available: window.freeSpace ?? 80 * 1024 ** 3,
              required: Math.ceil(args.bytes * (args.merging ? 2.1 : 1.05)) + 8 * 1024 ** 2
            };
          case 'enqueue_download':
            window.sent.push(args.payload);
            return {
              id: 'mock-' + window.sent.length,
              ids: ['mock-' + window.sent.length]
            };
          case 'instagram_connected':
            return !!window.instagramSession;
          case 'instagram_login':
            window.instagramSession = true;
            return true;
          case 'analyze_url':
            if (
              args.payload.url.startsWith('https://www.instagram.com/stories/')
            ) {
              if (!window.instagramSession || window.instagramUnavailable)
                return { ok: false, reason: 'INSTAGRAM_UNAVAILABLE' };
              if (args.payload.url.endsWith('/122/'))
                return { ok: false, reason: 'AUDIO_UNAVAILABLE' };
              if (args.payload.url.endsWith('/121/'))
                return { ok: false, reason: 'INSTAGRAM_MUSIC' };
              const meta = {
                id: 'test',
                source: 'instagram',
                uploader: 'Kava',
                title: 'Stories Kava',
                webpageUrl: args.payload.url,
                formats: [
                  {
                    formatId: 'dash-picture',
                    kind: 'video',
                    displayExt: 'mp4',
                    videoCodec: 'avc1',
                    height: 720
                  },
                  {
                    formatId: 'dash-sound',
                    kind: 'audio',
                    displayExt: 'm4a',
                    audioCodec: 'mp4a',
                    abr: 128
                  }
                ]
              };
              if (args.payload.url.endsWith('/123/')) return { ok: true, meta };
              if (args.payload.url.endsWith('/124/'))
                return {
                  ok: true,
                  meta: {
                    ...meta,
                    formats: [
                      {
                        formatId: 'direct-mov',
                        kind: 'progressive',
                        displayExt: 'mov',
                        videoCodec: 'avc1',
                        audioCodec: 'mp4a',
                        height: 720
                      }
                    ]
                  }
                };
              return {
                ok: true,
                meta: { ...meta, formats: [] },
                playlist: {
                  id: 'stories',
                  title: meta.title,
                  source: 'instagram',
                  count: 3,
                  entries: ['B-a', 'B_b', 'Bcc'].map((id, i) => ({
                    id,
                    audioIssue:
                      i === 0 && !args.payload.url.includes('/highlights/')
                        ? 'missing'
                        : undefined,
                    title: 'Story ' + (i + 1),
                    url: args.payload.url,
                    index: i + 1,
                    durationSec: 10
                  }))
                }
              };
            }
            if (window.formatCase)
              return {
                ok: true,
                meta: {
                  id: 'test',
                  title: 'Kava · Vidéo verticale',
                  uploader: 'Kava',
                  source: 'twitter',
                  durationSec: 36,
                  webpageUrl: args.payload.url,
                  formats: window.formatCase
                }
              };
            return {
              ok: false,
              reason:
                window.analysisFailure ||
                'Private content: HTTP Error 403: Forbidden'
            };
          default:
            throw new Error('Unhandled desktop command ' + cmd);
        }
      }
    };
  }, catalogue.entries);
  await page.clock.install();
  await page.goto(origin, { waitUntil: 'networkidle' });
  await button('Plateformes compatibles').waitFor();
  const jump = async (ms) => {
    await page.clock.fastForward(ms);
  };
  const call = 'system_check_platforms',
    sample = 'system_probe_platforms';
  await jump(2500);
  await page.waitForFunction(
    (cmd) => window.calls.some((c) => c.cmd === cmd),
    call
  );
  assert.equal(await runCount(call), 1);
  assert.equal(
    await page.evaluate(
      () => window.calls.find((c) => c.cmd === 'system_check_platforms').remote
    ),
    true
  );
  await jump(16000);
  assert.equal(await runCount(sample), 0);
  await open();
  const dialog = page.getByRole('dialog');
  const search = dialog.getByRole('searchbox');
  await search.waitFor();
  const tab = (s) => dialog.locator('button[data-status=' + s + ']');
  assert.equal(await tab('tested').locator('strong').innerText(), '1');
  const use = async (url, status) => {
    await search.fill(url);
    await dialog
      .locator('.platform-action .platform-signal[data-status=' + status + ']')
      .waitFor();
  };
  await use('https://youtu.be/old', 'supported');
  await use('https://vimeo.com/123456', 'tested');
  await use('https://twitch.tv/videos/12345', 'down');
  await snap('incident');
  await button('Effacer la recherche').click();
  await button('Essais vidéo').click();
  await button('Tester les 3 vidéos').click();
  await dialog.getByText(/Résultat non concluant/).waitFor();
  assert.equal(await runCount(sample), 1);
  assert.equal(await tab('tested').locator('strong').innerText(), '3');
  await dialog.getByRole('checkbox').check();
  await snap('probe');
  await use('https://youtu.be/test', 'tested');
  await use('https://instagram.com/profile/', 'down');
  await use('https://instagram.com/p/test/', 'supported');
  await button('Effacer la recherche').click();
  // The directory uses a deferred query. Wait for the full catalog before
  // comparing its counters with those after the probe.
  await dialog.locator('.platform-picks').waitFor();
  const counts = () =>
    dialog.locator('.platform-metrics strong').allInnerTexts();
  const beforeProbes = await counts();
  await page.evaluate(
    () => (window.probeResult = ['youtube', 'twitter', 'instagram'])
  );
  await button('Tester les 3 vidéos').click();
  await dialog.getByText('3 sur 3 réussis').waitFor();
  assert.deepEqual(await counts(), beforeProbes);
  assert.equal(await tab('tested').locator('strong').innerText(), '4');
  await tab('tested').click();
  const instagram = dialog
    .locator('.service-row')
    .filter({ hasText: 'Instagram' });
  await instagram.locator('.platform-badge[data-status=tested]').waitFor();
  await instagram.locator('.platform-badge[data-status=watch]').waitFor();
  await use('https://instagram.com/p/test/', 'tested');
  await use('https://instagram.com/example/', 'down');
  console.log(
    'OK three public examples confirmed, partial Instagram shown alongside the post success'
  );
  await page.evaluate(() => (window.offline = true));
  await dialog.locator('.platform-run').click();
  await dialog.getByText(/Vérification incomplète/).waitFor();
  await use('https://www.twitch.tv/videos/123', 'down');
  await button('Analyser ce lien').click();
  await dialog.waitFor({ state: 'hidden' });
  const banner = page.locator('.platform-signal');
  await banner.locator('[data-status=down]').waitFor();
  await jump(500);
  await page.getByText(/ne.*pas disponible publiquement/).waitFor();
  await snap('paste');
  let stored = await page.evaluate(() =>
    localStorage.getItem('kava.services.v1')
  );
  for (const token of [
    'https',
    'watch?',
    'private=',
    'Recent file',
    'not-a-site',
    'profile/',
    '123456'
  ])
    assert.ok(!stored.includes(token), token);
  assert.equal(JSON.parse(stored).observed['twitch:vod'], undefined);
  assert.equal(await runCount(call), 2);
  console.log(
    'OK startup, recent files, stale media ignored, link types, offline cache, private post, no secret in status storage'
  );
  await page.evaluate(() => (sessionStorage.updates = 'off'));
  await page.reload({ waitUntil: 'networkidle' });
  await jump(17500);
  assert.equal(await runCount(call), 1);
  assert.equal(
    await page.evaluate(
      () => window.calls.find((c) => c.cmd === 'system_check_platforms').remote
    ),
    false
  );
  assert.equal(await runCount(sample), 0);
  await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('kava.services.v1'));
    saved.lastProbe = Date.now() - 25 * 3600000;
    localStorage.setItem('kava.services.v1', JSON.stringify(saved));
  });
  await page.reload({ waitUntil: 'networkidle' });
  await jump(17500);
  await page.waitForFunction(
    (cmd) => window.calls.some((c) => c.cmd === cmd),
    sample
  );
  assert.equal(await runCount(sample), 1);
  console.log(
    'OK local check when offline preference, optional probe once within 24 hours, no automatic repeat'
  );
  const evidence = () =>
    page.evaluate(
      () => JSON.parse(localStorage.getItem('kava.services.v1')).observed
    );
  const before = await evidence();
  const emit = (state, error, changes) =>
    page.evaluate(
      ({ state, error, changes }) => {
        const now = new Date().toISOString();
        window.queueEvent({
          id: 'playlist-example',
          url: 'https://www.youtube.com/playlist?list=test-secret',
          source: 'youtube',
          kind: 'video',
          title: 'Test playlist',
          created_at: now,
          updated_at: now,
          state,
          progress: state === 'done' ? 100 : 0,
          error,
          ...changes
        });
      },
      { state, error, changes }
    );
  await emit('done', undefined, {
    id: 'recent',
    source: 'vimeo',
    url: 'https://vimeo.com/123456',
    title: 'Title change'
  });
  await emit('queued');
  await emit('error', 'AUTH_REQUIRED');
  await jump(1500);
  assert.deepEqual(await evidence(), before);
  await emit('downloading');
  await emit('error', 'SERVICE_UNAVAILABLE');
  await open();
  const playlist = 'https://www.youtube.com/playlist?list=test-secret';
  await use(playlist, 'watch');
  await use('https://youtu.be/video-only', 'tested');
  assert.ok((await evidence())['youtube:playlist'].transferFailure);
  await emit('queued');
  await emit('done');
  await use(playlist, 'tested');
  const recovered = (await evidence())['youtube:playlist'];
  assert.ok(recovered.download);
  assert.equal(recovered.transferFailure, undefined);
  assert.equal(JSON.stringify(await evidence()).includes('test-secret'), false);
  console.log(
    'OK queue updates, metadata changes and access errors ignored, independent playlist alert, successful retry'
  );
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await exerciseExpertDownloads({ page, dialog, jump, button, snap });
  const collection = 'https://www.instagram.com/stories/kava_mock/';
  await page.locator('#media-link').fill(collection + '123?utm_source=test');
  await jump(550);
  await button('Se connecter à Instagram').click();
  await jump(600);
  const all = 'Toutes les stories vidéo disponibles';
  await dialog.getByText(/Vidéo avec son/).waitFor();
  assert.match(
    await dialog.locator('button[aria-pressed="true"]').innerText(),
    /MP4/
  );
  await btn(all, dialog).click();
  await jump(600);
  await dialog.locator('.remote-track').first().waitFor();
  assert.equal(await dialog.locator('input:checked').count(), 2);
  const format = dialog.locator('.remote-options select').first();
  assert.equal(await format.inputValue(), 'video');
  assert(await dialog.getByRole('checkbox').first().isDisabled());
  assert(
    await dialog
      .locator('.remote-track')
      .first()
      .getByText(/Piste audio indisponible/)
      .isVisible()
  );
  assert(await dialog.getByText(/Stories exclues/).isVisible());
  await btn('Tout désélectionner', dialog).click();
  await btn('Tout sélectionner', dialog).click();
  assert.equal(await dialog.locator('input:checked').count(), 2);
  assert(await format.locator('[value="audio"]').isEnabled());
  await btn('Revenir à la story partagée', dialog).click();
  await jump(600);
  await btn(all, dialog).click();
  await jump(600);
  await dialog.getByRole('checkbox').nth(1).uncheck();
  await snap('instagram-collection');
  await btn('Télécharger la sélection', dialog).click();
  await dialog.waitFor({ state: 'hidden' });
  const sent = await page.evaluate(() => window.sent.at(-1));
  assert.equal(sent.url, collection);
  assert.equal(sent.target, 'video');
  assert.equal(sent.videoFmt, 'mp4');
  assert.deepEqual(
    sent.playlist.entries.map((item) => item.videoId),
    ['Bcc']
  );
  const highlight = 'https://www.instagram.com/stories/highlights/456/';
  await page.locator('#media-link').fill(highlight + '?igsh=tracking');
  await jump(600);
  await dialog.locator('.remote-track').first().waitFor();
  assert.equal(await dialog.locator('input:checked').count(), 3);
  assert.equal(await dialog.getByText(all).count(), 0);
  await btn('Télécharger la sélection', dialog).click();
  await dialog.waitFor({ state: 'hidden' });
  const full = await page.evaluate(() => window.sent.at(-1));
  assert.equal(full.url, highlight);
  assert.equal(full.target, 'video');
  assert.equal(full.playlist.entries.length, 3);
  await page.evaluate(() => (window.instagramUnavailable = true));
  await page.locator('#media-link').fill(collection + '123/');
  await jump(600);
  const retry = button('Réessayer avec ma session Instagram');
  await retry.waitFor();
  await page.evaluate(() => (window.instagramUnavailable = false));
  await retry.click();
  await jump(600);
  await dialog.waitFor();
  assert.equal(await runCount('instagram_login'), 1);
  assert.equal(await runCount('instagram_disconnect'), 0);
  await btn('Télécharger en MP4', dialog).click();
  await dialog.waitFor({ state: 'hidden' });
  const story = await page.evaluate(() => window.sent.at(-1));
  assert.equal(story.formatId, 'dash-picture+dash-sound');
  assert.equal(story.target, 'video');
  assert.equal(story.videoFmt, 'mp4');
  await page.locator('#media-link').fill(collection + '124/');
  await jump(550);
  await dialog.getByText(/Vidéo avec son/).waitFor();
  assert.match(
    await dialog.locator('button[aria-pressed="true"]').innerText(),
    /MP4/
  );
  await btn('Télécharger en MP4', dialog).click();
  await dialog.waitFor({ state: 'hidden' });
  const direct = await page.evaluate(() => window.sent.at(-1));
  assert.equal(direct.target, 'video');
  assert.equal(direct.formatId, 'direct-mov');
  assert.equal(direct.videoFmt, 'mp4');
  await page.locator('#media-link').fill(collection + '122/');
  await jump(550);
  await page.getByText(/Kava n’enregistre pas de story sans son/).waitFor();
  assert.equal(await retry.count(), 0);
  assert.equal(await btn(all, page).count(), 1);
  await page.locator('#media-link').fill(collection + '121/');
  await jump(550);
  await page.getByText(/Cette story contient une musique ajoutée/).waitFor();
  assert.equal(await retry.count(), 0);
  assert.equal(await dialog.count(), 0);
  console.log(
    'OK video default, silent story selection and reuse of Instagram session'
  );
  console.log(
    'OK simulated Instagram login, story, full collection, selected IDs and highlight'
  );
  assert.deepEqual(errors, []);
} catch (error) {
  if (page) {
    console.error(errors);
    console.error(
      await page.evaluate(() => [...new Set(window.calls?.map((c) => c.cmd))])
    );
    await snap('failure').catch(() => {});
  }
  throw error;
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
