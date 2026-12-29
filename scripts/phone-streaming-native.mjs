// Isolated WebView2 + Android test device. No user profile, LAN scan or TV.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { generate, startLab, until } from './windows-lab.mjs';

const serial = process.env.ANDROID_SERIAL;
// Opt in to the existing MDN demo from StreamingDeviceTest for real playback.
const https = process.argv.includes('--https');
const publicVideo = https
  ? 'https://developer.mozilla.org/shared-assets/videos/flower.mp4'
  : 'https://media.example.org/clip';
const name = 'KavaNearbyQA52';
const adb = resolve(process.env.ANDROID_HOME, 'platform-tools', 'adb.exe');
const apk = resolve(
  process.env.KAVA_PHONE_APK_DIR || 'android/app/build/outputs/apk'
);
const app = 'com.kava.mobile.debug';
const test = app + '.test';
assert.match(serial ?? '', /^emulator-[0-9]{4,5}$/);
function invoke(args, input, encoding = 'utf8') {
  const out = execFileSync(adb, ['-s', serial, ...args], {
    windowsHide: true,
    encoding,
    input,
    maxBuffer: 12 * 1024 * 1024,
    timeout: 60000,
    stdio: ['pipe', 'pipe', 'pipe']
  });
  return encoding === 'utf8' ? out.trim() : out;
}
const shell = (...args) => invoke(['shell', ...args]);
const debug = (...args) => shell('run-as', app, ...args);
function checkEmulator() {
  assert.equal(invoke(['emu', 'avd', 'name']).split(/[\r\n]/)[0], name);
  assert.equal(shell('getprop', 'ro.kernel.qemu'), '1');
  assert.match(shell('getprop', 'ro.hardware'), /^(ranchu|goldfish)$/);
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function provide(file, input) {
  checkEmulator();
  // API 29's adbd can close before dd flushes its last partial block.
  // Put the partial block beyond the fixture, trim and verify the exact digest.
  const legacy = Number(shell('getprop', 'ro.build.version.sdk')) <= 29;
  invoke(
    ['exec-in', 'run-as', app, 'dd', 'of=files/' + file, 'bs=8192'],
    legacy ? Buffer.concat([input, Buffer.alloc(65536)]) : input
  );
  if (legacy) {
    await until(
      () => Number(debug('stat', '-c', '%s', 'files/' + file)) >= input.length,
      'Incomplete input ' + file,
      5000
    );
    debug('truncate', '-s', String(input.length), 'files/' + file);
  }
  const expected = digest(input);
  await until(
    () => debug('sha256sum', 'files/' + file).split(' ')[0] === expected,
    'Truncated fixture ' + file,
    5000
  );
}
function install() {
  checkEmulator();
  const packages = shell('pm', 'list', 'packages', app).split(/\s+/);
  if (packages.includes('package:' + app)) {
    assert.ok(
      process.argv.includes('--reset-lab'),
      'New profile or --reset-lab required'
    );
    debug('/system/bin/sh', '-c', "'test -f files/.kava-nearby-synthetic'");
  } else {
    assert.ok(!packages.includes('package:' + test));
  }
  for (const path of [
    'debug/app-debug.apk',
    'androidTest/debug/app-debug-androidTest.apk'
  ]) {
    assert.match(invoke(['install', '-t', '-r', join(apk, path)]), /Success/);
  }
  if (packages.includes('package:' + app)) {
    checkEmulator();
    debug('/system/bin/sh', '-c', "'test -f files/.kava-nearby-synthetic'");
    assert.equal(shell('pm', 'clear', app), 'Success');
  }
  debug('mkdir', '-p', 'files');
  debug('touch', 'files/.kava-nearby-synthetic');
}

checkEmulator();
process.env.KAVA_NEARBY_EMULATOR = '1';
process.env.KAVA_KEEP_LAB = '0';
const lab = await startLab();
const reports = resolve('target/windows-tests');
assert.equal(await realpath(reports), reports);
const output = await mkdtemp(join(reports, 'streaming-'));
console.log('Evidence', output);
let page,
  child,
  result,
  phoneLog = '',
  stage = 'Appareils isolés';
const stageName = (label) => {
  stage = label;
  console.log(label);
};
const screenshot = (label) =>
  page.screenshot({
    path: join(output, label + '.png'),
    animations: 'disabled'
  });
const call = (command, args = {}) =>
  page.evaluate(
    ([command, args]) => window.__TAURI_INTERNALS__.invoke(command, args),
    [command, args]
  );
const status = () => call('nearby_status', { network: true });
const button = (name, root = page) =>
  root.getByRole('button', { name, exact: true });
const captures = [];
async function phase(expected) {
  await until(
    () => {
      if (
        child.exitCode !== null ||
        /FAILURES!!!|INSTRUMENTATION_FAILED/.test(phoneLog)
      )
        return true;
      return debug('cat', 'files/phone-phase') === expected;
    },
    'Android ' + expected,
    85000
  );
  assert.equal(debug('cat', 'files/phone-phase'), expected);
  console.log('Android', expected);
  captures.push(expected);
}

// An interrupted binary ADB stream also takes the instrumentation session
// down on some emulators. Collect and verify screenshots after it finishes.
async function collectScreenshot(label) {
  const file = 'files/nearby-phone-' + label + '.png';
  const image = await until(
    () => {
      const expected = debug('sha256sum', file).split(' ')[0];
      // adb shell on Windows can expand LF bytes, even with a disabled TTY.
      const data = Buffer.from(debug('base64', file), 'base64');
      return (
        data.length > 1024 &&
        data.subarray(-8, -4).toString() === 'IEND' &&
        digest(data) === expected &&
        data
      );
    },
    'Incomplete capture ' + label,
    12000
  );
  await writeFile(join(output, 'android-' + label + '.png'), image);
}
async function playing(tag, seconds) {
  await page.waitForFunction(
    ([tag, seconds]) => {
      const el = document.querySelector(tag);
      return (
        el &&
        el.readyState >= 2 &&
        !el.seeking &&
        !el.paused &&
        el.currentTime > seconds &&
        (tag === 'audio' || el.videoWidth > 0)
      );
    },
    [tag, seconds],
    { timeout: 25000 }
  );
}
async function seek(tag, seconds) {
  await page
    .locator(tag)
    .first()
    .evaluate((el, t) => {
      el.currentTime = t;
    }, seconds);
  await playing(tag, seconds + 0.25);
}

try {
  install();
  stageName('Médias synthétiques du téléphone et du PC');
  generate(lab.dir, [
    '-f',
    'lavfi',
    '-i',
    'anullsrc=sample_rate=44100:channel_layout=stereo:d=45',
    // The only cover is the one Android displays from its local cache.
    '-vn',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '256k',
    'phone-lab.mp3'
  ]);
  generate(lab.dir, [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=24:duration=45',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=sample_rate=44100:channel_layout=stereo:d=45',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-threads',
    '2',
    '-g',
    '24',
    '-crf',
    '17',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    'phone-lab.mp4'
  ]);
  for (const file of ['phone-lab.mp3', 'phone-lab.mp4']) {
    const data = await readFile(join(lab.dir, file));
    assert.ok(data.length > 1024 * 1024);
    await provide(file, data);
  }
  generate(lab.dir, [
    '-f',
    'lavfi',
    '-i',
    'anullsrc=sample_rate=44100:channel_layout=mono:d=8',
    '-c:a',
    'pcm_s16le',
    join('audio', 'Sur Windows.wav')
  ]);
  page = await lab.start();
  // Keep global headset/Windows media commands out of this unattended,
  // muted WebView. Local controls and HTML media events are left untouched.
  await page.evaluate(() => {
    const session = navigator.mediaSession;
    if (!session) return;
    const register = session.setActionHandler.bind(session);
    session.setActionHandler = (action, handler) =>
      register(
        action,
        handler && (action === 'pause' || action === 'play')
          ? () => {}
          : handler
      );
  });
  await call('library_rescan_items');
  await until(
    async () => (await call('library_get_items')).length === 1,
    'Local audio missing'
  );
  const first = await status();
  assert.ok(!first.live && !first.peers.length);
  assert.equal(first.interfaces.length, 1);
  assert.equal(first.interfaces[0].address, '127.0.0.1');
  const panel = page.locator('.nearby-panel').first();
  const aside = page.locator('aside nav').first();
  await aside.getByLabel('Réglages', { exact: true }).click();
  await button('Mes appareils', page.locator('main')).click();
  assert.equal(
    await panel.locator('.nearby-address select').inputValue(),
    '127.0.0.1'
  );
  await button('Activer et afficher le QR', panel).click();
  await panel.locator('.nearby-qr').waitFor();
  const { live } = await status();
  assert.ok(live.endpoint.startsWith('10.0.2.2:'));
  await provide(
    'nearby-lab.json',
    Buffer.from(JSON.stringify({ ...live.invitation, endpoint: live.endpoint }))
  );
  stageName('Association locale et sélection sur les deux appareils');
  child = spawn(
    adb,
    [
      '-s',
      serial,
      'shell',
      '-n',
      '-T',
      'am',
      'instrument',
      '-w',
      '-r',
      '-e',
      'kavaNearbyLab',
      name,
      '-e',
      'kavaNearbyInterface',
      'yes',
      '-e',
      'kavaArtworkCache',
      'yes',
      '-e',
      'kavaHttps',
      https ? 'yes' : 'no',
      '-e',
      'kavaWebStreaming',
      'yes',
      '-e',
      'phoneWaitSeconds',
      '300',
      '-e',
      'class',
      'com.kava.mobile.NearbyPhoneInteropTest',
      test + '/androidx.test.runner.AndroidJUnitRunner'
    ],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  result = new Promise((ok, fail) => {
    child.once('error', fail);
    child.once('close', (code, signal) => {
      console.log(
        'End of Android instrumentation',
        code,
        signal,
        phoneLog.length
      );
      ok(code);
    });
  });
  for (const output of [child.stdout, child.stderr])
    output.on('data', (s) => {
      phoneLog += s.toString();
    });
  await until(
    async () =>
      child.exitCode !== null ||
      (await status()).live?.invitation?.pending?.name === name,
    'No request from test emulator',
    30000
  );
  assert.equal(child.exitCode, null);
  assert.equal((await status()).live.invitation.pending.name, name);
  await button('Même code, autoriser', panel).click();
  const peer = await until(
    async () => (await status()).peers.find((p) => p.name === name),
    'Missing paired phone'
  );
  await button('Streaming', panel.locator('.nearby-nav')).click();
  const all = button('Toute la bibliothèque', panel);
  await all.waitFor();
  assert.equal(await all.getAttribute('aria-pressed'), 'true');
  await button('Ma sélection', panel).click();
  await panel.locator('.nearby-row[title="Sur Windows"] input').check();
  await button('Autoriser le streaming', panel).click();
  await button('Mettre à jour le streaming', panel).waitFor();
  const selected = (await status()).peers.find((p) => p.id === peer.id);
  assert.equal(selected.streaming.ids.length, 1);
  assert.equal(selected.selection.ids.length, 0);
  await screenshot('windows-streaming');
  await button('Arrêter le streaming', panel).click();
  await button('Autoriser le streaming', panel).waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await aside.getByLabel('Bibliothèque', { exact: true }).click();
  stageName('Filtre et miniatures de deux titres Android sans téléchargement');
  await phase('ready');
  const locations = page.locator('.library-locations');
  const cards = page.locator('[data-phone-stream]');
  const audio = cards.filter({ hasText: 'Android audio' });
  const video = cards.filter({ hasText: 'Android vidéo' });
  await audio.waitFor({ timeout: 15000 });
  await video.waitFor();
  assert.equal(await cards.count(), 2);
  await button('Sur ce PC', locations).click();
  await page
    .locator('[data-media-id]')
    .filter({ hasText: 'Sur Windows' })
    .waitFor();
  assert.equal(await cards.count(), 0);
  await button('Téléphone uniquement', locations).click();
  await until(async () => (await cards.count()) === 2, 'No remote files');
  assert.equal(await page.locator('[data-media-id]').count(), 2);
  const photos = await until(
    async () => {
      const results = await cards
        .locator('img[src*="phone-art-"]')
        .evaluateAll((images) =>
          images
            .filter((el) => el.complete && el.naturalWidth > 3)
            .map((el) => [el.naturalWidth, el.naturalHeight])
        );
      return (
        results.some(([w, h]) => w === h) &&
        results.some(([w, h]) => w > h) &&
        results
      );
    },
    'No decoded cover and frame',
    30000
  );
  assert.ok(photos.every(([w, h]) => w <= 512 && h <= 512));
  assert.ok(photos.some(([w, h]) => w === 320 && h === 320));
  console.log('JPG', photos);
  assert.equal(
    await page.locator('audio[src*="phone-"],video[src*="phone-"]').count(),
    0
  );
  await screenshot('windows-library');
  stageName('Lecture du MP3 et du MP4, déplacement et lecteur réduit');
  await button('Lire', audio).click();
  await playing('audio', 0.4);
  await seek('audio', 32);
  await until(
    async () =>
      page
        .locator('.k-player img[src*="phone-art-"]')
        .evaluateAll((imgs) =>
          imgs.some((el) => el.complete && el.naturalWidth > 3)
        ),
    'Mini-player cover'
  );
  await screenshot('windows-audio');
  await video.locator('.media-more').click();
  const menus = page.getByRole('menuitem');
  assert.equal(await menus.count(), 3);
  await menus.last().click();
  await button('Suivant', page.locator('.k-player')).click();
  await playing('video', 0.5);
  await seek('video', 37);
  await page.locator('.video-header button').first().click();
  await playing('video', 38);
  await screenshot('windows-video');
  await button('Précédent', page.locator('.k-player')).click();
  await playing('audio', 0.4);
  await seek('audio', 1);
  const original = await audio.getAttribute('data-media-id');
  const oldSource = await page
    .locator('audio')
    .first()
    .evaluate((el) => el.currentSrc);
  stageName('Retrait de la vidéo sans interrompre le titre conservé');
  debug('touch', 'files/phone-remove');
  await phase('removed');
  await video.waitFor({ state: 'hidden', timeout: 15000 });
  assert.equal(await cards.count(), 1);
  assert.equal(await audio.getAttribute('data-media-id'), original);
  assert.equal(
    await page
      .locator('audio')
      .first()
      .evaluate((el, url) => el.currentSrc === url, oldSource),
    true
  );
  await playing('audio', 2);
  await seek('audio', 35);
  stageName('Arrêt depuis le téléphone, révocation et contrôle des données');
  debug('touch', 'files/phone-stop');
  await phase('stopped');
  await cards.first().waitFor({ state: 'hidden', timeout: 15000 });
  await until(
    async () =>
      page.evaluate(
        () =>
          ![...document.querySelectorAll('audio,video')].some(
            (el) => !el.paused && el.currentSrc.includes('phone-')
          )
      ),
    'Still playing after revocation'
  );
  assert.equal(await page.locator('img[src*="phone-art-"]').count(), 0);
  assert.equal(
    await page.evaluate(() =>
      /preview-phone-|phone-art-/.test(JSON.stringify(localStorage))
    ),
    false
  );
  assert.equal((await call('library_get_items')).length, 1);
  const last = await status();
  assert.equal(last.incoming.length + last.outgoing.length, 0);
  assert.equal(last.peers[0].streaming.ids.length, 0);
  stageName('Pochette locale du MP3 réutilisée après nouvelle autorisation');
  const stored = () => {
    const db = new DatabaseSync(join(lab.dir, 'nearby-thumbnails.db'), {
      readOnly: true
    });
    try {
      return db
        .prepare('SELECT rowid, digest FROM covers ORDER BY rowid')
        .all();
    } finally {
      db.close();
    }
  };
  const saved = stored();
  // The user withdrew the video before stopping. Only the MP3 is retained.
  assert.equal(saved.length, 1);
  debug('touch', 'files/phone-restart');
  await phase('restarted');
  await audio.waitFor({ timeout: 15000 });
  await video.waitFor();
  await until(
    async () =>
      audio
        .locator('img[src*="phone-art-"]')
        .evaluateAll((imgs) =>
          imgs.some(
            (el) =>
              el.complete && el.naturalWidth === 320 && el.naturalHeight === 320
          )
        ),
    'Pochette du MP3 absente après reconnexion',
    15000
  );
  assert.notEqual(await audio.getAttribute('data-media-id'), original);
  assert.deepEqual(
    stored().find((row) => row.digest === saved[0].digest),
    saved[0]
  );
  assert.equal(await cards.count(), 2);
  await screenshot('windows-reconnected');
  stageName('Ajout automatique et exclusion conservée pendant le partage');
  debug('touch', 'files/phone-add');
  await phase('added');
  await cards.filter({ hasText: 'Android ajout' }).waitFor({ timeout: 15000 });
  assert.equal(await cards.count(), 3);
  assert.equal(await cards.filter({ hasText: 'Titre non partagé' }).count(), 0);
  await screenshot('windows-added');
  stageName('Changement de pochette sans recréer le titre distant');
  const kept = await audio.getAttribute('data-media-id');
  await button('Lire', audio).click();
  await playing('audio', 0.4);
  await seek('audio', 2);
  const playingBefore = await page
    .locator('audio')
    .first()
    .evaluate((el) => el.currentSrc);
  debug('touch', 'files/phone-replace');
  const covers = (root) =>
    root.locator('img[src*="phone-art-"]').evaluateAll((images) =>
      images
        .filter((el) => el.complete && el.naturalWidth === el.naturalHeight)
        .map((el) => el.naturalWidth)
        .sort((a, b) => a - b)
    );
  await until(
    async () => (await covers(audio))[0] === 336,
    'Pochette inchangée',
    20000
  );
  assert.equal(await audio.getAttribute('data-media-id'), kept);
  await playing('audio', 2.5);
  assert.equal(
    await page
      .locator('audio')
      .first()
      .evaluate((el) => el.currentSrc),
    playingBefore
  );
  await until(
    async () => (await covers(page.locator('.k-player')))[0] === 336,
    'La pochette du mini-lecteur reste obsolète',
    5000
  );
  stageName('Onze pochettes Android, arrêt puis réouverture du streaming');
  debug('touch', 'files/phone-album');
  await phase('album');
  const album = async () => {
    await until(
      async () => (await covers(cards)).length === 11,
      'Album incomplet',
      30000
    );
    assert.deepEqual(await covers(cards), [336, ...Array(10).fill(352)]);
    assert.equal(await cards.count(), 11);
    assert.equal(
      await cards.filter({ hasText: 'Titre non partagé' }).count(),
      0
    );
  };
  await album();
  const before = stored();
  assert.equal(before.length, 11);
  await screenshot('windows-album');
  debug('touch', 'files/phone-pause');
  await cards.first().waitFor({ state: 'hidden', timeout: 15000 });
  assert.equal(await page.locator('img[src*="phone-art-"]').count(), 0);
  await page.evaluate(() => {
    const measure = () => {
      const cards = document.querySelectorAll('[data-phone-stream]');
      if (cards.length === 11) {
        window.albumStart ??= performance.now();
        const ready = [...cards].every((card) => {
          const cover = card.querySelector('img[src*="phone-art-"]');
          return cover?.complete && cover.naturalWidth > 0;
        });
        if (ready) {
          window.albumElapsed = performance.now() - window.albumStart;
          return;
        }
      }
      requestAnimationFrame(measure);
    };
    measure();
  });
  debug('touch', 'files/phone-resume');
  await phase('warm');
  await button('Téléphone uniquement', locations).click();
  await album();
  assert.deepEqual(stored(), before);
  await page.waitForFunction(() => Number.isFinite(window.albumElapsed));
  console.log(
    '11 images du cache, grille visible à images décodées (ms)',
    await page.evaluate(() => Math.round(window.albumElapsed))
  );
  await screenshot('windows-warm');
  stageName('Ajout et retrait du lien Android pendant la connexion');
  debug('touch', 'files/phone-links');
  await phase('links');
  const bookmark = cards.filter({ hasText: 'Android lien' });
  await bookmark.waitFor({ timeout: 15000 });
  await until(
    async () => (await covers(bookmark))[0] === 368,
    'Pochette du lien absente',
    15000
  );
  assert.equal(await cards.count(), 12);
  assert.equal(await cards.filter({ hasText: 'Lien non partagé' }).count(), 0);
  assert.equal((await call('library_get_items')).length, 1);
  await screenshot('windows-links');
  if (https) {
    await button('Lire', bookmark).click();
    await playing('video', 0.25);
    await page
      .locator('video')
      .first()
      .evaluate((video) => video.pause());
    await screenshot('windows-link-playing');
    await page.locator('.video-header button').first().click();
  }
  debug('touch', 'files/phone-unlink');
  await phase('unlinked');
  await bookmark.waitFor({ state: 'hidden', timeout: 15000 });
  await album();
  await screenshot('windows-unlinked');
  stageName(
    'Ajout sur le PC après autorisation, lecture sur Android et retrait'
  );
  const streamPc = (all) =>
    call('nearby_control', {
      action: {
        type: 'streaming',
        peer: peer.id,
        selection: { all, ids: [], playlistIds: [] }
      }
    });
  await streamPc(true);
  generate(lab.dir, [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=384x216:rate=1:duration=1',
    '-frames:v',
    '1',
    'web-cover.jpg'
  ]);
  const artwork = await call('organizer_artwork', {
    path: join(lab.dir, 'web-cover.jpg')
  });
  const pcLink = await call('online_save', {
    link: {
      url: publicVideo,
      title: 'Fleur du PC',
      uploader: 'Kava',
      kind: 'video'
    }
  });
  await call('organizer_edit', { changes: [[pcLink.id, { artwork }]] });
  assert.equal((await call('online_list')).length, 1);
  debug('touch', 'files/pc-links');
  await phase('pc-link');
  captures.push('pc-link-grid', 'pc-link-removed');
  await call('library_remove_items', {
    payload: { ids: [pcLink.id], paths: {}, deleteFiles: false }
  });
  debug('touch', 'files/pc-unlink');
  await phase('pc-unlinked');
  assert.equal((await call('online_list')).length, 0);
  await streamPc(false);
  debug('touch', 'files/phone-finish');
  await phase('finished');
  await cards.first().waitFor({ state: 'hidden', timeout: 15000 });
  assert.equal(await page.locator('img[src*="phone-art-"]').count(), 0);
  assert.equal((await call('library_get_items')).length, 1);
  await call('nearby_control', { action: { type: 'forget', peer: peer.id } });
  assert.equal(stored().length, 0);
  assert.equal(await result, 0);
  assert.match(phoneLog, /OK \(1 test\)/);
  await call('nearby_control', { action: { type: 'stop' } });
  await locations.waitFor({ state: 'hidden', timeout: 15000 });
  await page
    .locator('[data-media-id]')
    .filter({ hasText: 'Sur Windows' })
    .waitFor();
  await screenshot('windows-offline');
  stageName('Vérification des captures Android');
  for (const label of captures) await collectScreenshot(label);
  console.log(
    'OK · Android → Windows, sans copie et sans transfert enregistré.'
  );
} catch (error) {
  if (child) console.error('runner exit', child.exitCode, child.signalCode);
  console.error(stage, error.name, String(error.message).slice(0, 320));
  if (
    page &&
    ![
      'Appareils isolés',
      'Association locale et sélection sur les deux appareils'
    ].includes(stage)
  )
    await screenshot('failed').catch(() => {});
  process.exitCode = 1;
} finally {
  if (child && child.exitCode === null) {
    checkEmulator();
    shell('am', 'force-stop', app);
    child.kill();
  }
  await writeFile(
    join(output, 'android.log'),
    phoneLog.replace(/[a-f0-9]{24,}/gi, '…')
  );
  await lab.dispose();
}
