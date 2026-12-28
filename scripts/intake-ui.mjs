// Render the transfer forms with a disposable browser profile and a synthetic feed.
// Chromium must not contact any site outside this Vite instance.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';
import {
  SUPPORTED_LANGUAGE_CODES,
  getLanguageDirection
} from '../src/data/languages.ts';

const site = await preview({
  configFile: false,
  build: { outDir: process.env.KAVA_TEST_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 0, strictPort: false }
});
const base = 'http://127.0.0.1:' + site.httpServer.address().port;
const dir = 'output/playwright/intake';
await mkdir(dir, { recursive: true });
const feed = 'https://feeds.kava.invalid/episodes.rss';
const xml =
  '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Fiction Radio</title><item><guid>01</guid><title>Épisode fictif نهر</title><enclosure url="https://feeds.kava.invalid/passages.mp3" type="audio/mpeg" length="128"/></item></channel></rss>';
const resource = async (path) =>
  JSON.parse(
    await readFile(
      new URL('../src/locales/' + path + '.json', import.meta.url),
      'utf8'
    )
  );
const errors = [];
let browser, page, code, step;
async function verify(language) {
  code = language;
  page = await browser.newPage({
    viewport: { width: 940, height: 650 },
    locale: 'fr-FR',
    reducedMotion: 'reduce'
  });
  page.setDefaultTimeout(4800);
  page.on('pageerror', (e) => errors.push([code, step, e.message]));
  page.on('console', (e) => {
    if (['warning', 'error'].includes(e.type()))
      errors.push([code, step, e.text().slice(0, 210)]);
  });
  let requested = 0;
  await page.route('**/*', (route) => {
    const next = new URL(route.request().url());
    if (next.origin === base) return route.continue();
    if (next.href === feed) {
      requested++;
      return route.fulfill({
        status: 200,
        contentType: 'application/rss+xml',
        headers: { 'Access-Control-Allow-Origin': base },
        body: xml
      });
    }
    errors.push([code, 'Unexpected request', next.host]);
    return route.abort();
  });
  const l = await resource(code);
  const m = await resource('intake/' + code);
  const modal = page.getByRole('dialog');
  const button = (name, area = modal) =>
    area.getByRole('button', { name, exact: true });
  const click = (name, area) => button(name, area).click();
  const label = (name, area = modal) => area.getByLabel(name, { exact: true });
  const close = async () => {
    await page.keyboard.press('Escape');
    await modal.waitFor({ state: 'hidden' });
  };
  const inspect = async (name, area = modal) => {
    step = name;
    await area.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const issues = await area.evaluate((el, code) => {
      const issues = [];
      const text = el.innerText;
      if (
        /{{[\s\w]+}}|\b(?:intake|desk|listening|link|panels|downloads|common|manager|conversion)\.\w+/.test(
          text
        )
      )
        issues.push('raw key');
      if (
        code !== 'fr' &&
        /Choix manuel|Vérifier les liens|Transférer seulement|Choisissez|Taille inconnue|Adresse de la source|Plafond total|Dossier du fichier|Qualité mesurée|Ajouter les liens à la bibliothèque/.test(
          text
        )
      )
        issues.push('French fallback');
      const box = el.getBoundingClientRect();
      if (
        box.left < -1 ||
        box.top < -1 ||
        box.right > innerWidth + 1 ||
        box.bottom > innerHeight + 1
      )
        issues.push('outside');
      for (const n of [
        el,
        ...el.querySelectorAll(
          '.delivery-profile,.delivery-options,.delivery-destinations,.delivery-editor,.tools-box,.tools-body,.k-panel>header,.k-panel>footer,.k-line,.batch-form>.panel-actions'
        )
      ]) {
        if (n.clientWidth && n.scrollWidth > n.clientWidth + 3)
          issues.push([n.className, n.clientWidth, n.scrollWidth]);
      }
      for (const n of el.querySelectorAll(
        'button.k-icon,select,input[type=checkbox]'
      )) {
        if (
          n.clientWidth &&
          !n.closest('label') &&
          !n.hasAttribute('aria-labelledby') &&
          !n.getAttribute('aria-label') &&
          !n.labels?.length
        )
          issues.push(['missing label', n.outerHTML.slice(0, 90)]);
      }
      if (el.querySelector('[aria-live] progress,[role=status] progress'))
        issues.push('progress in live region');
      return issues;
    }, code);
    if (['fr', 'ar', 'de'].includes(code) || issues.length)
      await page.screenshot({
        path: dir + '/' + code + '-' + name + '.png',
        animations: 'disabled'
      });
    if (issues.length) errors.push([code, name, issues]);
  };

  step = 'language';
  await page.goto(base + '/#settings', { waitUntil: 'networkidle' });
  await click('Langue', page);
  await page.locator('input[name=language][value="' + code + '"]').check();
  await page.waitForFunction(
    ([id, direction]) =>
      document.documentElement.lang === id && document.dir === direction,
    [code, getLanguageDirection(code)]
  );
  await click(l.appShell.nav.downloads.label, page.locator('aside.kava-rail'));
  if (['ar', 'de', 'fr'].includes(code))
    await page.addStyleTag({
      content:
        'html{font-size:20px!important} body,.transfer-dialog,.transfer-detail{font-size:18px!important}'
    });
  step = 'report';
  await page
    .getByRole('article', { name: 'Deep Focus Cut' })
    .locator('.transfer-title')
    .click();
  await button(m.retryQuality).waitFor();
  await click(m.previewReport);
  const preview = await modal.locator('.tools-box pre').innerText();
  assert.ok(preview.includes(m.networkCause), preview);
  assert.doesNotMatch(preview, /https?:|Deep Focus|Kava Sessions|[\\/]/);
  await inspect('report');
  await close();

  step = 'subscriptions';
  await click(m.subscriptions, page);
  await label(m.feedUrl).fill(
    'https://feeds.kava.invalid/not-public?token=example'
  );
  await click(m.follow);
  await modal.getByText(m.public, { exact: true }).waitFor();
  assert.equal(requested, 0);
  await label(m.feedUrl).fill(feed);
  assert.equal(await label(m.feedType).inputValue(), 'rss');
  await click(m.follow);
  await modal.getByText('Épisode fictif نهر').waitFor();
  await modal.locator('summary').press('Enter');
  await label(m.newEpisodes).selectOption('3');
  assert.equal(await label(m.checkOften).isChecked(), false);
  await label(m.checkOften).press('Space');
  assert.equal(await label(m.checkOften).isChecked(), true);
  await label(m.newEpisodes).selectOption('0');
  assert.equal(requested, 1);
  await inspect('subscriptions');
  await click(m.unfollow);
  await click(m.removeSub);
  await modal.getByText('Épisode fictif نهر').waitFor({ state: 'hidden' });
  await close();

  step = 'batch';
  await click(l.manager.batch, page);
  const rows = ['https://example.org/first', 'https://example.org/second'];
  await label(l.manager.links).fill([...rows, rows[0], 'invalid'].join('\n'));
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    click(m.exportErrors)
  ]);
  const report = await readFile(await download.path(), 'utf8');
  assert.ok(
    report.includes(l.panels.duplicate) && report.includes(l.panels.invalid),
    report
  );
  assert.doesNotMatch(report, /example\.org/);
  await click(l.panels.cleanup);
  await click(m.checkLinks);
  await modal
    .getByText(
      m.analysisCount.replace('{{done}}', '2').replace('{{remaining}}', '0'),
      { exact: true }
    )
    .waitFor();
  await inspect('batch');
  await click(l.manager.add + ' (2)');
  await modal.waitFor({ state: 'hidden' });

  step = 'schedule';
  await click(m.schedule, page);
  const waiting = modal.locator('.tools-list .k-line');
  await waiting.nth(1).waitFor();
  const priority = await waiting.nth(1).locator('bdi').innerText();
  await waiting.nth(1).getByRole('button').nth(1).press('Enter');
  await waiting.first().getByText(priority, { exact: true }).waitFor();
  await label(m.onlyDuring).press('Space');
  await label(m.start).fill('18:40');
  await label(m.end).fill('18:40');
  await click(l.common.actions.save);
  await modal.getByText(m.sameTime).waitFor();
  await label(m.end).fill('23:59');
  await label(m.capSpeed).press('Space');
  await label(m.rate).fill('');
  assert.ok(await label(m.rate).isEnabled());
  await label(m.rate).fill('128');
  await inspect('schedule');
  await click(l.common.actions.save);
  await modal.waitFor({ state: 'hidden' });
  await click(m.schedule, page);
  assert.equal(await label(m.rate).inputValue(), '128');
  assert.equal(await waiting.first().locator('bdi').innerText(), priority);
  await close();

  step = 'profile';
  const entry = page.locator('input[type=url]').first();
  await entry.fill('https://example.org/atelier');
  await button(m.toLibrary).waitFor();
  await modal.getByText(m.linkOnly, { exact: true }).waitFor();
  await modal
    .locator('.standard-options button')
    .filter({ hasText: 'MP4' })
    .first()
    .click();
  const targetFolder = label(m.folderTarget);
  assert.equal(await targetFolder.inputValue(), '');
  if (await targetFolder.locator('selectedcontent').count())
    assert.equal(
      await targetFolder.locator('selectedcontent').innerText(),
      m.videoFolder
    );
  await targetFolder.selectOption('folder-video-live');
  await button(m.createProfile).press('Enter');
  await label(l.conversion.batch.name).fill('Cinema 4K');
  await label(m.height).fill('2160');
  await label(m.fallback).press('Space');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  assert.equal(await label(m.fallback).inputValue(), 'strict');
  await page.keyboard.press('Tab');
  assert.equal(
    await page.evaluate(() => document.activeElement.textContent.trim()),
    l.common.actions.save
  );
  await inspect('profile');
  await page.keyboard.press('Enter');
  await modal.getByText(m.profileMismatch, { exact: true }).waitFor();
  assert.ok(await modal.locator('footer .primary').isDisabled());
  await modal.locator('.standard-options button').first().click();
  await label(m.profile).selectOption({ label: 'Cinema 4K' });
  await button(m.editProfile).press('Enter');
  assert.equal(await targetFolder.inputValue(), 'folder-video-live');
  assert.equal(await label(m.height).inputValue(), '2160');
  await label(m.height).fill('720');
  await label(m.fallback).selectOption('lower');
  await modal.locator('.delivery-editor .primary').press('Enter');
  await modal.locator('.delivery-editor').waitFor({ state: 'hidden' });
  assert.equal(await targetFolder.inputValue(), 'folder-video-live');
  assert.ok(await modal.locator('footer .primary').isEnabled());
  assert.match(
    await modal.locator('.delivery-options [role=status]').innerText(),
    /720/
  );
  await label(m.profile).selectOption('');
  await modal.locator('.standard-options button').first().click();
  await button(m.createProfile).press('Enter');
  await label(l.conversion.batch.name).fill('Original');
  await modal.locator('.delivery-editor .primary').press('Enter');
  await modal.locator('.delivery-editor').waitFor({ state: 'hidden' });
  const profiles = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('kava.profiles'))
  );
  assert.equal(profiles.find((p) => p.name === 'Original').format, 'original');
  assert.equal(profiles.find((p) => p.name === 'Cinema 4K').height, 720);
  assert.equal(
    profiles.find((p) => p.name === 'Cinema 4K').folderId,
    'folder-video-live'
  );
  await label(m.profile).selectOption('');
  assert.ok(await modal.locator('footer .primary').isEnabled());
  await inspect('manual');

  step = 'expert';
  await click(l.downloads.page.mode.expert);
  const counter = modal.locator('strong[role=status][aria-atomic=true]');
  const box = modal.getByRole('checkbox').first();
  await counter.waitFor();
  const before = await counter.innerText();
  await box.press('Space');
  assert.notEqual(await counter.innerText(), before);
  await inspect('expert');
  await close();

  step = 'collection';
  await entry.fill('https://www.youtube.com/playlist?list=PLKava');
  await button(m.addLinks).waitFor();
  await counter.waitFor();
  const original = await counter.innerText();
  await modal.getByRole('checkbox').first().press('Space');
  assert.notEqual(await counter.innerText(), original);
  await inspect('collection');
  await close();
  await page.close();
  console.log(
    'OK',
    code,
    'local diagnostics, RSS, batch, schedule, profiles, keyboard selection, playlist'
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
  const codes = process.env.KAVA_INTAKE_LANGS
    ? process.env.KAVA_INTAKE_LANGS.split(',')
    : SUPPORTED_LANGUAGE_CODES;
  for (const id of codes) await verify(id);
  assert.deepEqual(errors, []);
} catch (err) {
  console.error('FAIL', code, step, JSON.stringify(errors));
  if (page && !page.isClosed()) {
    const area = page.getByRole('dialog');
    console.error(
      (
        await (
          (await area.count()) ? area.last() : page.locator('body')
        ).ariaSnapshot()
      ).slice(0, 3000)
    );
    await page.screenshot({
      path: dir + '/failure.png',
      animations: 'disabled'
    });
  }
  throw err;
} finally {
  await browser?.close();
  await site.close();
}
