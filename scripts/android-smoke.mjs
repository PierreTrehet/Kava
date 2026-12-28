// Run against a dedicated emulator with a debug or signed release APK. The test drives
// the actual share sheet target, Android service, SQLite, yt-dlp and MediaStore.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const serial = process.env.ANDROID_SERIAL;
assert.match(
  serial ?? '',
  /^emulator-\d+$/,
  'Set ANDROID_SERIAL to a dedicated emulator'
);
const pkg =
  process.env.KAVA_RELEASE_TEST === '1'
    ? 'com.kava.mobile'
    : 'com.kava.mobile.debug';
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
const exe = (name) => (process.platform === 'win32' ? name + '.exe' : name);
const adbBin = sdk ? join(sdk, 'platform-tools', exe('adb')) : exe('adb');
const ffmpeg =
  process.env.FFMPEG ??
  (process.platform === 'win32'
    ? join(repo, 'src-tauri/resources/bin/win-x64/ffmpeg.exe')
    : 'ffmpeg');
const run = async (command, args, options = {}) =>
  (
    await promisify(execFile)(command, args, {
      windowsHide: true,
      cwd: repo,
      timeout: 40000,
      maxBuffer: 32 * 1024 * 1024,
      ...options
    })
  ).stdout;
const adb = (...args) => run(adbBin, ['-s', serial, ...args]);
const shell = (...args) => adb('shell', ...args);
assert.equal((await shell('getprop', 'ro.kernel.qemu')).trim(), '1');
assert.match(await shell('pm', 'path', pkg), /base\.apk/);
const temp = await mkdtemp(join(tmpdir(), 'kava-android-smoke-'));
const stamp = Date.now().toString(36);
const title = 'Kava-' + stamp;
const component = pkg + '/com.kava.mobile.MainActivity';
const ranges = [];
const scenario = process.env.KAVA_STREAM_TEST;
const libraryTest = process.env.KAVA_LIBRARY_TEST;
if (libraryTest) {
  assert.ok(['seed', 'index', 'queue', 'clean'].includes(libraryTest));
  assert.equal(pkg, 'com.kava.mobile.debug');
  assert.ok(!scenario);
}
assert.ok(
  !scenario ||
    [
      'video',
      'audio',
      'temporary',
      'promote',
      'split',
      'resume',
      'updates'
    ].includes(scenario)
);
const audio = scenario === 'audio' || scenario === 'promote';
const screenOffSeconds = Number(process.env.KAVA_SCREEN_OFF_SECONDS || 0);
if (screenOffSeconds) {
  assert.ok(['audio', 'promote', 'video', 'temporary'].includes(scenario));
  assert.ok(screenOffSeconds >= 5 && screenOffSeconds <= 100);
}
const sourceExt = audio ? 'm4a' : 'mp4';
const requested = [];
let delivered = 0;
let offline = false;
let server;
let port;
let fast = false;
let retryEnabled = false;

async function screen() {
  const xml = await shell(
    'file=/data/local/tmp/kava-check.xml; : > "$file"; uiautomator dump "$file" >/dev/null && cat "$file"'
  );
  const nodes = [];
  for (const [tag] of xml.matchAll(/<node [^>]+>/g)) {
    const label =
      tag.match(/ text="([^"]+)"/)?.[1] ||
      tag.match(/ content-desc="([^"]+)"/)?.[1];
    const box = tag.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
    if (!box || !label) continue;
    const [, x, y, right, bottom] = box.map(Number);
    nodes.push({
      label,
      top: y,
      bottom,
      x: Math.round((x + right) / 2),
      y: Math.round((y + bottom) / 2)
    });
  }
  return nodes;
}
async function find(label, seconds = 45) {
  const until = Date.now() + seconds * 1000;
  let last = [];
  do {
    last = await screen();
    const node = last.find((item) =>
      typeof label === 'string' ? item.label === label : label.test(item.label)
    );
    if (node) return node;
    await delay(300);
  } while (Date.now() < until);
  throw Error(
    'Missing ' +
      label +
      ' among ' +
      JSON.stringify(last.map((item) => item.label))
  );
}
const tap = async (label, seconds) => {
  const node = await find(label, seconds);
  await shell('input', 'tap', String(node.x), String(node.y));
};
async function waitFor(test, reason, seconds = 25) {
  const end = Date.now() + 1000 * seconds;
  while (Date.now() < end) {
    if (await test()) return;
    await delay(250);
  }
  throw Error(reason);
}

async function capture(label) {
  if (!process.env.KAVA_QA_DIR) return;
  const png = await run(adbBin, ['-s', serial, 'exec-out', 'screencap', '-p'], {
    encoding: 'buffer'
  });
  await writeFile(
    join(process.env.KAVA_QA_DIR, scenario + '-' + label + '.png'),
    png
  );
}

