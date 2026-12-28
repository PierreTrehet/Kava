// Exercises the desktop transfer screens on the synthetic browser catalog only.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';

const site = await preview({
  configFile: false,
  build: { outDir: process.env.KAVA_TEST_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 0, strictPort: false }
});
const origin = 'http://127.0.0.1:' + site.httpServer.address().port;
const dir = 'output/playwright/intake';
await mkdir(dir, { recursive: true });
const load = async (file) =>
  JSON.parse(
    await readFile(
      new URL('../src/locales/' + file + '.json', import.meta.url),
      'utf8'
    )
  );
const l = await load('fr'),
  m = await load('intake/fr');
const failures = [];
let browser, page, step;
const feed = 'https://feeds.kava.invalid/podcast.xml';
let response = 'one',
  requests = 0;
const xml = (count) =>
  '<rss version="2.0"><channel><title>Une émission</title>' +
  Array.from(
    { length: count },
    (_, i) =>
      '<item><title>Épisode ' +
      (i + 1) +
      '</title><guid>episode_' +
      i +
      '</guid><enclosure url="https://feeds.kava.invalid/' +
      (i + 1) +
      '.mp3" type="audio/mpeg"/></item>'
  ).join('') +
  '</channel></rss>';
const dialog = () => page.getByRole('dialog');
const btn = (name, root = dialog()) =>
  root.getByRole('button', { name, exact: true });
const click = (name, area) => btn(name, area).click();
const field = (name, area = dialog()) => area.getByLabel(name, { exact: true });
const closed = async () => dialog().waitFor({ state: 'hidden' });
const close = async () => {
  await page.keyboard.press('Escape');
  await closed();
};
const shot = async (name) =>
  page.screenshot({
    path: dir + '/acceptance-' + name + '.png',
    animations: 'disabled'
  });
