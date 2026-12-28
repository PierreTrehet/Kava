// Browser-mode regression tests. No desktop profile, real transfers or OS file operations.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { checkSettings } from './settings-ui.mjs';

const dir = 'output/playwright';
await mkdir(dir, { recursive: true });
const server = await preview({
  configFile: false,
  preview: { host: '127.0.0.1', port: 0, strictPort: false }
});
const url = 'http://127.0.0.1:' + server.httpServer.address().port;
let browser;
let page;
const errors = [];
const role = (type, name, root = page) =>
  root.getByRole(type, { name, exact: true });
const button = (name, root) => role('button', name, root);
const click = (name, root) => button(name, root).click();
const shot = async (name) => {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: dir + '/' + name + '.png',
    animations: 'disabled'
  });
};
const expectWidth = async () => {
  const overflow = await page.evaluate(() =>
    [...document.querySelectorAll('main,body,main section')]
      .filter(
        (node) =>
          node.offsetWidth &&
          !node.closest('[inert]') &&
          node.scrollWidth > node.clientWidth + 2
      )
      .map((node) => [node.tagName, node.scrollWidth, node.clientWidth])
  );
  assert.deepEqual(overflow, []);
};
const ready = async (selector, state = 'visible') =>
  selector.waitFor({ state });
const dialog = () => page.getByRole('dialog');
const search = () => page.getByRole('searchbox');
const track = (name) => role('group', name);
const nav = (name) => click(name, page.locator('aside nav').first());

