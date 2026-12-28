// Real WebView2, Tauri, mpv, sender page and HTTP media server. The only
// receiver is a Playwright fixture. Never connect to a user's Chrome profile.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { castBrowser, fakeSdk, sdk } from './cast-fixture.mjs';
import { generate, startLab, until } from './windows-lab.mjs';

const loopback = '127.0.0.1';
const scratch = resolve('target/windows-tests/cast-native');
const movie = { title: 'Canvas', file: 'video/Canvas.mp4', mime: 'video/mp4' };
const song = { title: 'Echo', file: 'audio/Echo.flac', mime: 'audio/flac' };
const next = { title: 'Delta', file: 'audio/Delta.flac', mime: 'audio/flac' };
let lab, app, browser;
let errors = 0;
let step = 'isolation';
const invoke = (cmd, args = {}) =>
  app.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [cmd, args]
  );
const panel = () => app.locator('.desktop-cast-panel');
const button = (root, name) => root.getByRole('button', { name, exact: true });
const video = () => app.locator('video.kava-video');

async function setup() {
  execFileSync('git', ['check-ignore', '-q', join(scratch, 'probe')], {
    windowsHide: true
  });
  await mkdir(scratch, { recursive: true });
  assert.ok((await realpath(scratch)) === scratch);
  // startLab verifies the debug binary and assigns a fresh, marked catalog
  // and WebView2 profile under target/windows-tests for this process only.
  process.env.KAVA_NEARBY_EMULATOR = '1';
  process.env.KAVA_ISOLATED_UI_TEST = '1';
  process.env.KAVA_KEEP_LAB = '0';
  process.env.KAVA_FORCE_HTML = '0';
  process.env.TEMP = process.env.TMP = scratch;
  lab = await startLab();
  step = 'synthetic media';
  generate(lab.dir, [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=320x180:rate=12:duration=48',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=44100:cl=mono:d=48',
    '-c:v',
    'libx264',
    '-threads',
    '2',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '24',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    '-metadata',
    'title=' + movie.title,
    movie.file
  ]);
  for (const [index, item] of [song, next].entries())
    generate(lab.dir, [
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=44100:cl=mono:d=' + (48 + index),
      '-metadata',
      'title=' + item.title,
      '-c:a',
      'flac',
      item.file
    ]);
  step = 'debug WebView2';
  app = await lab.start();
  app.on('pageerror', () => errors++);
  await app.route(
    (url) =>
      ![
        'tauri.localhost',
        'ipc.localhost',
        'asset.localhost',
        loopback
      ].includes(url.hostname),
    (route) => {
      errors++;
      return route.abort();
    }
  );
  await app.locator('.kava-rail').waitFor();
  const status = await invoke('nearby_status', { network: true });
  assert.ok(
    status.live === null &&
      status.interfaces.length === 1 &&
      status.interfaces[0].address === loopback
  );
  await invoke('library_rescan_items');
  const rows = await until(async () => {
    const items = await invoke('library_get_items');
    return items.length === 3 && items;
  }, 'Missing local fixtures');
  for (const entry of [movie, song, next]) {
    const row = rows.find((item) => item.title === entry.title);
    assert.ok(row && row.path === join(lab.dir, entry.file));
    entry.id = row.id;
  }
  browser = await castBrowser();
}

async function play(entry) {
  step = 'local playback ' + entry.title;
  await app.keyboard.press('Control+k');
  const dialog = app.getByRole('dialog').last();
  await dialog.getByRole('searchbox').fill(entry.title);
  await button(dialog, 'Lire · ' + entry.title).click();
  if (entry === movie) {
    await app.waitForFunction(() => {
      const v = document.querySelector('video.kava-video');
      return v && !v.paused && v.currentTime > 0.1 && v.videoWidth === 320;
    });
    await video().evaluate((el) => {
      el.currentTime = 8;
    });
  }
  await until(async () => {
    const player = await local(entry);
    return !player.paused && player.at > (entry === movie ? 8 : 0.2);
  }, 'Local clock did not advance');
}