async function scrollTo(label) {
  for (let pass = 0; pass < 3; pass++) {
    if ((await screen()).some((n) => n.label === label)) return;
    const size = [...(await shell('wm', 'size')).matchAll(/(\d+)x(\d+)/g)].at(
      -1
    );
    const x = String(Math.round(size[1] * 0.5));
    const y = (fraction) => String(Math.round(size[2] * fraction));
    await shell('input', 'swipe', x, y(0.76), x, y(0.28), '520');
  }
  await find(label, 2);
}

async function playbackState() {
  const log = (await shell('dumpsys', 'media_session')).replace(/\r/g, '');
  const ours =
    log.split('package=' + pkg + '\n')[1]?.split('package=')[0] ?? '';
  const match = ours.match(
    /state=PlaybackState \{state=(?:[A-Z_]+\()?(\d+)\)?, position=(\d+)/
  );
  return match ? { state: +match[1], position: +match[2] } : null;
}
async function checkScreenOff() {
  const state = playbackState;
  async function dispatch(key, expected) {
    // Emulate headset buttons. Android 10's deprecated "media dispatch" shell command
    // sends an anonymous controller with an empty package instead of an OS media key.
    await shell('input', 'keyevent', 'KEYCODE_MEDIA_' + key.toUpperCase());
    await waitFor(
      async () => (await state())?.state === expected,
      'Media control failed: ' + key,
      12
    );
    return (await state()).position;
  }
  const asleep = async () =>
    /mWakefulness=(Asleep|Dozing)/.test(await shell('dumpsys', 'power'));
  const locked = async () =>
    /mIsShowing=true/.test(await shell('dumpsys', 'window', 'policy'));
  const pid = (await shell('pidof', pkg)).trim();
  assert.match(pid, /^\d+$/);
  const isOutputActive = async () =>
    (await shell('dumpsys', 'audio'))
      .split('\n')
      .some(
        (line) =>
          line.includes('android.media.AudioTrack') &&
          line.includes('/' + pid + ' ') &&
          line.includes('state:started')
      );
  assert.equal(
    (await shell('locksettings', 'get-disabled')).trim(),
    'false',
    'Enable the swipe lock screen in the QA emulator'
  );
  await waitFor(
    async () => (await state())?.state === 3,
    'Streaming session is not playing'
  );
  // A playing MediaSession may extrapolate its timestamp. Pause forces it to publish
  // the position actually reached by the decoder, on both sides of the locked interval.
  const from = await dispatch('pause', 2);
  await dispatch('play', 3);
  try {
    await shell('input', 'keyevent', 'KEYCODE_SLEEP');
    await waitFor(asleep, 'Screen stayed on', 10);
    const before = delivered;
    const start = Date.now();
    const power = await shell('dumpsys', 'power');
    assert.match(power, /PARTIAL_WAKE_LOCK[^\n]*ExoPlayer/);
    assert.match(
      await shell(
        'dumpsys',
        'activity',
        'services',
        pkg + '/com.kava.mobile.PlaybackService'
      ),
      /isForeground=true/
    );
    await delay(screenOffSeconds * 1000);
    assert.ok(await asleep(), 'Screen woke during streaming');
    assert.ok(await locked(), 'The keyguard is not showing');
    await waitFor(isOutputActive, 'No Kava AudioTrack while locked', 6);
    assert.equal((await state())?.state, 3, 'Screen lock paused playback');
    const offTime = Date.now() - start;
    const streamed = delivered - before;
    assert.ok(streamed > 0, 'Stream stopped fetching with screen off');
    await shell('input', 'keyevent', 'KEYCODE_WAKEUP');
    await delay(850);
    await capture('locked');
    assert.ok(await locked());
    const until = await dispatch('pause', 2);
    assert.ok(
      until - from >= screenOffSeconds * 850,
      'Playback stalled during screen lock: ' + from + ' -> ' + until
    );
    if (scenario === 'audio' || scenario === 'video') {
      // A progress notification updates too frequently for uiAutomator to reach idle.
      assert.ok((await shell('dumpsys', 'media_session')).includes(title));
      await dispatch('play', 3);
    } else {
      const controls = await screen();
      assert.ok(
        controls.some((n) => n.label === title),
        'Stream not on lock screen'
      );
      const play = controls.find((n) =>
        /^(Play|Lecture|Lire|Reprendre)$/.test(n.label)
      );
      assert.ok(play, 'No resume button on lock screen');
      await shell('input', 'tap', String(play.x), String(play.y));
    }
    await waitFor(
      async () => (await state())?.state === 3,
      'Lock screen did not resume'
    );
    assert.ok(await locked(), 'Playback controls unlocked the device');
    console.log(
      'PASS screen off',
      offTime,
      'ms, decoder',
      from,
      '->',
      until,
      'ms, received',
      streamed,
      'bytes, lock-screen pause and resume'
    );
  } finally {
    if (await asleep()) await shell('input', 'keyevent', 'KEYCODE_WAKEUP');
    await shell('wm', 'dismiss-keyguard');
  }
  await find('Pause');
  await find('En streaming');
  await capture('unlocked');
}

async function checkStream(data) {
  const watch = audio ? 'Écouter' : 'Regarder';
  const saveLater = ['promote', 'temporary'].includes(scenario);
  const ext = audio ? (scenario === 'audio' ? 'm4a' : 'mp3') : 'mp4';
  const dest =
    '/sdcard/' + (audio ? 'Music' : 'Movies') + '/Kava/' + title + '.' + ext;
  const exists = async () =>
    (await shell('if [ -s ' + dest + ' ]; then echo yes; fi')).trim() === 'yes';
  if (audio) await tap(ext.toUpperCase());
  await capture('preview');
  await tap(saveLater ? watch : watch + ' et télécharger');
  const prompt = (await screen()).find((n) =>
    /^(Allow|Autoriser)$/.test(n.label)
  );
  if (prompt) await shell('input', 'tap', String(prompt.x), String(prompt.y));
  await find('En streaming');
  await find('Pause');
  await find(/^0:0[1-9]$|^0:[1-5]\d$/);
  await capture('playing');
  assert.ok(
    requested.length > 0 && delivered < data.length,
    'Must start playback during transfer'
  );
  assert.equal(await exists(), false);
  console.log('PASS ' + scenario, 'playing at', delivered, '/', data.length);
  if (screenOffSeconds) await checkScreenOff();
  if (scenario === 'temporary') {
    await tap('Fermer le lecteur');
    await find('Transferts');
    assert.equal(await exists(), false);
    assert.ok(!(await screen()).some((n) => n.label === title));
    console.log('PASS no file or transfer created');
    return;
  }
  if (saveLater) {
    await tap('Conserver hors connexion');
    const alert = (await screen()).find((n) =>
      /^(Allow|Autoriser)$/.test(n.label)
    );
    if (alert) await shell('input', 'tap', String(alert.x), String(alert.y));
    await find(/^Téléchargement/);
  }
  if (scenario === 'video') {
    await tap('Pause');
    await tap('Avancer de 10 secondes');
    await find(/^(?:0:[1-5]\d|[12]:[0-5]\d)$/);
    await tap('Lecture');
  }
  await tap('Réduire le lecteur');
  await tap('Fermer le lecteur');
  assert.equal(
    await exists(),
    false,
    'Transfer finished before closing player'
  );
  if (scenario === 'resume') {
    await tap('Mettre en pause');
    await find(/^En pause\s+\d+ %/);
    const requests = requested.length;
    await shell('am', 'force-stop', pkg);
    await shell('am', 'start', '-W', '-n', component);
    await tap('Reprendre');
    await tap(title);
    await find('En streaming');
    await find('Pause');
    assert.ok(
      requested.length > requests && requested[requests][0] > 0,
      'Resume did not reuse cache'
    );
    await tap('Réduire le lecteur');
    await tap('Fermer le lecteur');
    console.log('PASS pause, process restart, resume and play from transfer');
  }
  fast = true;
  await shell('input', 'keyevent', 'HOME');
  await waitFor(exists, 'Missing offline download', 55);
  offline = true;
  const copy = join(temp, 'offline.' + ext);
  await adb('pull', dest, copy);
  if (sourceExt === ext)
    assert.deepEqual(Buffer.compare(data, await readFile(copy)), 0);
  await run(ffmpeg, ['-v', 'error', '-xerror', '-i', copy, '-f', 'null', '-']);
  const parts = requested.slice().sort((a, b) => a[0] - b[0]);
  let end = 0;
  for (const span of parts) {
    assert.equal(
      span[0],
      end,
      'Repeated or skipped bytes: ' + JSON.stringify(parts)
    );
    end = span[1];
  }
  assert.equal(end, data.length);
  console.log(
    'PASS background save and decode, one complete set of byte ranges:',
    parts.length
  );
  await shell('am', 'start', '-W', '-n', component);
  await find(/^Terminé/);
  await tap('Bibliothèque');
  await tap(title);
  await find('Pause');
  await find('En lecture');
  await capture('offline');
  await tap('Pause');
  await find('Lecture');
  const paused = await playbackState();
  assert.equal(paused?.state, 2);
  await tap('Réduire le lecteur');
  await tap('Transferts');
  await tap(title);
  await find('En lecture');
  assert.deepEqual(
    await playbackState(),
    paused,
    'Opening a completed transfer must preserve its paused player and position'
  );
  console.log(
    'PASS reopen paused media from completed transfers without resetting playback'
  );
  await tap('Réduire le lecteur');
  await tap('Fermer le lecteur');
  await tap('Options de ' + title);
  await scrollTo('Supprimer le fichier');
  await tap('Supprimer le fichier');
  await tap('Supprimer');
  await waitFor(async () => !(await exists()), 'Test sample was not deleted');
  console.log('PASS local playback when server disabled, deletion');
}

async function libraryFixture(value) {
  const log = await run(
    adbBin,
    [
      '-s',
      serial,
      'shell',
      'am',
      'instrument',
      '-w',
      '-e',
      'class',
      'com.kava.mobile.LibraryDeviceTest#sampleLibrary',
      '-e',
      'kavaLibrary',
      value,
      'com.kava.mobile.debug.test/androidx.test.runner.AndroidJUnitRunner'
    ],
    { timeout: 120000 }
  );
  assert.match(log, /OK \(1 test\)/, log);
}

async function libraryChecks() {
  await shell('am', 'force-stop', pkg);
  await shell('am', 'start', '-W', '-n', component);
  await tap('Bibliothèque');
  if (libraryTest === 'index') {
    await find('Aube · 001');
    await tap(/^Titres(?: A–Z)?$/, 4);
    const jump = async (index, to, from) => {
      const rail = (await screen())
        .filter((n) => n.label === index)
        .sort((a, b) => b.bottom - b.top - (a.bottom - a.top))[0];
      assert.ok(rail, 'Missing index ' + index);
      const point = (fraction) =>
        String(Math.round(rail.top + fraction * (rail.bottom - rail.top)));
      if (from == null) await shell('input', 'tap', String(rail.x), point(to));
      else
        await shell(
          'input',
          'swipe',
          String(rail.x),
          point(from),
          String(rail.x - 40),
          point(to),
          '850'
        );
    };
    await jump('Titres A–Z', 12.5 / 27);
    await find('Marée haute · 001', 5);
    await tap('Réglages');
    await find('À l’ouverture');
    // "Bibliothèque" is also the new startup preference on this screen.
    // Select the destination in the bottom navigation, not the preference.
    const libraryTab = (await screen())
      .filter((n) => n.label === 'Bibliothèque')
      .sort((a, b) => b.y - a.y)[0];
    assert.ok(libraryTab);
    await shell('input', 'tap', String(libraryTab.x), String(libraryTab.y));
    await find('Marée haute · 001', 5);
    await jump('Titres A–Z', 26.5 / 27, 3.5 / 27);
    await find('42 degrés · 001', 5);
    await tap(/^Artistes(?: A–Z)?$/, 4);
    await jump('Artistes A–Z', 4.5 / 27);
    await find('Élodie', 5);
    await find('Aube · 001', 5);
    const toggle = (await screen()).find((n) =>
      /^Vue (liste|mosaïque)$/.test(n.label)
    );
    await tap(toggle.label);
    await find('Élodie', 5);
    await jump('Artistes A–Z', 25.5 / 27, 4.5 / 27);
    await find(/^Zoé/, 5);
    await tap('Choisir une lettre');
    await tap('M');
    await find(/^Mélodie/, 5);
    await tap(/^Artistes(?: A–Z)?$/, 4);
    await find(/^Adèle/, 5);
    await tap('Récents');
    await tap('Favoris');
    await tap(/^Titres(?: A–Z)?$/);
    await jump('Titres A–Z', 0.85);
    await find('Ciel ouvert · 001', 5);
    await tap('Choisir une lettre');
    const available = (await screen())
      .map((n) => n.label)
      .filter((l) => /^[A-Z#]$/.test(l));
    assert.deepEqual([...new Set(available)].sort(), ['A', 'B', 'C']);
    console.log(
      'PASS 5000 titles, artist and title jumps, drag, grid/list, accents and filtered letters'
    );
    return;
  }
  if ((await screen()).some((n) => n.label === 'Vue liste'))
    await tap('Vue liste');
  await tap('Favoris');
  await tap('Aube · 001');
  await find('Pause');
  await shell('input', 'keyevent', 'KEYCODE_MEDIA_PAUSE');
  await tap('Réduire le lecteur');
  await tap('Options de Balade · 001');
  await tap('Lire ensuite');
  const mini = await find('Fermer le lecteur', 7);
  if (
    !(await screen()).some((n) => n.label === 'Options de Ciel ouvert · 001')
  ) {
    const bottom = mini.top - 148;
    await shell(
      'input',
      'swipe',
      '160',
      String(bottom),
      '160',
      String(Math.round(bottom / 3)),
      '460'
    );
  }
  await tap('Options de Ciel ouvert · 001');
  await tap('Ajouter à la file de lecture', 7);
  await delay(2500);
  await tap('Suivant');
  await shell('input', 'keyevent', 'KEYCODE_MEDIA_PLAY');
  await tap('Réglages');
  await find('Vidéo en cours · Balade · 001', 5);
  await tap('Pause');
  const session = () => shell('dumpsys', 'media_session');
  // The UI sends a command to MediaSession. Android can still report the
  // preceding PLAYING timestamp until the player has processed that command.
  const afterTap = await playbackState();
  await waitFor(
    async () => (await playbackState())?.state === 2,
    'Docked video did not pause',
    5
  );
  const paused = await playbackState();
  assert.ok(paused.position > 1000, 'Docked video should have advanced');
  await tap('Vidéo en cours · Balade · 001');
  await find('En lecture');
  await find('Lecture');
  const restored = await playbackState();
  console.log('Docked playback', { afterTap, paused, restored });
  assert.deepEqual(
    restored,
    paused,
    'Restoring lost the paused state or position'
  );
  await tap('File de lecture');
  await find('File de lecture · 3');
  const controls = await screen();
  assert.equal(
    controls.filter((row) => row.label === 'Retirer de la file de lecture')
      .length,
    3
  );
  assert(!controls.some((row) => ['Monter', 'Descendre'].includes(row.label)));
  const preciseTouch =
    Number(await shell('getprop', 'ro.build.version.sdk')) >= 33;
  const moveTrack = async (source, destination, finishOnRelease = false) => {
    const beforeDrag = await playbackState();
    const from = await find(source, 6);
    const to = await find(destination, 6);
    if (preciseTouch && finishOnRelease) {
      // Deliberately leave the last MOVE on the middle row and release over the target.
      const middle = Math.round((from.y + to.y) / 2);
      const timeout = Number(
        await shell('settings', 'get', 'secure', 'long_press_timeout')
      );
      const hold = ((timeout || 500) + 250) / 1000;
      await shell(
        `input touchscreen motionevent DOWN ${from.x} ${from.y}; sleep ${hold}; ` +
          `input touchscreen motionevent MOVE ${from.x} ${middle}; ` +
          `input touchscreen motionevent UP ${from.x} ${to.y}`
      );
    } else {
      await shell(
        'input',
        'touchscreen',
        'draganddrop',
        String(from.x),
        String(from.y),
        String(from.x),
        String(to.y),
        '1200'
      );
    }
    await waitFor(
      async () => {
        const rows = await screen();
        const a = rows.find((row) => row.label === source);
        const b = rows.find((row) => row.label === destination);
        return a && b && (a.y - b.y) * (from.y - to.y) < 0;
      },
      'Long press did not move ' + source,
      6
    );
    const afterDrag = await playbackState();
    console.log('Queue move', { source, destination, beforeDrag, afterDrag });
    assert.equal(afterDrag.state, beforeDrag.state);
    // MediaSession can round the paused frame timestamp after a timeline edit.
    assert.ok(
      Math.abs(afterDrag.position - beforeDrag.position) <= 30,
      'Drag changed playback'
    );
  };
  await moveTrack('Aube · 001', 'Ciel ouvert · 001');
  await tap('Fermer');
  await tap('Suivant');
  await find('Ciel ouvert · 001');
  await tap('Suivant');
  await find('Aube · 001');
  await tap('Précédent');
  await tap('Précédent');
  await find('Balade · 001');
  await tap('File de lecture');
  await find('File de lecture · 3');
  await moveTrack('Aube · 001', 'Balade · 001', true);
  await tap('Fermer');
  await tap('Suivant');
  await find('Ciel ouvert · 001');
  await tap('Précédent');
  await find('Balade · 001');
  await shell('input', 'keyevent', 'BACK');
  await tap('Bibliothèque');
  await tap('Balade · 001');
  await tap('File de lecture');
  await find('File de lecture · 3');
  await tap('Fermer');
  await tap('Réduire le lecteur');
  await shell('input', 'keyevent', 'KEYCODE_MEDIA_PLAY');
  await waitFor(
    async () => /description=Ciel ouvert · 001/.test(await session()),
    'Automatic video to audio transition',
    50
  );
  assert.equal((await playbackState())?.state, 3);
  await tap('Fermer le lecteur');
  console.log(
    'PASS mixed queue, playing video in mini-player, back, navigation, previous/next, position and automatic video to audio transition'
  );
}

try {
  if (libraryTest === 'clean') await libraryFixture('clean');
  else if (libraryTest && libraryTest !== 'seed') await libraryChecks();
  else {
    const file = join(temp, title + '.' + sourceExt);
    // A slow UIAutomator pass can outlast a 36 s clip after the seek test.
    // Leave room to verify the actual paused position before the media ends.
    const videoDuration = screenOffSeconds
      ? 220
      : scenario && scenario !== 'split'
        ? 120
        : 36;
    await run(
      ffmpeg,
      audio
        ? [
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=440:duration=260',
            '-c:a',
            'aac',
            '-b:a',
            '160k',
            '-movflags',
            '+faststart',
            file
          ]
        : [
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            'testsrc2=size=640x360:rate=24:duration=' + videoDuration,
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=330:duration=' + videoDuration,
            '-c:v',
            'libx264',
            '-preset',
            'veryfast',
            '-threads',
            '2',
            '-b:v',
            '900k',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-movflags',
            '+faststart',
            '-shortest',
            file
          ]
    );
    const source = await readFile(file);
    const split = new Map();
    if (scenario === 'split') {
      assert.equal(pkg, 'com.kava.mobile.debug');
      for (const [track, name] of [
        ['v', 'video.mp4'],
        ['a', 'sound.m4a']
      ]) {
        const path = join(temp, name);
        await run(ffmpeg, [
          '-v',
          'error',
          '-i',
          file,
          '-map',
          '0:' + track + ':0',
          '-c',
          'copy',
          '-movflags',
          '+faststart',
          path
        ]);
        split.set('/' + name, await readFile(path));
      }
    }
    server = createServer((req, res) => {
      const data = split.get(req.url) ?? source;
      const paths = [
        '/' + title + '.' + sourceExt,
        '/' + title + '-cancel.mp4'
      ];
      if (retryEnabled) paths.push('/' + title + '-retry.mp4');
      if (offline || (!paths.includes(req.url) && !split.has(req.url))) {
        res.writeHead(404).end();
        return;
      }
      const match = /^bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
      const offset = match ? Number(match[1]) : 0;
      const end = match?.[2]
        ? Math.min(Number(match[2]) + 1, data.length)
        : data.length;
      if (offset >= data.length) {
        res.writeHead(416).end();
        return;
      }
      if (req.method === 'GET' && offset > 0) ranges.push(offset);
      res.writeHead(match ? 206 : 200, {
        'content-type':
          audio || req.url === '/sound.m4a' ? 'audio/mp4' : 'video/mp4',
        'content-length': end - offset,
        'accept-ranges': 'bytes',
        ...(match
          ? { 'content-range': `bytes ${offset}-${end - 1}/${data.length}` }
          : {})
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      const responseSpan = [offset, end, req.url];
      if (scenario && match && match[2]) requested.push(responseSpan);
      let cursor = offset;
      const timer = setInterval(() => {
        const step = req.url.endsWith('-cancel.mp4')
          ? 2048
          : fast
            ? 256 * 1024
            : screenOffSeconds
              ? audio
                ? 1960
                : 9216
              : scenario === 'split'
                ? 16384
                : scenario === 'resume'
                  ? 4608
                  : scenario
                    ? 6144
                    : 8 * 1024;
        const next = Math.min(cursor + step, end);
        res.write(data.subarray(cursor, next));
        if (scenario && match && match[2]) delivered += next - cursor;
        cursor = next;
        if (cursor >= end) {
          clearInterval(timer);
          res.end();
        }
      }, 55);
      res.once('close', () => {
        clearInterval(timer);
        // Count the actual response body. A pause can terminate a range before its requested end.
        responseSpan[1] = cursor;
      });
    });
    await new Promise((ok, bad) =>
      server.once('error', bad).listen(0, '127.0.0.1', ok)
    );
    port = (
      await adb('reverse', 'tcp:0', 'tcp:' + server.address().port)
    ).trim();
    assert.match(port, /^\d+$/);
    if (libraryTest === 'seed') {
      fast = true;
      await libraryFixture(`http://127.0.0.1:${port}/${title}.mp4`);
      console.log('PASS test catalog created');
    } else if (scenario === 'split') {
      const log = await run(
        adbBin,
        [
          '-s',
          serial,
          'shell',
          'am',
          'instrument',
          '-w',
          '-e',
          'class',
          'com.kava.mobile.StreamingDeviceTest#separateAvcAndAacStartTogetherThenMuxOffline',
          '-e',
          'kavaStreamHost',
          'http://127.0.0.1:' + port,
          'com.kava.mobile.debug.test/androidx.test.runner.AndroidJUnitRunner'
        ],
        { timeout: 90000 }
      );
      assert.match(log, /OK \(1 test\)/, log);
      for (const [track, bytes] of split) {
        let end = 0;
        for (const span of requested
          .filter((p) => p[2] === track)
          .sort((a, b) => a[0] - b[0])) {
          assert.equal(span[0], end, 'Repeated or skipped bytes on ' + track);
          end = span[1];
        }
        assert.equal(end, bytes.length);
      }
      console.log(
        'PASS simultaneous playback of separate video and audio, single transfer per track, offline FFmpeg mux'
      );
    } else await exerciseApp(source);
  }
} finally {
  if (port && /^\d+$/.test(port))
    await adb('reverse', '--remove', 'tcp:' + port).catch(() => {});
  server?.closeAllConnections();
  server?.close();
  if (dirname(temp) === resolve(tmpdir()))
    await rm(temp, { recursive: true, force: true });
}

async function exerciseApp(data) {
  if (screenOffSeconds) {
    await shell('input', 'keyevent', 'KEYCODE_WAKEUP');
    await shell('wm', 'dismiss-keyguard');
  }
  if (scenario === 'updates') {
    await shell('am', 'force-stop', pkg);
    await shell('am', 'start', '-W', '-n', component);
    await tap('Réglages');
    await scrollTo('Mise à jour automatique');
    const { x, y } = await find('Mise à jour automatique');
    await shell(
      'input',
      'swipe',
      String(x),
      String(y),
      String(x),
      '180',
      '600'
    );
    await tap('Vérifier maintenant');
    await find(/Signature vérifiée|Mise à jour installée/, 80);
    await scrollTo('Vérifier le moteur');
    await tap('Vérifier le moteur');
    await find(/Opérationnel/);
    await capture('verified');
    const jobs = async () => shell('dumpsys', 'jobscheduler', pkg);
    const scheduled = /JOB #\S+\/8201: [^\n]*\.EngineUpdateJob/;
    const initial = await jobs();
    assert.match(initial, scheduled);
    assert.match(initial, /PERIODIC: interval=\+1d/);
    const xml = await shell('cat', '/data/local/tmp/kava-check.xml');
    const switches = [
      ...xml.matchAll(
        /<node [^>]+checkable="true"[^>]+bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/g
      )
    ];
    // The last switch before the engine check belongs to the updater.
    if (xml.includes('Mise à jour automatique') && switches.length) {
      const [tag, left, top, right, bottom] = switches.at(-1);
      assert.match(tag, /checked="true"/);
      const toggle = () =>
        shell(
          'input',
          'tap',
          String(Math.round((+left + +right) / 2)),
          String(Math.round((+top + +bottom) / 2))
        );
      await toggle();
      try {
        await waitFor(
          async () => !scheduled.test(await jobs()),
          'Automatic checks stayed scheduled',
          5
        );
      } finally {
        await toggle();
      }
      await waitFor(
        async () => scheduled.test(await jobs()),
        'Cannot re-enable automatic checks',
        5
      );
      console.log('PASS disabling and re-enabling daily updates');
    }
    await tap('Transferts');
    console.log(
      'PASS daily update job, stable release, manual signature verification and engine probe'
    );
    return;
  }
  const url = `http://127.0.0.1:${port}/${title}.${sourceExt}`;
  await shell('am', 'force-stop', pkg);
  await shell(
    'am',
    'start',
    '-W',
    '-a',
    'android.intent.action.SEND',
    '-t',
    'text/plain',
    '--es',
    'android.intent.extra.TEXT',
    url,
    '-n',
    component
  );
  await find(title);
  await tap(audio ? 'Audio' : 'Vidéo');
  if (scenario) return checkStream(data);
  await tap('Télécharger');
  const prompt = (await screen()).find((n) =>
    /^(Allow|Autoriser)$/.test(n.label)
  );
  if (prompt) await shell('input', 'tap', String(prompt.x), String(prompt.y));
  await find(/^Téléchargement\s+\d+ %/);
  await tap('Mettre en pause');
  await find(/^En pause\s+\d+ %/);
  console.log('PASS incoming share, real progress and pause');
  await tap('Reprendre');
  await waitFor(() => ranges.length > 0, 'No byte-range resume after pause');
  await delay(1300);
  await shell('am', 'force-stop', pkg);
  await shell('am', 'start', '-W', '-n', component);
  await find(/Interrompu lors de la fermeture/);
  console.log('PASS process interruption recognized after cold start');
  const previous = ranges.length;
  fast = true;
  await tap('Reprendre');
  await shell('input', 'keyevent', 'HOME');
  const destination = '/sdcard/Movies/Kava/' + title + '.mp4';
  await waitFor(
    async () =>
      (
        await shell(
          'if [ -f ' +
            destination +
            ' ]; then stat -c %s ' +
            destination +
            '; fi'
        )
      ).trim() === String(data.length),
    'Public video was not finalized in the background',
    50
  );
  assert.ok(
    ranges.length > previous,
    'Missing HTTP Range after process interruption'
  );
  assert.ok(ranges.at(-1) > ranges[0], 'Resumed from a stale byte offset');
  const actual = join(temp, 'actual.mp4');
  await adb('pull', destination, actual);
  assert.equal(
    Buffer.compare(data, await readFile(actual)),
    0,
    'Output must be byte-identical'
  );
  console.log(
    'PASS byte ranges',
    ranges,
    'and byte-identical video',
    data.length
  );
  await shell('am', 'start', '-W', '-n', component);
  await tap('Bibliothèque');
  await tap(title);
  await find('Pause');
  await delay(2300);
  await tap('Pause');
  await tap('Réduire le lecteur');
  await find('Reprendre la lecture');
  await tap('Fermer le lecteur');
  console.log('PASS library, playback, resume position, mini-player');
  if (process.env.KAVA_UPGRADE_APK) {
    assert.equal(pkg, 'com.kava.mobile');
    const upgrade = resolve(process.env.KAVA_UPGRADE_APK);
    assert.equal(dirname(upgrade), join(repo, 'output', 'android'));
    const arm64 = upgrade.endsWith('-arm64-v8a.apk');
    assert.match(
      upgrade,
      /[\\/]Kava-\d+\.\d+\.\d+-(?:universal|arm64-v8a)\.apk$/
    );
    if (arm64) {
      const abis = await shell('getprop', 'ro.product.cpu.abilist');
      assert.ok(abis.trim().split(',').includes('arm64-v8a'), 'ARM64 required');
    }
    assert.match(await adb('install', '-r', upgrade), /Success/);
    if (arm64) {
      const installed = await shell('dumpsys', 'package', pkg);
      assert.match(installed, /primaryCpuAbi=arm64-v8a\b/);
    }
    await shell('am', 'start', '-W', '-n', component);
    await tap('Bibliothèque');
    await find('Reprendre la lecture');
    await tap(title);
    await find('Pause');
    await tap('Réduire le lecteur');
    await tap('Fermer le lecteur');
    console.log(
      'PASS in-place upgrade retains the previous download, resume position and playback'
    );
  }
  await tap('Transferts');
  await tap('Options de ' + title);
  await scrollTo('Supprimer le fichier');
  await tap('Supprimer le fichier');
  await tap('Annuler');
  assert.equal(
    (await shell('stat', '-c', '%s', destination)).trim(),
    String(data.length)
  );
  await tap('Options de ' + title);
  await scrollTo('Supprimer le fichier');
  await tap('Supprimer le fichier');
  await tap('Supprimer');
  await waitFor(
    async () =>
      (
        await shell('if [ ! -f ' + destination + ' ]; then echo removed; fi')
      ).includes('removed'),
    'Confirmed removal failed'
  );
  console.log('PASS cancel and confirm deletion of the generated sample only');
  if (process.env.KAVA_EXTENDED_TEST === '1') {
    // A previous upgrade run can legitimately leave entries in the library.
    // Check the delta against this run, without clearing the test profile.
    let existing;
    await waitFor(async () => {
      const nodes = await screen();
      if (nodes.some((n) => n.label === 'Options de ' + title)) return false;
      const count = (name) => {
        const chip = nodes.find((n) => n.label.startsWith(name + ' '));
        return chip && Number(chip.label.slice(name.length).trim());
      };
      const total = count('Tous');
      if (
        total === undefined &&
        !nodes.some((n) => n.label === 'Aucun transfert')
      )
        return false;
      existing = { total: total ?? 0, failed: count('Échecs') ?? 0 };
      return true;
    }, 'Transfer list did not settle after deleting the sample');
    const retry = url.replace('.mp4', '-retry.mp4');
    const cancel = url.replace('.mp4', '-cancel.mp4');
    await shell(
      'am',
      'start',
      '-W',
      '-a',
      'android.intent.action.SEND',
      '-t',
      'text/plain',
      '--es',
      'android.intent.extra.TEXT',
      "'" + [retry, cancel, retry].join(' ') + "'",
      '-n',
      component
    );
    await find(/^2 liens valides\b/);
    await find('2 titres sélectionnés');
    await tap('Choisir le format');
    await tap('Vidéo');
    await tap('Télécharger (2)');
    // The active transfer is pinned above failed entries on compact screens.
    await tap(new RegExp('^Échecs\\s+' + (existing.failed + 1) + '$'));
    await find('Options de ' + title + '-retry.mp4');
    await find(/Le site ne trouve plus ce média/);
    await tap(new RegExp('^Tous\\s+' + (existing.total + 2) + '$'));
    await find(/^Téléchargement\s+\d+ %/);
    await tap('Options de ' + title + '-cancel.mp4');
    await tap('Annuler le transfert');
    await tap('Arrêter et effacer');
    const failed = await find('Options de ' + title + '-retry.mp4');
    const actions = (await screen()).filter(
      (n) =>
        n.label === 'Réessayer' && n.top <= failed.y && n.bottom >= failed.y
    );
    assert.equal(
      actions.length,
      1,
      'Retry must target only the current sample'
    );
    retryEnabled = true;
    await shell('input', 'tap', String(actions[0].x), String(actions[0].y));
    const retried = destination.replace('.mp4', '-retry.mp4');
    const cancelled = destination.replace('.mp4', '-cancel.mp4');
    await waitFor(
      async () =>
        (
          await shell(
            'if [ -f ' + retried + ' ]; then stat -c %s ' + retried + '; fi'
          )
        ).trim() === String(data.length),
      'The failed item did not recover after retry',
      50
    );
    assert.ok(
      (
        await shell('if [ ! -f ' + cancelled + ' ]; then echo cancelled; fi')
      ).includes('cancelled')
    );
    await tap('Options de ' + title + '-retry');
    await scrollTo('Supprimer le fichier');
    await tap('Supprimer le fichier');
    await tap('Supprimer');
    console.log(
      'PASS batch deduplication, cancellation during download and retry after an HTTP failure'
    );
  }
}
