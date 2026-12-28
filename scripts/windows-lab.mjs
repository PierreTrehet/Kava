// A separate, silent debug process with an empty database and an isolated
// WebView2 data directory. Never attach to an existing instance or browser.
import { spawn, execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import {
  mkdtemp,
  writeFile,
  mkdir,
  readFile,
  rm,
  realpath
} from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve, join, relative, basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const app = resolve(
  'src-tauri/target/debug/',
  process.env.KAVA_READER_LAB === '1'
    ? 'kava-reader-test.exe'
    : process.env.KAVA_AUDIO_LAB === '1'
      ? 'kava-audio-test.exe'
      : process.env.KAVA_CONVERSION_LAB === '1'
        ? 'kava-conversion-test.exe'
        : 'kava.exe'
);
const tools = resolve('src-tauri/resources/bin/win-x64');
const temp = resolve('target/windows-tests');
export async function until(check, message, timeout = 20000) {
  const end = Date.now() + timeout;
  let issue;
  while (Date.now() < end) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      issue = error;
    }
    await delay(150);
  }
  throw new Error(message + (issue ? ' · ' + String(issue) : ''));
}

async function safeExecutable() {
  assert.equal(process.platform, 'win32', 'Windows required');
  assert.equal(await realpath(app), app);
  const token = 'KAVA_ISOLATED_UI_TEST';
  let previous = '';
  for await (const chunk of createReadStream(app, { highWaterMark: 1048576 })) {
    const data = previous + chunk.toString('latin1');
    if (data.includes(token)) return;
    previous = data.slice(-token.length);
  }
  throw new Error(
    'Run cargo build --manifest-path src-tauri/Cargo.toml. A dedicated debug executable is required.'
  );
}
export function generate(dir, args) {
  return execFileSync(
    join(tools, 'ffmpeg.exe'),
    ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args],
    { cwd: dir, windowsHide: true, timeout: 60000 }
  );
}
export async function samples(dir) {
  const root = join(dir, 'synthetic');
  await mkdir(root);
  generate(root, [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=20:duration=24',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=520:sample_rate=44100:duration=24',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-threads',
    '2',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '80',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    'sample.mp4'
  ]);
  generate(root, ['-i', 'sample.mp4', '-vn', '-c:a', 'copy', 'sample.m4a']);
  generate(root, [
    '-i',
    'sample.mp4',
    '-map',
    '0:v',
    '-map',
    '0:a',
    '-c',
    'copy',
    '-f',
    'hls',
    '-hls_time',
    '4',
    '-hls_list_size',
    '0',
    '-hls_playlist_type',
    'vod',
    'sample.m3u8'
  ]);
  generate(root, [
    '-i',
    'sample.mp4',
    '-map',
    '0:v',
    '-map',
    '0:a',
    '-c',
    'copy',
    '-f',
    'dash',
    '-seg_duration',
    '4',
    'sample.mpd'
  ]);
  await writeFile(
    join(root, 'locked.m3u8'),
    '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="unused"\n#EXT-X-ENDLIST\n'
  );
  return root;
}