async function local(entry) {
  if (entry === movie)
    return video().evaluate((el) => ({
      paused: el.paused,
      at: el.currentTime
    }));
  const s = await invoke('player_state');
  assert.ok(s.engine === 'mpv' && s.path === join(lab.dir, entry.file));
  assert.ok(['paused', 'playing'].includes(s.state));
  return { paused: s.state === 'paused', at: s.positionMs / 1000 };
}

function request(url, options = {}) {
  const target = new URL(url);
  assert.ok(
    target.protocol === 'http:' &&
      target.hostname === loopback &&
      target.port &&
      !target.username &&
      !target.password
  );
  return fetch(url, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(4000)
  });
}

async function open(entry, waitForLoad = false) {
  step = 'Cast button ' + entry.title;
  const trigger =
    entry === movie ? '.video-header .desktop-cast' : '.k-player .desktop-cast';
  await app.locator(trigger).click();
  const address = panel().getByRole('combobox');
  assert.ok((await address.inputValue()) === loopback);
  assert.equal(await address.locator('option').count(), 1);
  step = 'debug IPC invitation';
  // Observe the native response passively. Do not replace the IPC bridge or
  // replay start. labUrl only exists in the explicitly isolated debug build.
  const [response] = await Promise.all([
    app.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        new URL(r.url()).pathname === '/desktop_cast'
    ),
    button(panel(), 'Choisir la TV dans Chrome').click()
  ]);
  assert.equal(response.status(), 200);
  const ticket = await response.json();
  assert.ok(
    ticket.phase === 'waiting' && ticket.id === entry.id && ticket.session
  );
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/#[a-f0-9]{64}$/.test(ticket.labUrl));
  const { origin, hash } = new URL(ticket.labUrl);
  const status = () =>
    invoke('desktop_cast', {
      action: { type: 'status', session: ticket.session }
    });
  step = 'before receiver selection';
  const before = await local(entry);
  // Even a properly authenticated load is refused before the one-time init.
  const headers = {
    'Content-Type': 'application/json',
    Origin: origin,
    'Sec-Fetch-Site': 'same-origin'
  };
  const load = (extra) =>
    request(origin + '/control', {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: '{"action":"load"}'
    });
  assert.equal((await load({})).status, 403);
  assert.equal((await load({ 'X-Kava-Cast': hash.slice(1) })).status, 409);
  assert.equal((await request(origin + '/' + '0'.repeat(64))).status, 404);
  const context = await browser.newContext({
    locale: 'fr-FR',
    serviceWorkers: 'block'
  });
  const tab = await context.newPage();
  tab.setDefaultTimeout(10000);
  tab.on('pageerror', () => errors++);
  const actions = [];
  await context.routeWebSocket('**/*', (socket) => {
    errors++;
    return socket.close();
  });
  await context.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    if (url === sdk && req.method() === 'GET' && !req.headers().referer)
      return route.fulfill(fakeSdk({ duration: 48, waitForLoad }));
    if (
      req.method() === 'GET' &&
      ['/', '/sender.css', '/sender.js', '/favicon.ico'].some(
        (path) => url === origin + path
      )
    )
      return route.continue();
    if (url === origin + '/control' && req.method() === 'POST') {
      actions.push(req.postDataJSON().action);
      return route.continue();
    }
    errors++;
    return route.abort();
  });
  step = 'isolated browser sender';
  const [init] = await Promise.all([
    tab.waitForResponse(
      (r) =>
        r.url() === origin + '/control' &&
        r.request().postDataJSON().action === 'init'
    ),
    tab.goto(ticket.labUrl)
  ]);
  assert.deepEqual(Object.keys(await init.json()).sort(), [
    'kind',
    'language',
    'title'
  ]);
  await tab.locator('#choose').waitFor();
  assert.ok(tab.url() === origin + '/');
  assert.equal(await tab.getByRole('heading').innerText(), entry.title);
  assert.equal(
    await tab.evaluate(
      () => window.castLog.requests + window.castLog.loads.length
    ),
    0
  );
  assert.deepEqual(
    actions.filter((a) => a !== 'watch'),
    ['init']
  );
  assert.ok(actions.includes('watch'));
  const ready = await status();
  assert.ok(
    ready.phase === 'waiting' &&
      ready.position === null &&
      !ready.labUrl &&
      !ready.url
  );
  await until(
    async () => {
      const after = await local(entry);
      return (
        after.paused === before.paused &&
        (after.paused ? after.at === before.at : after.at > before.at)
      );
    },
    'Local player changed before the TV was selected',
    2400
  );
  return { context, tab, status, entry, actions, origin, hash, waitForLoad };
}