try {
  browser = await chromium.launch({
    channel:
      process.env.KAVA_BROWSER ||
      (process.platform === 'win32' ? 'msedge' : undefined),
    headless: true,
    args: ['--mute-audio']
  });
  page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    locale: 'fr-FR'
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type()))
      errors.push(message.text().slice(0, 360));
  });
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === url) return route.continue();
    errors.push('Unexpected remote request');
    return route.abort();
  });
  await page.goto(url, { waitUntil: 'networkidle' });
  await ready(role('article', 'Deep Focus Cut'));
  await shot('downloads');
  await click('Plateformes compatibles');
  await ready(dialog().getByRole('button', { name: /X \(Twitter\)/ }));
  const platform = dialog().getByRole('searchbox');
  const tab = (state) =>
    dialog().locator('.platform-metrics button[data-status="' + state + '"]');
  const count = async (state) =>
    Number((await tab(state).locator('strong').innerText()).replace(/\D/g, ''));
  assert.equal(await dialog().locator('.platform-picks button').count(), 12);
  assert.ok((await count('all')) > 1000);
  assert.equal(
    await count('all'),
    (await count('watch')) + (await count('down')) + (await count('supported'))
  );
  await tab('watch').click();
  await ready(
    dialog().locator('.service-list').getByText('Instagram', { exact: true })
  );
  await shot('platforms-watch');
  await tab('down').click();
  await ready(
    dialog().locator('.service-list .platform-badge[data-status=down]').first()
  );
  assert.equal(
    await dialog()
      .locator('.service-list .platform-badge:not([data-status=down])')
      .count(),
    0
  );
  await tab('supported').click();
  await ready(
    dialog()
      .locator('.service-list .platform-badge[data-status=supported]')
      .first()
  );
  const before = await dialog().getByRole('listitem').count();
  await dialog().locator('.service-next').click();
  assert.ok((await dialog().getByRole('listitem').count()) > before);
  await platform.fill('https://open.spotify.com/track/example');
  await ready(dialog().getByText(/contenus protégés/));
  assert.equal(await dialog().locator('.service-row').count(), 0);
  await platform.fill('https://www.instagram.com/example/');
  await ready(
    dialog().locator('.platform-action .platform-signal[data-status=down]')
  );
  await ready(button('Analyser ce lien', dialog()));
  assert.equal(await count('all'), 1);
  assert.equal(await count('watch'), 1);
  await platform.fill('https://www.instagram.com/p/C6uUxusvGfe/');
  await ready(
    dialog().locator('.platform-action .platform-signal[data-status=supported]')
  );
  assert.equal(
    await dialog()
      .getByText(/risque d’échouer/)
      .count(),
    0
  );
  assert.equal(await tab('all').getAttribute('aria-pressed'), 'true');
  await platform.fill('https://x.com/USGSVolcanoes/status/1600252502217211904');
  await ready(
    dialog()
      .getByRole('listitem')
      .first()
      .getByText('X (Twitter)', { exact: true })
  );
  await platform.fill('instagram');
  await ready(
    dialog().getByText('Temporairement indisponible', { exact: true }).first()
  );
  await click('Effacer la recherche', dialog());
  await ready(dialog().getByRole('button', { name: /X \(Twitter\)/ }));
  await shot('platforms');
  await click('Fermer', dialog());
  await page.waitForFunction(
    () =>
      document.activeElement?.textContent?.trim() === 'Plateformes compatibles'
  );
  console.log(
    'OK platform filters, counts, types, recent incidents and keyboard focus'
  );
  await expectWidth();

  await page.getByRole('button', { name: /^Erreurs\s*1$/ }).click();
  await ready(page.getByText('Vérifie ta connexion, puis réessaie.').first());
  assert.equal(await page.getByRole('article').count(), 1);
  await ready(page.getByText('Erreur', { exact: true }).last());

  await click('Deep Focus Cut', role('article', 'Deep Focus Cut'));
  await ready(dialog());
  await ready(dialog().getByText('Vérifie ta connexion, puis réessaie.'));
  assert.equal(await dialog().getByText('Terminé', { exact: true }).count(), 0);
  await shot('download-error');
  await click('Vérifier les outils', dialog());
  await ready(button('Rechercher une mise à jour'));
  await page.waitForFunction(() => document.activeElement?.id === 'system');
  await nav('Transferts');
  await click('Réessayer les échecs');
  await ready(button('Réessayer les échecs'), 'hidden');
  await click('Tout mettre en pause');
  await ready(button('Tout mettre en pause'), 'hidden');
  await click('Tout reprendre');
  await ready(button('Tout reprendre'), 'hidden');
  await page.keyboard.press('Control+f');
  await page.keyboard.type('Sea Mirror');
  await ready(role('article', 'Deep Focus Cut'), 'hidden');

  await click('Plus d’actions', role('article', 'Sea Mirror'));
  await ready(role('menuitem', 'Annuler'));
  assert.equal(await dialog().count(), 0);
  await page.keyboard.press('End');
  assert.equal(
    await page.evaluate(() => document.activeElement?.textContent),
    'Annuler'
  );
  await page.keyboard.press('Escape');
  await ready(page.getByRole('menu'), 'hidden');
  assert.equal(
    await page.evaluate(() =>
      document.activeElement?.getAttribute('aria-label')
    ),
    'Plus d’actions'
  );
  await click('Plus d’actions', role('article', 'Sea Mirror'));
  await role('menuitem', 'Annuler').click();
  await ready(button('Reprendre', role('article', 'Sea Mirror')));
  await click('Sea Mirror', role('article', 'Sea Mirror'));
  await ready(button('Reprendre', dialog()));
  await click('Fermer', dialog());
  await ready(button('Reprendre', role('article', 'Sea Mirror')));
  await search().fill('');
  const finished = role('article', 'Paradise Sunset');

  await click('Plus d’actions', finished);
  await ready(role('menuitem', 'Associer à un dossier'));
  await ready(role('menuitem', 'Retirer des transferts'));
  assert.equal(await dialog().count(), 0);
  await role('menuitem', 'Associer à une playlist').click();
  await click('Créer une playlist…', dialog());
  await dialog().getByRole('textbox').fill('Set du matin');
  await click('Créer', dialog());
  await ready(dialog().getByRole('button', { name: /Set du matin/ }));
  await click('Confirmer', dialog());
  await ready(dialog(), 'hidden');
  await ready(finished.getByText(/Tropical Escape · Set du matin/));
  await click('Nettoyer les terminés');
  await ready(role('article', 'Paradise Sunset'), 'hidden');
  console.log(
    'OK queue, independent errors, grouped pause / resume, cancellation and cleanup'
  );

  const input = page.locator('input[type="url"]');
  const radio =
    'https://www.youtube.com/watch?v=b1M7sm3fKR4&list=RDb1M7sm3fKR4&start_radio=1';
  await input.fill(radio);

  await ready(button('Télécharger en MP3', dialog()));
  assert.equal(
    await dialog()
      .getByRole('button', { name: /^MP3/ })
      .getAttribute('aria-pressed'),
    'true'
  );
  await shot('standard');
  await click('Mode expert', dialog());
  await ready(dialog());
  await ready(button('Tout sélectionner', dialog()));
  await shot('expert');
  await page.keyboard.press('Escape');
  await click('Mode standard');

  await click('Télécharger en MP3', dialog());
  await ready(role('article', 'Tropical House Preview'));
  await click('Ajouter plusieurs liens');
  await dialog()
    .locator('textarea')
    .fill(
      [
        radio,
        'https://youtu.be/b1M7sm3fKR4',
        'file:///not-media',
        'https://example.org/song',
        'https://example.org/song#player',
        'https://example.org/video'
      ].join('\n')
    );
  await ready(dialog().getByText(/2\s*\/\s*50/));
  await shot('batch');
  const textArea = dialog().locator('textarea');
  const originalBatch = await textArea.inputValue();
  await dialog()
    .getByRole('button', { name: /Lien invalide/ })
    .click();
  assert.equal(
    await textArea.evaluate((el) =>
      el.value.slice(el.selectionStart, el.selectionEnd)
    ),
    'file:///not-media'
  );
  await click('Retirer les lignes ignorées', dialog());
  assert.equal((await textArea.inputValue()).split('\n').length, 2);
  await click('Annuler le nettoyage', dialog());
  assert.equal(await textArea.inputValue(), originalBatch);
  await click('Ajouter aux transferts (2)', dialog());
  await ready(button('Exporter les erreurs sans URL', dialog()));
  await page.waitForFunction(
    () => document.querySelector('#batch-links')?.value.split('\n').length === 4
  );
  assert.ok((await textArea.inputValue()).includes('file:///not-media'));
  await click('Fermer', dialog());
  await ready(role('article', 'https://example.org/song'));
  assert.equal(await page.getByRole('article').count(), 6);
  console.log('OK MP3, expert dialog and batch with URL deduplication');

  await nav('Bibliothèque');
  await ready(track('Paradise Sunset'));
  await ready(track('Ocean Breeze'));

  assert.equal(
    await button('Vue mosaïque').getAttribute('aria-pressed'),
    'true'
  );
  await click('Vue liste');
  await ready(track('Paradise Sunset'));
  assert(
    (await track('Paradise Sunset').textContent()).includes('Set du matin')
  );
  console.log(
    'OK quick playlist creation from Downloads retained in Library after clearing completed jobs'
  );
  const ocean = track('Ocean Breeze');
  assert.equal(await button('Vue liste').getAttribute('aria-pressed'), 'true');

  await ready(
    track('Paradise Sunset').getByRole('img', { name: 'Paradise Sunset' })
  );
  assert.equal(
    await page.locator('main [aria-current=true][data-media-id]').count(),
    0
  );
  await click('Vue mosaïque');
  await ready(ocean);
  await click('Sélectionner');
  const check = ocean.getByRole('checkbox');
  const visual = await check.boundingBox();
  assert.equal(visual.width, 18);
  await page.mouse.click(visual.x - 5, visual.y + 7);
  assert.equal(await check.getAttribute('aria-checked'), 'true');
  await track('Paradise Sunset').locator('.media-cover').click();
  await ready(page.getByText('2 éléments sélectionnés'));
  await click('Fermer', page.locator('.media-selection'));
  await click('Plus d’actions', ocean);
  await role('menuitem', 'Ajouter à la file de lecture').click();
  await click('Plus d’actions', track('Paradise Sunset'));
  await role('menuitem', 'Lire ensuite').click();

  await click('File de lecture');
  const rows = dialog().locator('.k-queue-item');
  await ready(rows.nth(1).locator('.k-grip'));
  assert.equal(await button('Monter', dialog()).count(), 0);
  assert.equal(await button('Descendre', dialog()).count(), 0);
  const titlesInQueue = () =>
    rows.locator('.k-queue-track strong').allTextContents();
  const initialOrder = await titlesInQueue();
  assert.equal(initialOrder.length, 2);
  await rows.first().locator('.k-grip').dragTo(rows.last());
  assert.deepEqual(await titlesInQueue(), initialOrder.slice().reverse());
  await rows.first().locator('.k-queue-track').press('Alt+ArrowDown');
  assert.deepEqual(await titlesInQueue(), initialOrder);
  await rows.last().locator('.k-queue-track').press('Alt+ArrowUp');
  assert.deepEqual(await titlesInQueue(), initialOrder.slice().reverse());
  await rows.last().locator('.k-grip').dragTo(rows.first());
  assert.deepEqual(await titlesInQueue(), initialOrder);
  await shot('grid');
  await button('Retirer de la file de lecture').first().click();
  await ready(button('Retirer de la file de lecture'));
  await page.setViewportSize({ width: 900, height: 660 });

  await ready(dialog());
  assert(await rows.first().locator('.k-grip').isVisible());
  await shot('queue-small');
  await click('Retirer de la file de lecture', dialog());
  await ready(dialog().getByText('Aucun morceau à suivre'));
  await click('Masquer le volet de lecture');
  await ready(dialog(), 'hidden');
  await page.setViewportSize({ width: 1440, height: 900 });
  await click('Vue liste');
  assert.equal(await button('Vue liste').getAttribute('aria-pressed'), 'true');
  console.log('OK grid, play next, queue order, removal, compact player panel');
  await click('Ajouter aux favoris', ocean);
  await nav('Favoris');
  await ready(track('Paradise Sunset'), 'hidden');
  await nav('Bibliothèque');
  await ready(track('Paradise Sunset'));
  await page.keyboard.press('Control+f');
  await page.keyboard.type('ocean');
  await ready(track('Paradise Sunset'), 'hidden');
  assert.equal(await search().inputValue(), 'ocean');
  await nav('Réglages');

  await click('Transferts', page.locator('main nav'));
  await click('4', page.locator('#parallel-downloads'));
  await click('Vidéo', page.locator('#preferred-format'));
  await nav('Bibliothèque');
  assert.equal(await search().inputValue(), 'ocean');
  await click('Effacer la recherche');
  await ready(track('Paradise Sunset'));
  await role('combobox', 'Trier par').selectOption('length');
  await ready(page.locator('main [role=group][tabindex]').first());
  assert.equal(
    await page
      .locator('main [role=group][tabindex]')
      .first()
      .getAttribute('aria-label'),
    'Tropical House Live Set'
  );
  await click('Vue compacte');
  await click('Filtres et gestion');
  await click('Titres similaires');
  await dialog()
    .getByRole('button', { name: /^Appliquer/ })
    .click();
  await ready(
    page.getByText('Aucun résultat avec ces filtres', { exact: true }).last()
  );
  await button('Réinitialiser').first().click();
  await click('Vue liste');
  await ocean.getByRole('checkbox').click();
  await click('Tout sélectionner');
  await ready(page.getByText('4 éléments sélectionnés'));
  await button('Associer à un dossier').first().click();
  await ready(dialog());
  assert(await button('Continuer', dialog()).isDisabled());
  await click('Dossier par défaut', dialog());
  await shot('select-folder');
  await click('Continuer', dialog());
  assert.equal(await dialog().getByRole('listitem').count(), 4);
  await ready(
    dialog().getByText('Les fichiers seront déplacés sur le disque.', {
      exact: false
    })
  );
  await ready(
    dialog().getByText('C:\\Users\\Public\\Music\\Kava', { exact: true })
  );
  await ready(
    dialog().getByText('C:\\Users\\Public\\Videos\\Kava', { exact: true })
  );
  assert(await button('Déplacer', dialog()).isEnabled());
  await shot('confirm-move');
  await click('Annuler', dialog());
  await ready(dialog(), 'hidden');
  console.log(
    'OK mixed selection and explicit destinations before moving, cancel preserved'
  );

  await page
    .getByRole('button', { name: 'Supprimer de la bibliothèque', exact: true })
    .first()
    .click();
  await ready(dialog());
  assert.equal(await dialog().getByRole('listitem').count(), 4);
  await shot('confirm-recycle');
  await click('Annuler', dialog());
  await ready(dialog(), 'hidden');
  await click('Fermer', page.locator('main'));
  await ready(track('Ocean Breeze'));
  await ocean.getByRole('checkbox').click();
  await page
    .locator('[data-sonner-toast]')
    .last()
    .waitFor({ state: 'detached', timeout: 7000 });
  await shot('library');
  await expectWidth();
  await page.setViewportSize({ width: 1024, height: 660 });
  await shot('library-small');
  await click('Plus d’actions', ocean);
  await role('menuitem', 'Convertir le média').click();
  const editor = role('region', 'Convertir un média');
  await ready(editor);
  const bitrate = editor.getByRole('combobox', { name: /Débit audio/ });
  await bitrate.selectOption('192');
  await editor.getByRole('checkbox', { name: /Écraser/ }).check();
  await click('Changer de média', editor);
  const pick = dialog();
  const chooseFilter = (name, value) =>
    role('combobox', name, pick).selectOption(value);
  const pickSearch = pick.getByRole('searchbox');
  await ready(pickSearch);
  await chooseFilter('Playlist', 'playlist-tropics');
  await chooseFilter('Dossier', 'folder-audio-tropical');
  await chooseFilter('Source', 'youtube');
  await click('Audio', pick);
  await pickSearch.fill('Oceán sunny');
  await ready(pick.getByRole('button', { name: /Ocean Breeze/ }));
  await ready(pick.getByRole('button', { name: /Paradise Sunset/ }), 'hidden');
  assert.equal(await pick.locator('.k-pick-file').count(), 1);
  await shot('conversion-picker-filtered');
  await pickSearch.fill('No match');
  await ready(pick.getByText('Aucun résultat avec ces filtres'));
  await click('Réinitialiser', pick);
  assert.equal(await pickSearch.inputValue(), '');
  assert.equal(await role('combobox', 'Source', pick).inputValue(), '');
  await click('Vidéo', pick);
  await chooseFilter('Playlist', '__none');
  await chooseFilter('Dossier', 'folder-video-live');
  const src = role('combobox', 'Source', pick);
  await src.click();
  assert(await src.evaluate((el) => el.matches(':open')));
  await page.keyboard.press('Escape');
  await ready(pick);
  assert(!(await src.evaluate((el) => el.matches(':open'))));
  await pick.getByRole('button', { name: /Tropical House Live Set/ }).click();
  const advanced = editor
    .locator('summary')
    .filter({ hasText: 'Réglages avancés' });
  await advanced.click();
  await ready(editor.getByRole('spinbutton', { name: /Qualité CRF/ }));
  assert.equal(
    await editor.getByRole('checkbox', { name: /Écraser/ }).isChecked(),
    false
  );
  const height = editor.getByRole('combobox', { name: /Définition/ });
  assert.equal(await height.locator('option[value="1080"]').count(), 0);
  await height.click();
  assert.equal(
    await height.evaluate((el) => getComputedStyle(el).appearance),
    'base-select'
  );
  await page.keyboard.press('Escape');
  await ready(editor);
  await height.selectOption('720');
  await shot('conversion-video');
  await click('Copie rapide', editor);
  assert.equal(await editor.getByRole('spinbutton').count(), 0);
  assert.equal(
    await editor.getByRole('checkbox', { name: /Normalisation/ }).count(),
    0
  );
  assert.equal(
    await button('MKV', editor).getAttribute('aria-pressed'),
    'true'
  );
  await ready(editor.getByRole('checkbox', { name: /Copier les sous-titres/ }));
  await click('Extraire l’audio', editor);
  const trackMenu = role('combobox', 'Piste audio', editor);
  assert.equal(await trackMenu.inputValue(), '1');
  await trackMenu.selectOption('2');
  assert.equal(
    await editor
      .getByRole('checkbox', { name: /Copier les sous-titres/ })
      .count(),
    0
  );
  assert.match(
    await role('textbox', 'Destination', editor).inputValue(),
    /Music/
  );
  await shot('conversion-audio-stream');
  await click('Annuler', editor);
  await ready(ocean);
  await click('Plus d’actions', ocean);
  await role('menuitem', 'Convertir le média').click();
  await click('FLAC', editor);
  assert.equal(await bitrate.count(), 0);
  await editor
    .getByLabel('Destination', { exact: true })
    .fill('D:\\Médias\\Conversions\\');
  await editor.locator('summary').filter({ hasText: 'Nom du fichier' }).click();
  await editor
    .getByLabel('Nom du fichier', { exact: true })
    .fill('%(title)s.%(ext)s');
  await ready(
    editor.getByText('D:\\Médias\\Conversions\\Ocean Breeze.flac', {
      exact: true
    })
  );
  await shot('conversion');
  await click('Convertir', editor);
  await ready(editor, 'hidden');
  await ready(page.getByText(/^En file 0\s*%$/));
  await ready(
    page.locator('.k-job').getByText('Ocean Breeze.flac', { exact: true })
  );
  await shot('conversions');
  await click('Annuler', page.locator('main'));
  await ready(page.getByText('Annulé', { exact: true }).first());
  await nav('Bibliothèque');
  await nav('Conversions');
  await ready(page.getByText('Annulé', { exact: true }).first());
  await click('Retirer de l’historique');
  await ready(page.getByText('Aucune conversion active.', { exact: true }));
  await nav('Bibliothèque');
  await ready(ocean);
  console.log(
    'OK audio/video editor, source change, remux, output preview, queue, cancel and clear history'
  );
  await expectWidth();
  await page.setViewportSize({ width: 1440, height: 900 });
  const audio = page.locator('audio');
  await audio.evaluate((el) => {
    el.defaultPlaybackRate = 0.25;
    el.playbackRate = 0.25;
  });
  await click('Lire', ocean);
  await page.waitForFunction(
    () => document.querySelector('audio').currentTime > 0.15
  );
  await click('Mettre en pause', ocean);
  await page.waitForFunction(() => document.querySelector('audio').paused);
  const pausedAt = await audio.evaluate((el) => el.currentTime);
  assert(pausedAt > 0.1);
  assert.equal(
    await page.evaluate(() => navigator.mediaSession?.metadata?.title),
    'Ocean Breeze'
  );
  await click('File de lecture');
  await click('Lire', dialog());
  await page.waitForFunction(() => !document.querySelector('audio').paused);
  await click('Mettre en pause', dialog());
  await page.waitForFunction(() => document.querySelector('audio').paused);
  await click('Masquer le volet de lecture');
  const mini = role('group', 'Mini-lecteur');
  const originalAudio = await audio.elementHandle();
  await ready(dialog(), 'hidden');
  await page.setViewportSize({ width: 510, height: 620 });
  await ready(button('Quitter le mini-lecteur', mini));
  await page.setViewportSize({ width: 1440, height: 900 });
  await ready(mini, 'hidden');
  await click('Activer le mini-lecteur');
  await ready(button('Restaurer la fenêtre', mini));
  await ready(ocean);
  const box = () => mini.boundingBox();
  const first = await box();
  assert.equal(first.width, 468);
  assert.equal(first.height, 82);
  assert.equal(await page.locator('body.kava-mini-player').count(), 0);
  assert.equal(await audio.count(), 1);
  assert.ok(
    await originalAudio.evaluate((el) => el === document.querySelector('audio'))
  );
  await shot('mini-audio');
  // Drag from the metadata, then resize from each edge. A control click must never drag.
  const dragMini = async (x, y, dx, dy) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    await page.mouse.up();
  };
  await dragMini(first.x + 104, first.y + 23, -220, -170);
  const moved = await box();
  assert.equal(moved.x, first.x - 220);
  assert.equal(moved.y, first.y - 170);
  await dragMini(moved.x + 4, moved.y + 26, -80, 15);
  const wider = await box();
  assert.equal(wider.width, moved.width + 80);
  assert.equal(wider.x + wider.width, moved.x + moved.width);
  assert.equal(wider.height, moved.height);
  await dragMini(wider.x + wider.width - 4, wider.y + 24, -330, -30);
  const narrow = await box();
  assert.equal(narrow.width, 292);
  assert.equal(narrow.x, wider.x);
  await shot('mini-narrow');
  await click('Lire', mini);
  assert.deepEqual(await box(), narrow);
  await page.waitForFunction(
    (at) =>
      !document.querySelector('audio').paused &&
      document.querySelector('audio').currentTime > at,
    pausedAt
  );
  await page.setViewportSize({ width: 420, height: 530 });
  await page.waitForFunction(() => {
    const rect = document
      .querySelector('.k-player-mini')
      ?.getBoundingClientRect();
    return (
      rect &&
      rect.right <= window.innerWidth &&
      rect.bottom <= window.innerHeight
    );
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await click('Restaurer la fenêtre', mini);
  assert.ok(
    await originalAudio.evaluate((el) => el === document.querySelector('audio'))
  );
  await originalAudio.dispose();
  await ready(ocean);
  await click('Mettre en pause', ocean);
  assert((await audio.evaluate((el) => el.currentTime)) > pausedAt);
  const at = await audio.evaluate((el) => el.currentTime);
  await click('Lire', ocean);
  await page.waitForFunction(() => !document.querySelector('audio').paused);
  assert((await audio.evaluate((el) => el.currentTime)) >= at);
  await click('Mettre en pause', ocean);
  console.log(
    'OK HTML audio, media session, resume from library, playback persists through mini mode'
  );
  console.log(
    'OK library, favorites, sorting, filters, selection, cancel recycle, mini player'
  );

  await nav('Réglages');

  await click('Transferts', page.locator('main nav'));
  assert.equal(
    await button('4', page.locator('#parallel-downloads')).getAttribute(
      'aria-pressed'
    ),
    'true'
  );
  await shot('settings');
  await click('Langue');
  await ready(role('radio', 'Français'));
  assert.equal(await page.getByRole('radio').count(), 10);
  await shot('language');
  await click('Système et diagnostics');
  await ready(button('Rechercher une mise à jour'));
  await click('Rechercher une mise à jour');
  await shot('system');
  await nav('Transferts');
  await input.fill('https://example.org/new');

  await ready(button('Télécharger en MP4', dialog()));
  await click('Fermer', dialog());
  await input.fill('');
  await nav('Réglages');
  await click('Transferts', page.locator('main nav'));
  await click('MP3', page.locator('#preferred-format'));
  await nav('Transferts');
  await page.setViewportSize({ width: 1024, height: 660 });
  await shot('downloads-small');
  await expectWidth();
  await page.setViewportSize({ width: 1440, height: 900 });
  await click('Ajouter plusieurs liens');
  const batch = Array.from(
    { length: 54 },
    (_, i) => 'https://example.org/file-' + i
  );
  await dialog().locator('textarea').fill(batch.join('\n'));

  await click('Ajouter aux transferts (50)', dialog());
  await ready(button('Ajouter aux transferts (4)', dialog()));
  assert.equal(
    await dialog().locator('textarea').inputValue(),
    batch.slice(50).join('\n')
  );
  await click('Ajouter aux transferts (4)', dialog());
  await ready(page.locator('main [data-virtuoso-scroller]').first());
  assert.ok((await page.getByRole('article').count()) < 56);
  await search().fill('file-49');
  await ready(role('article', 'https://example.org/file-49'));
  await search().fill('');
  console.log(
    'OK settings navigation, preferred format, large queue and virtualized search'
  );
  await input.fill('https://www.youtube.com/playlist?list=PLKava');
  await ready(button('Télécharger la sélection', dialog()));
  const tracks = dialog().getByRole('checkbox');
  assert.equal(await tracks.count(), 4);
  await click('Tout désélectionner', dialog());
  assert.ok(await button('Télécharger la sélection', dialog()).isDisabled());
  await tracks.nth(0).check();
  await tracks.nth(2).check();
  await dialog()
    .getByRole('combobox', { name: /Format/ })
    .selectOption('video');
  await dialog()
    .getByRole('combobox', { name: /Qualité/ })
    .selectOption('medium');
  await shot('playlist-download');
  await click('Télécharger la sélection', dialog());
  await ready(dialog(), 'hidden');
  await search().fill('Kava Sessions');
  const group = role('article', 'Kava Sessions');
  await ready(group.getByText(/0\/2 éléments/));
  await ready(group.getByText(/MP4/));
  console.log(
    'OK remote playlist with empty formats, subset selection and MP4 target'
  );
  await nav('Bibliothèque');
  const sidebar = page.locator('aside.kava-rail');
  const edge = sidebar.getByRole('separator');
  const original = (await sidebar.boundingBox()).width;
  const start = await edge.boundingBox();
  const handle = start.x + start.width / 2;
  await page.mouse.move(handle, 160);
  await page.mouse.down();
  await page.mouse.move(handle + 54, 160, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction(
    (w) =>
      Math.abs(document.querySelector('aside.kava-rail').clientWidth - w) <= 1,
    original + 54
  );
  await expectWidth();
  await shot('sidebar-resize');
  await edge.press('ArrowLeft');
  await page.waitForFunction(
    (w) =>
      Math.abs(document.querySelector('aside.kava-rail').clientWidth - w) <= 1,
    original + 42
  );
  await page.reload({ waitUntil: 'networkidle' });
  await ready(edge);
  assert.ok(Math.abs((await sidebar.boundingBox()).width - original - 42) <= 1);
  await edge.dblclick();
  await page.waitForFunction(
    (w) =>
      Math.abs(document.querySelector('aside.kava-rail').clientWidth - w) <= 1,
    original
  );
  console.log('OK sidebar drag, keyboard, persistence and double-click reset');
  await page.keyboard.press('Control+b');
  await ready(button('Déployer le panneau de navigation', sidebar));
  await page.reload({ waitUntil: 'networkidle' });
  await ready(button('Déployer le panneau de navigation', sidebar));
  await click('Dossiers', sidebar);
  await click('Créer un dossier', dialog());
  const folderName = dialog().locator('#folder-name');
  const folderPath = dialog().locator('#folder-path');
  await folderName.fill('NUL');
  assert.ok(await button('Créer un dossier', dialog()).isDisabled());
  await folderName.fill('Pistes');
  await folderPath.fill('D:\\Test');
  await click('Audio', dialog());
  await ready(dialog().getByText('D:\\Test\\Pistes', { exact: true }));
  await shot('folder-create');
  await click('Créer un dossier', dialog());
  await ready(dialog(), 'hidden');
  await click('Dossiers', sidebar);
  await click('Gérer les dossiers', dialog());
  await click('Modifier le dossier', role('group', 'Pistes'));
  assert.equal(await folderPath.inputValue(), 'D:\\Test\\Pistes');
  await folderName.fill('Musique hors ligne');
  await shot('folder-edit');
  await click('Enregistrer', dialog());
  const renamed = role('group', 'Musique hors ligne');
  await ready(renamed.getByText('D:\\Test\\Pistes', { exact: true }));
  await click('Retirer le dossier de Kava', renamed);
  await shot('folder-remove');
  await click('Annuler', dialog());
  await ready(renamed);
  await click('Retirer le dossier de Kava', renamed);
  await click('Retirer le dossier de Kava', dialog());
  await ready(renamed, 'hidden');
  await click('Déployer le panneau de navigation', sidebar);
  await ready(button('Réduire le panneau de navigation', sidebar));
  console.log(
    'OK saved navigation state, narrow folder menu, invalid name, create, rename preserving path, cancel and detach'
  );
  await checkSettings(page, shot);
  assert.deepEqual(errors, []);
} catch (error) {
  if (page) {
    await shot('ui-test-failure').catch(() => undefined);
    console.error((await page.locator('body').innerText()).slice(0, 760));
    console.error(errors);
  }
  throw error;
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
