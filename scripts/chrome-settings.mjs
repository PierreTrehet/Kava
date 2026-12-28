// Standalone settings component, a disposable WebView substitute and a mocked
// Tauri boundary. No Windows registry operation or external link is performed.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { build } from 'vite';
import { SUPPORTED_LANGUAGE_CODES } from '../src/data/languages.ts';

const dir = process.env.KAVA_CHROME_TEST_OUTPUT || 'target/chrome-tests';
mkdirSync(dir, { recursive: true });
const labels = new Map(
  SUPPORTED_LANGUAGE_CODES.map((code) => [
    code,
    JSON.parse(readFileSync('src/locales/' + code + '.json', 'utf8')).chrome
  ])
);
for (const [code, labelsForLanguage] of labels) {
  assert.ok(
    labelsForLanguage?.link && labelsForLanguage?.test,
    'Ouvrir le connecteur et vérifier les versions en ' + code
  );
  assert.deepEqual(
    Object.keys(labelsForLanguage).sort(),
    Object.keys(labels.get('fr')).sort()
  );
}
const { output } = await build({
  cacheDir: 'target/chrome-tests/vite-cache',
  build: {
    write: false,
    copyPublicDir: false,
    emptyOutDir: false,
    rolldownOptions: { input: '/chrome-fixture.js' }
  },
  plugins: [
    {
      name: 'chrome-settings-fixture',
      resolveId(id) {
        if (id === '/chrome-fixture.js') return id;
      },
      load(id) {
        if (id === '/chrome-fixture.js')
          return [
            "import React from 'react'",
            "import {createRoot} from 'react-dom/client'",
            "import '/src/styles/tailwind.css'",
            "import '/src/styles/workspace.css'",
            "import {setAppLanguage} from '/src/lib/i18n.ts'",
            "import {ChromeConnection} from '/src/components/ChromeConnection.tsx'",
            'window.lang=setAppLanguage',
            "createRoot(document.getElementById('root')).render(React.createElement(ChromeConnection))"
          ].join('\n');
      }
    }
  ]
});
let browser;
try {
  const origin = 'https://kava.example';
  browser = await chromium.launch({ channel: 'chromium', headless: true });
  const page = await browser.newPage({
    viewport: { width: 520, height: 720 },
    reducedMotion: 'reduce'
  });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('response', (response) => {
    if (response.status() >= 400)
      console.warn(response.url(), response.status());
  });
  page.on('requestfailed', (request) =>
    console.warn(request.url(), request.failure())
  );
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/chrome-tester')
      return route.fulfill({
        contentType: 'text/html',
        body:
          output
            .filter((o) => o.fileName.endsWith('.css'))
            .map((o) => '<link rel="stylesheet" href="/' + o.fileName + '">')
            .join('') + '<div id="root"></div>'
      });
    const resource = output.find((o) => '/' + o.fileName === url.pathname);
    if (!resource) return route.abort();
    const contentType = resource.fileName.endsWith('.css')
      ? 'text/css'
      : resource.fileName.endsWith('.woff2')
        ? 'font/woff2'
        : 'text/javascript';
    return route.fulfill({
      contentType,
      body: resource.code ?? Buffer.from(resource.source)
    });
  });
  await page.goto(origin + '/chrome-tester');
  await page.evaluate(
    async (entry) => {
      window.isTauri = true;
      window.calls = [];
      window.bridgeState = 'host';
      window.__TAURI_INTERNALS__ = {
        invoke: async (name, args = {}) => {
          window.calls.push([name, args]);
          if (name === 'chrome_connect') {
            if (args.operation === 'link') window.bridgeState = 'absent';
            if (args.operation === 'unlink') window.bridgeState = 'host';
          }
          return {
            status: window.bridgeState,
            app: '0.5.0',
            supported: '1.2.0',
            extension:
              window.bridgeState === 'legacy'
                ? '1.1.1'
                : window.bridgeState === 'ready'
                  ? '1.2.0'
                  : null,
            ytDlp: '2026.12.01',
            ffmpeg: '8.0',
            ffprobe: '8.0',
            path: 'C:/Demo/Kava.exe'
          };
        }
      };
      await import(entry);
    },
    '/' + output.find((o) => o.isEntry).fileName
  );
  const fr = labels.get('fr');
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button(fr.link).waitFor();
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls.filter(([name]) => name === 'chrome_connect')
    ),
    []
  );
  await button(fr.test).click();
  await page.getByText(fr.host, { exact: true }).waitFor();
  await button(fr.link).click();
  await page.getByText(fr.absent, { exact: true }).waitFor();
  for (const status of ['offline', 'other', 'legacy', 'engine', 'ready']) {
    await page.evaluate((value) => (window.bridgeState = value), status);
    await button(fr.test).click();
    await page.getByText(fr[status], { exact: true }).waitFor();
  }
  assert.match(await page.locator('body').innerText(), /Kava.*0\.5\.0/);
  assert.match(await page.locator('body').innerText(), /1\.2\.0/);
  await button(fr.folder).click();
  await button(fr.unlink).click();
  await page.getByText(fr.confirm, { exact: true }).waitFor();
  await button(fr.cancel).click();
  assert.deepEqual(
    await page.evaluate(() =>
      window.calls
        .filter(([name]) => name === 'chrome_connect')
        .map(([, args]) => args.operation)
    ),
    ['link', 'folder']
  );
  await button(fr.unlink).click();
  await button(fr.unlink).last().click();
  await page.getByText(fr.host, { exact: true }).waitFor();
  await page.evaluate(() => (window.bridgeState = 'ready'));
  await button(fr.test).click();
  await page.getByText(fr.ready, { exact: true }).waitFor();
  for (const [code, translation] of labels) {
    await page.evaluate((lang) => window.lang(lang), code);
    await button(translation.test).waitFor();
    assert.ok(
      !(await page.evaluate(() => document.body.scrollWidth > innerWidth)),
      code
    );
    if (code === 'fr' || code === 'ar')
      await page.screenshot({ path: dir + '/reglages-' + code + '.png' });
  }
  assert.deepEqual(errors, []);
  console.log(
    'Kava Windows · Le connecteur, les états de diagnostic et les dix langues sont vérifiés avec un pont simulé.'
  );
} finally {
  await browser?.close();
}
