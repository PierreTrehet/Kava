// Exercise the production UI with an isolated Tauri bridge. No real profiles,
// secrets, cookies, local files, network probes or desktop installers are used.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';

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
const btn = (name, root) => root.getByRole('button', { name, exact: true });
const button = (name) => btn(name, page);
const snap = async (key) =>
  page.screenshot({
    path: artifacts + '/conversion-bridge-' + key + '.png',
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
  await page.addInitScript(() => {
    window.isTauri = true;
    const callbacks = new Map();
    const listens = new Map();
    let counter = 1;
    const now = new Date().toISOString();
    const library = Array.from({ length: 5000 }, (_, index) => ({
      id: 'sample-' + index,
      kind: index % 2 ? 'video' : 'audio',
      createdAt: now,
      title: index === 4999 ? 'Éruption de la montagne' : 'Titre ' + index,
      uploader: 'Artiste ' + index,
      folderId: 'd' + (index % 7),
      folderName: 'Dossier ' + (index % 7),
      playlistId: 'p' + (index % 13),
      playlistName:
        index % 13 === 4999 % 13
          ? 'Les plus belles images du monde et de la Polynésie française'
          : 'Playlist ' + (index % 13),
      source: ['youtube', 'instagram', 'twitter'][index % 3],
      path: 'D:/Kava/' + index + (index % 2 ? '.mp4' : '.m4a'),
      durationSec: 25
    }));
    const item = library.at(-1);
    const music = {
      id: 'audio_mp3',
      kind: 'audio',
      label: 'MP3',
      container: 'mp3',
      audio_codec: 'libmp3lame',
      video_codec: null,
      mode: 'encode'
    };
    const video = {
      id: 'video_mp4_h264',
      kind: 'video',
      label: 'MP4 (H.264 + AAC)',
      container: 'mp4',
      mode: 'encode',
      video_codec: 'libx264',
      audio_codec: 'aac'
    };
    const copy = {
      id: 'copy_mkv',
      kind: 'video',
      label: 'MKV',
      container: 'mkv',
      mode: 'remux',
      video_codec: null,
      audio_codec: null
    };
    const metadata = {
      kind: 'video',
      title: item.title,
      artist: 'Auteur',
      container: 'mp4',
      duration_sec: 25,
      chapter_count: 0,
      streams: [
        { index: 0, kind: 'video', width: 540, height: 960, fps: 24 },
        {
          index: 1,
          kind: 'audio',
          codec: 'aac',
          label: 'Français',
          is_default: false
        },
        {
          index: 3,
          kind: 'audio',
          codec: 'aac',
          label: 'English',
          is_default: true
        }
      ]
    };
    const outPath = 'D:\\Audio\\La montagne (1).mp3';
    let job;
    const player = {
      engine: 'mpv',
      volume: 0.8,
      state: 'idle',
      positionMs: 0,
      durationMs: 25000
    };
    window.playback = player;
    window.finish = () => {
      library.push({
        ...item,
        kind: 'audio',
        id: 'new-file',
        path: outPath.replaceAll('\\', '/'),
        title: 'La montagne (1)'
      });
      Object.assign(job, {
        status: 'done',
        output_path: outPath,
        progress: 100
      });
      listens.get('conversion://job')({
        payload: { job: { ...job }, removed: false }
      });
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: 'main' },
        currentWebview: { windowLabel: 'main', label: 'main' }
      },
      convertFileSrc: () => '',
      transformCallback(fn) {
        callbacks.set(++counter, fn);
        return counter;
      },
      unregisterCallback(id) {
        callbacks.delete(id);
      },
      async invoke(cmd, args = {}) {
        switch (cmd) {
          case 'plugin:event|listen':
            listens.set(args.event, callbacks.get(args.handler));
            return ++counter;
          case 'plugin:event|unlisten':
          case 'window_set_transitions_disabled':
          case 'window_set_mini_player_chrome':
            return;
          case 'system_check_platforms':
            return { installed: null, incidents: null };
          case 'prefs_get':
            return {
              language: 'fr',
              languageAuto: false,
              downloadQuality: 'high',
              audioDefault: 'mp3',
              audioDir: 'D:/Audio',
              videoDir: 'D:/Video',
              parallelDownloads: 2,
              updatesAuto: false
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
            return [];
          case 'get_queue_snapshot':
            return { jobs: [] };
          case 'library_sync':
            return {
              revision: String(library.length),
              items:
                args.knownRevision === String(library.length)
                  ? undefined
                  : library
            };
          case 'media_thumbnail':
            return null;
          case 'player_load':
            Object.assign(player, args.payload, { state: 'paused' });
            return { ...player };
          case 'player_play':
            player.state = 'playing';
            return { ...player };
          case 'player_state':
          case 'player_set_volume':
            return { ...player };
          case 'convert_list':
            return job ? [{ ...job }] : [];
          case 'convert_prepare':
            window.prepared = args.payload.path;
            if (window.muteSource) {
              return {
                meta: { ...metadata, streams: metadata.streams.slice(0, 1) },
                suggestions: [video, copy]
              };
            }
            return { meta: metadata, suggestions: [video, copy, music] };
          case 'convert_enqueue':
            if (!window.retried) {
              window.retried = true;
              throw new Error('CONVERSION_CHANGED');
            }
            window.plan = structuredClone(args.plan);
            job = {
              id: 'test',
              source_path: args.plan.sourcePath,
              status: 'running',
              source_kind: 'video',
              target_container: 'mp3',
              desired_path: 'D:\\Audio\\La montagne.mp3',
              params_json: JSON.stringify(args.plan),
              progress: 15,
              updated_at: now,
              created_at: now
            };
            return { jobId: job.id };
          case 'shell_open_path':
            window.folder = args.path;
            return { ok: true };
          default:
            throw new Error('Unhandled desktop command ' + cmd);
        }
      }
    };
  });

  await page.goto(origin + '/#library', { waitUntil: 'networkidle' });
  await btn('Conversions', page.locator('aside.kava-rail')).click();
  await button('Nouvelle conversion').click();
  const pick = page.getByRole('dialog');
  const field = (name, root = pick) =>
    root.getByRole('combobox', { name, exact: true });
  const choose = (name, value) => field(name).selectOption(value);
  const rows = pick.locator('.k-pick-file');
  await rows.first().waitFor();
  const mounted = await rows.count();
  assert(mounted < 50, 'a large library must not mount every file');
  const searchBox = pick.getByRole('searchbox');
  await searchBox.press('ArrowDown');
  const focused = pick.locator('.k-pick-file:focus');
  const focusAt = (name) => focused.getByText(name, { exact: true }).waitFor();
  await focusAt('Titre 0');
  await page.keyboard.press('End');
  await focusAt('Éruption de la montagne');
  await page.keyboard.press('ArrowUp');
  await focusAt('Titre 4998');
  await page.keyboard.press('Home');
  await focusAt('Titre 0');
  for (let i = 1; i <= 12; i++) {
    await page.keyboard.press('ArrowDown');
    await focusAt('Titre ' + i);
  }
  await page.keyboard.press('Home');
  await focusAt('Titre 0');
  await page.keyboard.press('ArrowUp');
  assert(await searchBox.evaluate((el) => el === document.activeElement));
  await pick.locator('.pick-results').evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await pick.getByText('Éruption de la montagne').waitFor();
  await btn('Vidéo', pick).click();
  await choose('Playlist', 'p' + (4999 % 13));
  await choose('Dossier', 'd' + (4999 % 7));
  await choose('Source', 'instagram');
  const box = searchBox;
  const start = Date.now();
  await box.fill('eruption 4999');
  await pick.getByText('Éruption de la montagne').waitFor();
  await page.waitForFunction(
    () => document.querySelectorAll('.k-pick-file').length === 1
  );
  const elapsed = Date.now() - start;
  assert.equal(
    await field('Source')
      .locator('option[value=instagram]')
      .getAttribute('data-count'),
    '1'
  );
  assert.equal(
    await field('Source').locator('option[value=youtube]').isDisabled(),
    true
  );
  assert.equal(
    await pick.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    true
  );
  assert.equal(
    await field('Playlist').evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1
    ),
    true
  );
  await snap('one-hit');
  await box.press('Enter');
  const editor = page.locator('.conversion-editor');
  await btn('MP4', editor).waitFor();
  assert.equal(await page.evaluate(() => window.prepared), 'D:/Kava/4999.mp4');
  await btn('Changer de média', editor).click();
  assert.equal(await field('Playlist').inputValue(), 'p' + (4999 % 13));
  assert.equal(await field('Dossier').inputValue(), 'd' + (4999 % 7));
  assert.equal(await field('Source').inputValue(), 'instagram');
  assert.equal(await btn('Vidéo', pick).getAttribute('aria-pressed'), 'true');
  assert.equal(await box.inputValue(), '');
  await page.keyboard.press('Escape');
  await pick.waitFor({ state: 'hidden' });
  await field('Qualité vidéo', editor).selectOption('custom');
  const crf = editor.getByRole('spinbutton');
  await crf.fill('53');
  assert(await btn('Convertir', editor).isDisabled());
  await crf.fill('19');
  await field('Définition max.', editor).selectOption('540');
  await btn('Extraire l’audio', editor).click();
  assert.equal(await field('Piste audio', editor).inputValue(), '3');
  await btn('Convertir', editor).click();
  await editor.getByText(/fichier ou ses pistes ont changé/).waitFor();
  await btn('Réessayer', editor).click();
  await btn('Extraire l’audio', editor).click();
  await field('Piste audio', editor).selectOption('1');
  await field('Débit audio', editor).selectOption('192');
  await editor.getByRole('checkbox', { name: 'Normalisation audio' }).check();
  await editor.locator('summary').filter({ hasText: 'Nom du fichier' }).click();
  await editor.locator('#convert-template').fill('La montagne');
  const dir = editor.locator('#convert-directory');
  assert.equal(await dir.inputValue(), 'D:/Audio');
  await dir.fill('..\\invalide');
  assert(await btn('Convertir', editor).isDisabled());
  await btn('Rétablir le chemin par défaut', editor).click();
  await btn('Convertir', editor).click();
  await page.getByText('En cours 15 %').waitFor();
  const plan = await page.evaluate(() => window.plan);
  assert.deepEqual(plan.target, {
    container: 'mp3',
    acodec: 'libmp3lame',
    params: { audioBitrate: 192 }
  });
  assert.deepEqual(plan.out, {
    dir: 'D:/Audio',
    template: 'La montagne',
    overwrite: false
  });
  assert.deepEqual(plan.options, {
    remux: false,
    loudnorm: true,
    audioStream: 1,
    copySubs: false,
    copyChapters: false
  });
  await page.evaluate(() => window.finish());
  await page
    .locator('.k-job')
    .getByText('La montagne (1).mp3', { exact: true })
    .waitFor();
  await button('Lire le résultat').waitFor();
  await snap('history');
  await button('Lire le résultat').click();
  await page.waitForFunction(() => window.playback?.state === 'playing');
  assert.equal(
    await page.evaluate(() => window.playback.path),
    'D:/Audio/La montagne (1).mp3'
  );
  await button('Ouvrir le dossier').click();
  assert.equal(await page.evaluate(() => window.folder), 'D:\\Audio\\');
  await button('Extraire l’audio').click();
  await pick.getByText('2500', { exact: true }).waitFor();
  assert.equal(await field('Source').inputValue(), '');
  await choose('Source', 'instagram');
  await btn('Réinitialiser', pick).click();
  assert.equal(await field('Source').inputValue(), '');
  await pick.getByText('2500', { exact: true }).waitFor();
  await box.fill('eruption 4999');
  await pick.getByText('Éruption de la montagne').waitFor();
  await box.press('Enter');
  await btn('MP3', editor).waitFor();
  assert.equal(await btn('MP3', editor).getAttribute('aria-pressed'), 'true');
  assert.equal(await field('Piste audio', editor).inputValue(), '3');
  assert.equal(await dir.inputValue(), 'D:/Audio');
  await btn('Changer de média', editor).click();
  await page.evaluate(() => {
    window.muteSource = true;
  });
  await rows.first().click();
  await editor.getByText(/ne contient aucune piste audio/).waitFor();
  assert(await btn('Convertir', editor).isDisabled());
  await btn('Annuler', editor).click();
  await button('Nouvelle conversion').click();
  await btn('Tout', pick).waitFor();
  assert.equal(await field('Source').inputValue(), '');
  // A loaded player may minimize automatically on resize, except while
  // choosing a file or editing a conversion. A real window command here
  // would hide the form. The bridge deliberately rejects such commands.
  await page.setViewportSize({ width: 360, height: 620 });
  const compact = field('Playlist');
  assert.equal(
    await compact.evaluate((el) => getComputedStyle(el, '::before').content),
    '"Playlist"'
  );
  await compact.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  assert(await compact.inputValue());
  assert.equal(
    await compact.evaluate((el) => getComputedStyle(el, '::before').content),
    'none'
  );
  await btn('Réinitialiser', pick).click();
  assert.equal(await compact.inputValue(), '');
  assert.equal(await page.locator('body.kava-mini-player').count(), 0);
  await page.setViewportSize({ width: 1080, height: 720 });
  await page.evaluate(() => {
    window.muteSource = false;
  });
  await btn('Vidéo', pick).click();
  await rows.first().click();
  await btn('MP4', editor).waitFor();
  await page.setViewportSize({ width: 490, height: 620 });
  await btn('Extraire l’audio', editor).click();
  await btn('MP3', editor).waitFor();
  assert.equal(await page.locator('body.kava-mini-player').count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    'OK 5000 simulated files, ' +
      mounted +
      ' mounted, search narrowed to one in ' +
      elapsed +
      ' ms, validated IPC, retry and play the actual numbered output'
  );
} catch (e) {
  console.error(
    errors.slice(0, 4),
    await page
      ?.locator('body')
      .innerText()
      .then((t) => t.slice(-680))
  );
  await snap('failure').catch(() => {});
  throw e;
} finally {
  await browser?.close();
  await server.close();
}
