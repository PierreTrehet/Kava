// Load the actual ZIP in an isolated Chromium profile. No real panel action
// until chrome-smoke has redirected Native Messaging to its test endpoint.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync
} from 'node:fs';
import { join, resolve, relative, basename } from 'node:path';
import { chromium } from 'playwright';

const cwd = process.cwd();
const read = (path) => readFileSync(path, 'utf8');
const sha = (path) =>
  createHash('sha256').update(readFileSync(path)).digest('hex');
const manifest = JSON.parse(read('chrome/manifest.json'));
const zip = resolve(
  'target/chrome-bundle/Kava-Chrome-' + manifest.version + '.zip'
);
const expected = [
  ...read('src-tauri/src/chrome/setup.rs').matchAll(
    /include_bytes!\("\.\.\/\.\.\/\.\.\/(chrome\/[^"]+)"\)/g
  )
].map((m) => m[1]);
assert.ok(
  expected.includes('chrome/manifest.json') &&
    expected.includes('chrome/worker.js')
);
const extra = [
  'docs/chrome.md',
  'scripts/connect-chrome.ps1',
  'LICENSE',
  'INSTALLATION.txt'
];
const root = resolve('target/chrome-package-qa');
execFileSync('git', ['check-ignore', '-q', join(root, 'probe')], {
  cwd,
  windowsHide: true
});
mkdirSync(root, { recursive: true });
assert.equal(realpathSync(root), root);
const dir = mkdtempSync(join(root, 'suite-'));
const output = join(dir, 'unpacked');
const runPS = (command) =>
  execFileSync(
    'pwsh.exe',
    ['-NoProfile', '-NonInteractive', '-Command', command],
    {
      cwd,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 25000,
      env: { ...process.env, KAVA_ZIP: zip, KAVA_UNPACKED: output }
    }
  );
let browser;
try {
  const entries = JSON.parse(
    runPS(
      "$ErrorActionPreference='Stop'; $zip=[IO.Compression.ZipFile]::OpenRead($env:KAVA_ZIP); try { ConvertTo-Json -InputObject @($zip.Entries.FullName) -Compress } finally { $zip.Dispose() }"
    )
  );
  assert.deepEqual(
    entries.sort(),
    [...expected, ...extra].sort(),
    'Keep the manual installation kit separate from chrome/'
  );
  runPS(
    "$ErrorActionPreference='Stop'; [IO.Compression.ZipFile]::ExtractToDirectory($env:KAVA_ZIP,$env:KAVA_UNPACKED)"
  );
  for (const file of entries)
    assert.equal(
      sha(join(output, file)),
      sha(file === 'INSTALLATION.txt' ? 'docs/installation-chrome.txt' : file),
      file
    );
  const extension = join(output, 'chrome');
  browser = await chromium.launchPersistentContext(join(dir, 'profile'), {
    channel: 'chromium',
    headless: true,
    args: [
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension
    ]
  });
  const worker =
    browser.serviceWorkers()[0] ||
    (await browser.waitForEvent('serviceworker', { timeout: 12000 }));
  const status = await worker.evaluate(async () => {
    const m = chrome.runtime.getManifest();
    const access = await chrome.permissions.getAll();
    return {
      id: chrome.runtime.id,
      version: m.version,
      origins: access.origins ?? [],
      panel: m.side_panel.default_path,
      menu: chrome.contextMenus.onClicked.hasListeners(),
      click: chrome.action.onClicked.hasListeners()
    };
  });
  assert.deepEqual(status, {
    id: 'lggmppheocpgaofkknaoaaioiegmpgcn',
    version: manifest.version,
    origins: [],
    panel: 'panel.html',
    menu: true,
    click: true
  });
  await browser.close();
  browser = undefined;
  console.log(
    'PASS ZIP',
    manifest.version,
    expected.length,
    'embedded files + installation kit · Chromium loaded the unmodified extension, expected ID, no site preauthorized'
  );
  const replay = (script, ...args) =>
    execFileSync(process.execPath, ['scripts/' + script + '.mjs', ...args], {
      cwd,
      windowsHide: true,
      timeout: 480000,
      stdio: 'inherit',
      env: { ...process.env, KAVA_TEST_CHROME_PACKAGE: output }
    });
  if (!process.argv.includes('--package-only')) {
    replay('chrome-connector');
    replay('chrome-app');
    replay('chrome-smoke');
    replay('chrome-smoke', '--native-isolated');
  }
} finally {
  await browser?.close();
  if (
    relative(root, realpathSync(dir)) === basename(dir) &&
    /^suite-[A-Za-z0-9_-]+$/.test(basename(dir))
  )
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 8,
      retryDelay: 250
    });
}
