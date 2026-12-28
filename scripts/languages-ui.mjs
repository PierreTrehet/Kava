// Check actual rendered names and portal layouts, not just resource parity.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';
import {
  SUPPORTED_LANGUAGE_CODES,
  getLanguageDirection
} from '../src/data/languages.ts';

const dir = 'output/playwright/lang';
await mkdir(dir, { recursive: true });
const server = await preview({
  configFile: false,
  preview: { host: '127.0.0.1', port: 0 }
});
const base = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;
const issues = [];
let count = 0;
try {
  browser = await chromium.launch({
    channel:
      process.env.KAVA_BROWSER ||
      (process.platform === 'win32' ? 'msedge' : undefined),
    headless: true,
    args: ['--mute-audio']
  });
  const page = await browser.newPage({
    viewport: { width: 1024, height: 700 },
    locale: 'fr-FR',
    reducedMotion: 'reduce'
  });
  const dialog = page.getByRole('dialog');
  const aside = page.locator('aside.kava-rail');
  const button = (name, root = page) =>
    root.getByRole('button', { name, exact: true });
  const click = (name, root) => button(name, root).click();
  const close = async () => {
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
  };
  page.setDefaultTimeout(4000);
  page.on('pageerror', (e) => issues.push(e.message));
  page.on('console', (m) => {
    if (['warning', 'error'].includes(m.type()))
      issues.push(m.text().slice(0, 170));
  });
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === base
      ? route.continue()
      : route.abort()
  );
  await page.goto(base + '/#settings', { waitUntil: 'networkidle' });
  await click('Langue');
  for (const code of [
    'fr',
    ...SUPPORTED_LANGUAGE_CODES.filter((code) => code !== 'fr')
  ]) {
    const l = JSON.parse(
      await readFile(
        new URL('../src/locales/' + code + '.json', import.meta.url),
        'utf8'
      )
    );
    const desk = JSON.parse(
      await readFile(
        new URL('../src/locales/desk/' + code + '.json', import.meta.url),
        'utf8'
      )
    );
    const inspect = async (name, root = dialog) => {
      await root.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const problems = await root.evaluate((el, code) => {
        const issues = [];
        const text = [
          el.innerText,
          ...[...el.querySelectorAll('[aria-label],[placeholder]')].flatMap(
            (n) => [n.getAttribute('aria-label'), n.getAttribute('placeholder')]
          )
        ].join(' ');
        if (
          /{{[\s\w]+}}|\b(?:intake|desk|listening|link)\.\w+|\b(?:platforms|conversion|directory|manager|workspace|transfer|panels|downloads|common|library|settings)\.\w+\.\w+/.test(
            text
          )
        )
          issues.push('raw key');
        if (
          code !== 'fr' &&
          /Sans titre|Inconnu\b|Mettre en pause|Aucune sélection|Créer un dossier|Ajouter plusieurs liens|Fichier local|Rechercher partout|Artistes et albums|Mes sélections|Mes fichiers|Sauvegardes|Nouveautés à découvrir|Toutes les sources|Chercher un nom ou un album|Historique et démarrage|Aucun titre pour le moment|Gérer ce titre|Ajouter à des playlists|Ordre de la source|Faites glisser la poignée|État de lecture|Réessayer le lien|Restaurer depuis un fichier|Ignorer les liens/.test(
            text
          )
        )
          issues.push('fr fallback');
        const elements = [
          el,
          ...el.querySelectorAll(
            '.desk-content,.desk-body,.desk-tab,.tools-tabs,.tools-box,.k-panel,.k-scroll,.picker-items,.pick-filters,.pick-tools,.k-pick-file,.convert-output,.convert-modes,.convert-grid,.convert-options,.panel-actions,.platform-picks,.k-field,.choice-cards,.transfer-live,.k-panel>header,.k-panel>footer'
          )
        ];
        for (const node of elements) {
          if (node.clientWidth && node.scrollWidth > node.clientWidth + 2)
            issues.push(
              'wide ' +
                node.className +
                ' ' +
                node.scrollWidth +
                '/' +
                node.clientWidth
            );
        }
        const r = el.getBoundingClientRect();
        if (
          r.x < -1 ||
          r.y < -1 ||
          r.right > innerWidth + 1 ||
          r.bottom > innerHeight + 1
        )
          issues.push('outside');
        return issues;
      }, code);
      count++;
      if (
        ['ar', 'fr', 'de', 'pt-BR', 'zh-Hans'].includes(code) ||
        problems.length
      )
        await page.screenshot({
          path: dir + '/' + code + '-' + name + '.png',
          animations: 'disabled'
        });
      if (problems.length) issues.push([code, name, ...problems]);
    };
    await page.locator('input[name=language][value="' + code + '"]').check();
    await page.waitForFunction(
      ([l, d]) => document.documentElement.lang === l && document.dir === d,
      [code, getLanguageDirection(code)]
    );
    await inspect('language', page.locator('.preferences-page'));
    await page.keyboard.press('Control+k');
    const navigation = dialog.getByRole('navigation', {
      name: desk.organizeLibrary
    });
    await button(l.manager.searchShort, navigation).waitFor();
    await dialog.getByRole('searchbox').waitFor();
    await inspect('desk-search');
    await dialog.getByRole('searchbox').fill('tropical house');
    const manageLabel = l.common.actions.manage + ' · Tropical House';
    const edit = dialog
      .getByRole('button', { name: new RegExp('^' + manageLabel) })
      .first();
    await edit.focus();
    await page.keyboard.press('Enter');
    const details = page.getByRole('dialog').last();
    await button(desk.edit, details).waitFor();
    await inspect('desk-item', details);
    await click(desk.edit, details);
    await inspect('desk-edit', details);
    await page.keyboard.press('Escape');
    await navigation.waitFor();
    for (const [id, label] of Object.entries({
      resume: l.manager.resume,
      people: desk.creators,
      selection: desk.selections,
      lists: l.downloads.playlistManager.title,
      storage: desk.files,
      backup: desk.backups
    })) {
      await click(label, navigation);
      await inspect('desk-' + id);
      if (id === 'lists') {
        for (const [part, name] of Object.entries({
          queue: l.manager.playQueue,
          groups: desk.groups,
          time: desk.byDuration,
          compare: desk.compare,
          exchange: 'M3U8'
        })) {
          await click(name, dialog.locator('.tools-tabs').first());
          await inspect('desk-' + part);
        }
      }
      if (id === 'storage') {
        await click(desk.offlineMode, dialog.locator('.tools-tabs').first());
        await inspect('desk-offline');
      }
    }
    await close();
    await click(l.appShell.nav.downloads.label, aside);
    await click(l.downloads.page.supportButton);
    await dialog.getByText(l.directory.featured, { exact: true }).waitFor();
    await inspect('directory');
    await dialog
      .getByRole('searchbox')
      .fill('https://www.instagram.com/example/');
    await dialog.getByText(l.directory.warning, { exact: true }).waitFor();
    await inspect('status');
    await close();
    await click(l.manager.batch);
    await dialog
      .locator('textarea')
      .fill('https://example.org/audio\nhttps://example.org/audio#t\ninvalid');
    await dialog
      .getByText(l.panels.invalid, { exact: false })
      .first()
      .waitFor();
    await inspect('batch');
    await close();
    const first = page.locator('.transfer-row').first();
    await click(l.manager.more, first);
    await inspect('menu', page.getByRole('menu'));
    await page.keyboard.press('Escape');
    await first.locator('.transfer-title').click();
    await dialog.getByText(l.transfer.details).waitFor();
    await inspect('transfer');
    await close();
    await click(l.workspace.createPlaylist, aside);
    await dialog.locator('#playlist-name').fill('Hawaiʻi');
    await inspect('playlist');
    await close();
    await click(l.library.folderManager.createSection.title, aside);
    await dialog.locator('#folder-name').fill('Mélodies');
    await inspect('folder');
    await close();
    await click(l.manager.playQueue, page.locator('.k-player'));
    await inspect('queue');
    await close();
    await click(l.manager.conversions, aside);
    await click(l.workspace.newConversion);
    await dialog.locator('.k-pick-file').first().waitFor();
    await inspect('conversion-picker');
    await dialog
      .getByRole('combobox', { name: l.manager.source, exact: true })
      .selectOption('youtube');
    await click(l.common.labels.video, dialog);
    await dialog
      .getByRole('button', { name: /Tropical House Live Set/ })
      .click();
    const editor = page.getByRole('region', {
      name: l.conversion.dialog.title,
      exact: true
    });
    await button('MP4', editor).waitFor();
    await editor
      .locator('summary')
      .filter({ hasText: l.conversion.tools.advanced })
      .click();
    await inspect('conversion-video', editor);
    await click(l.conversion.tools.extract, editor);
    await button('MP3', editor).waitFor();
    await inspect('conversion-audio', editor);
    await click(l.conversion.tools.copy, editor);
    await inspect('conversion-copy', editor);
    await click(l.common.actions.cancel, editor);
    await click(l.appShell.nav.settings.label, aside);
    await click(l.settings.sections.language, page.locator('main nav'));
    console.log('OK', code);
  }
  assert.deepEqual(issues, []);
  console.log('OK', count, 'rendered views including RTL');
} finally {
  await browser?.close();
  await server.close();
}