const count = () => page.getByRole('article').count();
const entry = () => page.locator('input[type=url]').first();
const start = async (name) => {
  if (page) await page.close();
  step = name;
  page = await browser.newPage({
    viewport: { width: 1240, height: 810 },
    locale: 'fr-FR',
    reducedMotion: 'reduce'
  });
  page.setDefaultTimeout(4800);
  page.on('pageerror', (e) => failures.push([step, e.message]));
  page.on('console', (e) => {
    if (['warning', 'error'].includes(e.type()))
      failures.push([step, e.text().slice(0, 240)]);
  });
  await page.route('**/*', (route) => {
    const next = new URL(route.request().url());
    if (next.origin === origin) return route.continue();
    if (next.href === feed) {
      requests++;
      return route.fulfill({
        status: 200,
        contentType: 'application/rss+xml',
        headers: { 'Access-Control-Allow-Origin': origin },
        body:
          response === 'invalid' ? '<feed/>' : xml(response === 'one' ? 1 : 5)
      });
    }
    failures.push(['external', next.host]);
    return route.abort();
  });
  await page.goto(origin, { waitUntil: 'networkidle' });
  await page.getByRole('article', { name: 'Deep Focus Cut' }).waitFor();
};
async function mixed() {
  await start('06 mixed destinations');
  const original = await count();
  await entry().fill('https://example.org/atelier-06');
  await click(l.downloads.page.mode.expert);
  const audio = dialog()
    .locator('.expert-list[data-kind=audio]')
    .getByRole('checkbox')
    .first();
  const video = dialog()
    .locator('.expert-list[data-kind=progressive]')
    .getByRole('checkbox')
    .first();
  await audio.check();
  await field(m.folderTarget).selectOption({ label: 'Tropical' });
  await video.check();
  const destinations = dialog().locator('.delivery-destinations select');
  assert.equal(
    await destinations.count(),
    3,
    'Mixed expert selection must expose a playlist and two distinct folders'
  );
  const audioFolder = field(m.folderTarget + ' · ' + l.common.labels.audio);
  const videoFolder = field(m.folderTarget + ' · ' + l.common.labels.video);
  assert.equal(await audioFolder.inputValue(), 'folder-audio-tropical');
  assert.equal(await videoFolder.inputValue(), '');
  await videoFolder.selectOption({ label: 'Live Sets' });
  await field(m.playlist).selectOption({ label: 'Studio Focus' });
  await shot('expert-mixed');
  await audio.uncheck();
  assert.equal(await field(m.folderTarget).inputValue(), 'folder-video-live');
  await audio.check();
  assert.equal(await audioFolder.inputValue(), 'folder-audio-tropical');
  assert.equal(await videoFolder.inputValue(), 'folder-video-live');
  const list = await field(m.playlist).inputValue();
  assert.ok(list);
  await close();
  assert.equal(await count(), original, 'Cancel must not submit any item');
  await entry().fill('https://example.org/atelier-06b');
  await dialog().waitFor();
  await audio.check();
  await video.check();
  await audioFolder.selectOption({ label: 'Tropical' });
  await videoFolder.selectOption({ label: 'Live Sets' });
  await field(m.playlist).selectOption(list);
  await click(l.downloads.playlist.modal.downloadSelection);
  await closed();
  await page
    .getByRole('article', { name: 'Tropical House Preview' })
    .nth(1)
    .waitFor();
  assert.equal(await count(), original + 2);
  console.log(
    '06 two media kinds, separate folders preserved, shared playlist, cancel and send'
  );
}
async function batch() {
  await start('16 text import');
  await click(l.manager.batch, page);
  const urls = Array.from(
    { length: 54 },
    (_, i) => 'https://example.org/import/' + (i + 1)
  );
  const lines = [
    ...urls,
    urls[2],
    'not-a-link https://private.invalid/?signature=dummy'
  ];
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    click(m.importTxt)
  ]);
  await chooser.setFiles({
    name: 'synthetic.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(lines.join('\r\n'))
  });
  const box = field(l.manager.links);
  await btn(l.manager.add + ' (50)').waitFor();
  assert.equal(await box.inputValue(), lines.join('\n'));
  await click(m.checkLinks);
  await dialog()
    .getByText(
      m.analysisCount.replace('{{done}}', '50').replace('{{remaining}}', '4')
    )
    .waitFor();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    click(m.exportErrors)
  ]);
  const report = await readFile(await download.path(), 'utf8');
  assert.ok(
    report.includes(l.panels.duplicate) && report.includes(l.panels.invalid)
  );
  assert.doesNotMatch(report, /https?:|private|dummy|signature/);
  await click(l.manager.add + ' (50)');
  await btn(l.manager.add + ' (4)').waitFor();
  assert.equal(await box.inputValue(), lines.slice(50).join('\n'));
  await shot('remaining');
  await click(l.panels.cleanup);
  assert.equal(await box.inputValue(), urls.slice(50).join('\n'));
  await click(l.manager.add + ' (4)');
  await closed();
  console.log(
    '16 import 54 valid rows plus two issues; review 50 then 4; local report contains no URL'
  );
}
async function feeds() {
  await start('15 RSS refresh');
  const before = await count();
  await click(m.subscriptions, page);
  await field(m.feedUrl).fill(feed);
  await click(m.follow);
  const items = dialog().locator('.tools-list .k-line');
  await items.first().waitFor();
  for (let i = 0; i < 3; i++) {
    await click(m.refresh);
    await dialog().locator('fieldset:enabled').first().waitFor();
    assert.equal(await items.count(), 1);
  }
  assert.equal(requests, 4);
  response = 'invalid';
  await click(m.refresh);
  await dialog().getByText(m.noEpisodes, { exact: true }).waitFor();
  assert.equal(await items.count(), 1);
  await close();
  assert.equal(await count(), before);
  await click(m.subscriptions, page);
  await dialog().locator('summary').click();
  await field(m.newEpisodes).selectOption('2');
  response = 'five';
  await click(m.refresh);
  await items.nth(4).waitFor();
  await dialog().locator('fieldset:enabled').first().waitFor();
  assert.equal(await items.filter({ hasText: m.sent }).count(), 2);
  await click(m.refresh);
  await dialog().locator('fieldset:enabled').first().waitFor();
  assert.equal(
    await items.filter({ hasText: m.sent }).count(),
    2,
    'a repeated refresh cannot submit more episodes'
  );
  await shot('feed');
  await close();
  assert.equal(await count(), before + 2);
  console.log(
    '15 three repeated refreshes, empty feed, optional automatic cap, already known episodes'
  );
}
async function collection() {
  await start('14 refresh linked collection');
  const before = await count();
  const url = 'https://www.youtube.com/playlist?list=PLKava';
  await entry().fill(url);
  await btn(m.addLinks).waitFor();
  const rows = dialog().getByRole('checkbox');
  assert.equal(await rows.count(), 4);
  await dialog()
    .locator('.remote-options select')
    .first()
    .selectOption('audio');
  await rows.nth(2).uncheck();
  await rows.nth(3).uncheck();
  await click(m.addLinks);
  await closed();
  const first = await page.evaluate(
    () => JSON.parse(localStorage.getItem('kava.collections'))['youtube:PLKava']
  );
  assert.equal(first.order.length, 2);
  await entry().fill(url);
  await btn(m.selectNew).waitFor();
  await dialog()
    .locator('.remote-options select')
    .first()
    .selectOption('audio');
  await click(m.selectNew);
  assert.deepEqual(
    await rows.evaluateAll((elements) => elements.map((el) => el.checked)),
    [false, false, true, true]
  );
  await shot('collection');
  await close();
  assert.equal(await count(), before);
  console.log(
    '14 repeated collection compares saved and new entries without launching a transfer'
  );
}
async function retry() {
  await start('11 retry quality');
  const before = await count();
  await page
    .getByRole('article', { name: 'Deep Focus Cut' })
    .locator('.transfer-title')
    .click();
  await click(m.retryQuality);
  await btn(m.createProfile).waitFor();
  const selected = dialog().locator('.standard-options [aria-pressed=true]');
  assert.match(
    await selected.innerText(),
    /MP4/,
    'A failed video must not default to audio'
  );
  await close();
  assert.equal(await count(), before);
  console.log(
    '11 retry a video without immediately launching or changing its type'
  );
}
try {
  browser = await chromium.launch({
    channel:
      process.env.KAVA_BROWSER ||
      (process.platform === 'win32' ? 'msedge' : undefined),
    headless: true,
    args: ['--mute-audio']
  });
  for (const scenario of [mixed, batch, feeds, retry, collection])
    if (
      !process.env.KAVA_TRANSFER_SCENARIO ||
      process.env.KAVA_TRANSFER_SCENARIO === scenario.name
    )
      await scenario();
  assert.deepEqual(failures, []);
} catch (error) {
  console.error('FAIL', step, JSON.stringify(failures));
  if (page && !page.isClosed()) {
    console.error(
      (
        await (
          (await dialog().count()) ? dialog().last() : page.locator('body')
        ).ariaSnapshot()
      ).slice(0, 2300)
    );
    await shot('failure');
  }
  throw error;
} finally {
  await browser?.close();
  await site.close();
}
