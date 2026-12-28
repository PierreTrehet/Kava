// Check the active player's seven panels in every language, entirely offline.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';
import {
  getLanguageDirection,
  SUPPORTED_LANGUAGE_CODES
} from '../src/data/languages.ts';

const folder = 'output/playwright/listening';
const sections = {
  marks: 'markerName',
  playback: 'balance',
  timer: 'stopPlayback',
  abClip: 'abLoop',
  captions: 'attach',
  transcription: 'transcribeHere',
  notes: 'personalNotes'
};
const codes = [
  'fr',
  ...SUPPORTED_LANGUAGE_CODES.filter((code) => code !== 'fr')
];
const labels = async (code) =>
  JSON.parse(
    await readFile(
      new URL('../src/locales/listening/' + code + '.json', import.meta.url),
      'utf8'
    )
  );

function silence() {
  const bytes = 8000 * 2 * 180;
  const data = Buffer.alloc(44 + bytes);
  data.write('RIFF');
  data.writeUInt32LE(36 + bytes, 4);
  data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24);
  data.writeUInt32LE(16000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write('data', 36);
  data.writeUInt32LE(bytes, 40);
  return data;
}

function inspect(panel, { code, expected }) {
  const issues = [];
  const dialog = panel.closest('[role=dialog]');
  const text = panel.innerText;
  if (!text.includes(expected)) issues.push('expected ' + expected);
  if (/\{\{.*\}\}|\b(?:listening|desk|manager|library)\.\w+/.test(text))
    issues.push('raw key');
  if (
    code !== 'fr' &&
    /Repères|Minuteur|Nom du repère|Catégorie du titre|Définir un passage|Transcrire sur ce PC|Aucune piste|Notes personnelles/.test(
      text
    )
  )
    issues.push('unexpected French text');
  for (const node of [
    dialog,
    ...dialog.querySelectorAll(
      'header,.listen-panel,.tools-body,.tools-tabs,.tools-box,.tools-twos,.k-wrap,button,label'
    )
  ]) {
    if (!node.clientWidth) continue;
    const name = node.className + ' ' + node.innerText.slice(0, 35);
    if (node.scrollWidth > node.clientWidth + 2) issues.push('wide ' + name);
    if (node.tagName === 'BUTTON') {
      if (!node.innerText.trim() && !node.getAttribute('aria-label'))
        issues.push('unnamed ' + name);
      if (node.offsetHeight < 32 || node.offsetWidth < 32)
        issues.push('small ' + name);
      if (node.scrollHeight > node.clientHeight + 2)
        issues.push('clipped ' + name);
    }
  }
  const active = panel.querySelector(':focus-visible');
  if (active && getComputedStyle(active).outlineStyle !== 'none') {
    const a = active.getBoundingClientRect();
    const p = panel.getBoundingClientRect();
    if (a.top < p.top + 3 || a.left < p.left + 3 || a.right > p.right - 3)
      issues.push('focus ring cut');
  }
  const rect = dialog.getBoundingClientRect();
  if (
    rect.left < -1 ||
    rect.top < -1 ||
    rect.right > innerWidth + 1 ||
    rect.bottom > innerHeight + 1
  )
    issues.push('outside viewport');
  return issues;
}

await mkdir(folder, { recursive: true });
const server = await preview({
  configFile: false,
  build: { outDir: process.env.KAVA_LISTENING_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 0 }
});
const base = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser, page;
let checked = 0;
const issues = [];
try {
  browser = await chromium.launch({
    channel:
      process.env.KAVA_BROWSER ||
      (process.platform === 'win32' ? 'msedge' : undefined),
    headless: true,
    args: ['--mute-audio']
  });
  page = await browser.newPage({
    viewport: { width: 1024, height: 700 },
    locale: 'fr-FR',
    reducedMotion: 'reduce'
  });
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => issues.push(error.message));
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== base) return route.abort();
    if (url.pathname === '/sample-tone.wav')
      return route.fulfill({ contentType: 'audio/wav', body: silence() });
    return route.continue();
  });
  const dialog = page.getByRole('dialog');
  const panel = dialog.locator('.listen-panel');
  const button = (root, name) =>
    root.getByRole('button', { name, exact: true });
  await page.goto(base + '/#settings', { waitUntil: 'networkidle' });
  await button(page, 'Langue').click();
  await page.keyboard.press('Control+k');
  await dialog.getByRole('searchbox').fill('Paradise Sunset');
  await button(dialog, 'Lire · Paradise Sunset').first().press('Enter');
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    () => document.querySelector('audio')?.currentTime > 0
  );
  for (const code of codes) {
    const l = await labels(code);
    await page.locator('input[name=language][value="' + code + '"]').check();
    await page.waitForFunction(
      ([code, dir]) =>
        document.documentElement.lang === code && document.dir === dir,
      [code, getLanguageDirection(code)]
    );
    const seek = page.locator('.k-player-timeline .listen-seek');
    const width = await seek.evaluate((el) => el.getBoundingClientRect().width);
    await seek.hover({ position: { x: width / 4, y: 8 } });
    const time = await seek.getByRole('tooltip').locator('strong').innerText();
    const parts = time.split(':').map(Number);
    const expected = getLanguageDirection(code) === 'rtl' ? 135 : 45;
    if (Math.abs(parts[0] * 60 + parts[1] - expected) > 2)
      issues.push([code, 'seek', time]);
    const quickLoop = await page.locator('.k-player .listen-ab').boundingBox();
    if (quickLoop.width < 32 || quickLoop.height < 28)
      issues.push([code, 'loop button', quickLoop]);
    for (const [width, zoom] of [
      [1024, 100],
      [1024, 125],
      [640, 125]
    ]) {
      await page.setViewportSize({ width, height: width === 640 ? 480 : 700 });
      await page.evaluate(
        (zoom) => (document.documentElement.style.fontSize = zoom + '%'),
        zoom
      );
      const launcher = button(page.locator('.k-player-track'), l.reader);
      await launcher.press('Enter');
      await dialog
        .getByRole('heading', { name: l.reader, exact: true })
        .waitFor();
      const tabs = panel.locator('.tools-tabs').first();
      assert.deepEqual(
        await tabs.locator('button').allTextContents(),
        Object.keys(sections).map((k) => l[k])
      );
      for (const [id, key] of Object.entries(sections)) {
        const tab = button(tabs, l[id]);
        await tab.press('Space');
        await tabs
          .locator('button[aria-pressed=true]')
          .filter({ hasText: l[id] })
          .waitFor();
        await page.evaluate(() => document.fonts.ready);
        const problems = await panel.evaluate(inspect, {
          code,
          expected: l[key]
        });
        checked++;
        if (problems.length) issues.push({ code, id, width, zoom, problems });
        if (
          problems.length ||
          (zoom === 100 && id === 'playback') ||
          (zoom === 125 && ['fr', 'ar', 'de'].includes(code))
        ) {
          await page.screenshot({
            path: folder + '/' + [code, id, width, zoom].join('-') + '.png',
            animations: 'disabled'
          });
        }
      }
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      if (!(await launcher.evaluate((el) => document.activeElement === el)))
        issues.push([code, 'focus', zoom]);
      await page.evaluate(() =>
        document.documentElement.style.removeProperty('font-size')
      );
    }
    await page.setViewportSize({ width: 1024, height: 700 });
    console.log(code + ' checked');
  }
  console.log(checked + ' views · ' + issues.length + ' problems');
  for (const issue of issues) console.error(JSON.stringify(issue));
  assert.equal(issues.length, 0);
} catch (error) {
  await page?.screenshot({ path: folder + '/failure.png' }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await server.close();
}