async function closeTab(tab) {
  await Promise.all([
    tab.waitForEvent('close'),
    tab.close({ runBeforeUnload: true })
  ]);
}

async function cancelBeforeSelection(test, fromPC) {
  step = fromPC ? 'stop before choice from PC' : 'closing the chooser';
  const { entry, tab, context, status, actions } = test;
  const before = await local(entry);
  if (fromPC) {
    await button(panel(), 'Arrêter la diffusion').click();
    await tab.locator('#choose').waitFor({ state: 'hidden' });
    assert.equal(await tab.evaluate(() => window.castLog.requests), 0);
  } else await closeTab(tab);
  await panel().waitFor({ state: 'hidden' });
  const result = await status();
  assert.equal(result.phase, 'ended');
  assert.equal(result.reason, fromPC ? 'stopped' : 'cancelled');
  assert.equal(result.position, null);
  assert.ok(!actions.includes('load') && !actions.includes('progress'));
  assert.ok(!before.paused);
  await until(
    async () => {
      const after = await local(entry);
      return !after.paused && after.at > before.at;
    },
    'The picker changed playback',
    2000
  );
  await context.close();
}

async function select(test) {
  step = 'receiver selection ' + test.entry.title;
  const { entry, tab, status, actions } = test;
  await tab.locator('#choose').click();
  if (test.waitForLoad)
    await tab.waitForFunction(() => typeof window.releaseLoad === 'function');
  else await tab.locator('#toggle').waitFor();
  const log = await tab.evaluate(() => window.castLog);
  assert.deepEqual(log.gestures, [true]);
  assert.equal(log.loads.length, 1);
  const [load] = log.loads;
  assert.ok(load.autoplay && load.media.contentType === entry.mime);
  assert.equal(load.media.metadata.title, entry.title);
  assert.equal(actions.filter((a) => a === 'load').length, 1);
  const paused = await local(entry);
  assert.ok(
    paused.paused &&
      paused.at > 0 &&
      Math.abs(paused.at - load.currentTime) < 0.3
  );
  await until(
    async () =>
      (await status()).phase === (test.waitForLoad ? 'loading' : 'playing'),
    'Unexpected receiver state'
  );
  const url = load.media.contentId;
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}$/.test(url));
  assert.ok(
    new URL(url).origin !== test.origin &&
      new URL(url).pathname.slice(1) !== test.hash.slice(1)
  );
  test.url = url;
}