export async function fixtureServer(root) {
  const received = [];
  const forbidden = new Set();
  const types = {
    mp4: 'video/mp4',
    m4a: 'audio/mp4',
    m3u8: 'application/vnd.apple.mpegurl',
    ts: 'video/mp2t',
    m4s: 'video/mp4',
    mpd: 'application/dash+xml',
    vtt: 'text/vtt',
    html: 'text/html',
    xml: 'application/rss+xml'
  };
  const server = createServer(async (req, res) => {
    try {
      const name = new URL(req.url, 'http://127.0.0.1/').pathname.slice(1);
      const type = types[name.split('.').at(-1)];
      if (!/^[a-zA-Z0-9_.-]+$/.test(name) || !type) {
        res.writeHead(404).end();
        return;
      }
      const bytes = await readFile(join(root, name));
      const headers = {
        'content-type': type,
        'accept-ranges': 'bytes',
        etag: '"fixture-v1"',
        'cache-control': 'no-store'
      };
      const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
      const start = match ? Number(match[1]) : 0,
        end = match?.[2]
          ? Math.min(bytes.length - 1, Number(match[2]))
          : bytes.length - 1;
      const event = {
        name,
        method: req.method,
        clientPort: req.socket.remotePort,
        start,
        end,
        ifMatch: req.headers['if-match'],
        sent: false
      };
      received.push(event);
      if (forbidden.has(name)) {
        res.writeHead(403).end();
        return;
      }
      if (name === 'sample.mp4' && start >= 2 * 1024 * 1024) await delay(500);
      res.on('finish', () => {
        event.sent = true;
      });
      if (start > end) {
        res.writeHead(416).end();
        return;
      }
      if (match)
        headers['content-range'] =
          'bytes ' + start + '-' + end + '/' + bytes.length;
      headers['content-length'] = String(end - start + 1);
      res.writeHead(match ? 206 : 200, headers);
      if (req.method === 'HEAD') res.end();
      else res.end(bytes.subarray(start, end + 1));
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    received,
    forbidden,
    origin: 'http://127.0.0.1:' + server.address().port,
    close: () => {
      server.closeAllConnections();
      server.close();
    }
  };
}

export async function startLab() {
  await safeExecutable();
  execFileSync('git', ['check-ignore', '-q', 'target/windows-tests/probe'], {
    cwd: process.cwd(),
    windowsHide: true
  });
  await mkdir(temp, { recursive: true });
  assert.equal(await realpath(temp), temp);
  const dir = await mkdtemp(join(temp, 'session-'));
  const profile = join(dir, 'webview');
  await mkdir(profile);
  await writeFile(join(dir, '.kava-synthetic-ui'), 'offline');
  for (const sub of ['audio', 'video']) await mkdir(join(dir, sub));
  let browser,
    child,
    page,
    logs = '';
  const start = async () => {
    const probe = createServer();
    await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    const endpoint = 'http://127.0.0.1:' + port;
    child = spawn(app, [], {
      cwd: dir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        KAVA_TEST_DATA_DIR: dir,
        KAVA_CHROME_ISOLATED_BRIDGE: '1',
        KAVA_ISOLATED_UI_TEST: '1',
        WEBVIEW2_USER_DATA_FOLDER: profile,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
          '--remote-debugging-port=' +
          port +
          ' --remote-debugging-address=127.0.0.1 --mute-audio --autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows'
      }
    });
    const capture = (chunk) => {
      logs = (logs + chunk.toString()).slice(-6000);
    };
    child.stdout.on('data', capture);
    child.stderr.on('data', capture);
    await until(
      async () =>
        child.exitCode !== null ||
        child.signalCode ||
        (await fetch(endpoint + '/json/version')).ok,
      'Dedicated WebView2 instance did not start',
      30000
    );
    if (child.exitCode !== null || child.signalCode)
      throw new Error('Kava stopped before creating the window');
    browser = await chromium.connectOverCDP(endpoint, { timeout: 12000 });
    page = await until(
      () =>
        browser
          .contexts()
          .flatMap((c) => c.pages())
          .find((p) => /^https?:\/\/tauri\.localhost/.test(p.url())),
      'Missing local Kava document'
    );
    page.setDefaultTimeout(9500);
    await page.waitForFunction(
      () => window.__TAURI_INTERNALS__?.invoke && document.querySelector('main')
    );
    const paths = await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke('library_get_default_paths')
    );
    assert.ok(
      JSON.stringify(paths).replaceAll('\\\\', '\\').includes(dir),
      'Isolated catalog required'
    );
    return page;
  };
  const stop = async () => {
    if (!child) return;
    if (page)
      await page
        .evaluate(() =>
          window.__TAURI_INTERNALS__.invoke('plugin:window|close', {
            label: 'main'
          })
        )
        .catch(() => {});
    await browser?.close().catch(() => {});
    for (let i = 0; i < 20 && child.exitCode === null; i++) await delay(100);
    if (child.exitCode === null) child.kill();
    await until(
      () => child.exitCode !== null || child.signalCode,
      'Kava debug did not exit',
      8000
    );
    child = undefined;
    page = undefined;
    browser = undefined;
  };
  const dispose = async () => {
    await stop();
    if (process.env.KAVA_KEEP_LAB === '1') {
      console.log('Test data', dir);
      return;
    }
    const resolved = await realpath(dir);
    if (
      relative(temp, resolved) === basename(dir) &&
      /^session-[A-Za-z0-9_-]+$/.test(basename(dir)) &&
      (await readFile(join(dir, '.kava-synthetic-ui'), 'utf8')) === 'offline'
    )
      await rm(resolved, {
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 350
      });
  };
  return {
    start,
    stop,
    dispose,
    dir,
    get logs() {
      return logs;
    }
  };
}