async function verifyFile(test) {
  step = 'receiver byte ranges ' + test.entry.title;
  const { url, entry } = test;
  const bytes = await readFile(join(lab.dir, entry.file));
  const head = await request(url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-type'), entry.mime);
  assert.equal(Number(head.headers.get('content-length')), bytes.length);
  assert.equal(head.headers.get('accept-ranges'), 'bytes');
  assert.equal(head.headers.get('access-control-allow-origin'), '*');
  const segment = await request(url, { headers: { Range: 'bytes=31-511' } });
  assert.equal(segment.status, 206);
  assert.equal(
    segment.headers.get('content-range'),
    'bytes 31-511/' + bytes.length
  );
  assert.ok(
    Buffer.from(await segment.arrayBuffer()).equals(bytes.subarray(31, 512))
  );
  const whole = await request(url);
  assert.equal(whole.status, 200);
  assert.ok(Buffer.from(await whole.arrayBuffer()).equals(bytes));
  assert.equal((await request(new URL(url).origin + '/control')).status, 404);
  assert.equal((await request(url + '?other=1')).status, 404);
}

async function pauseAt(test, position) {
  step = 'TV pause and seek';
  const { tab, status } = test;
  await button(tab, 'Pause').click();
  const seek = tab.getByRole('slider');
  await seek.press('Home');
  for (let n = 0; n < position; n++) await seek.press('ArrowRight');
  await until(async () => {
    const s = await status();
    return s.phase === 'paused' && s.position === position;
  }, 'Receiver seek was not acknowledged');
  await panel()
    .getByText('0:0' + position, { exact: true })
    .waitFor();
}

async function ended(test, position) {
  const { status, tab, context, url, entry } = test;
  const result = await until(
    async () => {
      const s = await status();
      return s.phase === 'ended' && s;
    },
    'Transfer is still live',
    7000
  );
  assert.equal(result.reason, 'stopped');
  if (!tab.isClosed())
    await tab.waitForFunction(() => window.castLog.stops === 1);
  await panel().waitFor({ state: 'hidden' });
  if (position !== undefined) {
    assert.equal(result.position, position);
    await until(async () => {
      const player = await local(entry);
      return player.paused && Math.abs(player.at - position) < 0.25;
    }, 'No paused return to PC');
  }
  step = 'revoked media ' + entry.title;
  const denied = await request(url, { headers: { Range: 'bytes=0-15' } }).then(
    (r) => [404, 410].includes(r.status),
    (e) =>
      ['ECONNREFUSED', 'ECONNRESET', 'UND_ERR_SOCKET'].includes(e.cause?.code)
  );
  assert.ok(denied);
  assert.equal((await invoke('nearby_status', { network: true })).live, null);
  await context.close();
}

async function run() {
  await setup();
  await play(movie);
  await cancelBeforeSelection(await open(movie), false);
  console.log('OK chooser closed without pausing the player or sharing a file');
  await cancelBeforeSelection(await open(movie), true);
  console.log('OK Windows stop also dismisses a pending receiver choice');
  const first = await open(movie);
  await select(first);
  await verifyFile(first);
  await pauseAt(first, 2);
  step = 'stop from Windows';
  await button(panel(), 'Arrêter la diffusion').click();
  await ended(first, 2);
  console.log(
    'OK Windows video, explicit receiver choice, GET, Range and stop from PC'
  );

  const loading = await open(movie, true);
  await select(loading);
  step = 'PC stop while receiver LOAD is pending';
  assert.equal((await request(loading.url, { method: 'HEAD' })).status, 200);
  await button(panel(), 'Arrêter la diffusion').click();
  await loading.tab.waitForFunction(() => window.castLog.stops === 1);
  await loading.tab.evaluate(() => window.releaseLoad());
  await ended(loading, 2);
  assert.equal(loading.actions.includes('progress'), false);
  console.log('OK pending receiver load cancelled without late playback');

  await app.keyboard.press('Escape');
  await play(song);
  const second = await open(song);
  await select(second);
  await verifyFile(second);
  await pauseAt(second, 6);
  step = 'closing the sender tab';
  await closeTab(second.tab);
  await ended(second, 6);
  console.log(
    'OK mpv, audio transfer, sender tab closed and paused return to PC'
  );

  const third = await open(song);
  await select(third);
  await pauseAt(third, 9);
  await app.keyboard.press('Escape');
  await panel().waitFor({ state: 'hidden' });
  await play(next);
  step = 'local title change';
  await ended(third);
  const current = await local(next);
  assert.ok(!current.paused && current.at < 8);
  assert.equal(errors, 0);
  console.log(
    'OK title change, all grants revoked, no general sharing or external requests'
  );
}

try {
  await run();
} catch (error) {
  // Playwright exceptions can contain complete navigation URLs. Only report
  // the named test stage and a source location, never a raw error or log.
  const line = error?.stack?.match(/windows-cast\.mjs:\d+:\d+/)?.[0] ?? '';
  console.error('Windows Cast failed at', step, line);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {
    process.exitCode = 1;
  });
  await lab?.dispose().catch(() => {
    console.error('Windows lab cleanup failed');
    process.exitCode = 1;
  });
}
