// Windows UI exercised against the isolated browser-mode catalog. Every request
// must stay inside the local Vite test server, including artwork and RSS.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';

const dir = 'output/playwright';
await mkdir(dir, { recursive: true });
const site = await preview({
  configFile: false,
  preview: { host: '127.0.0.1', port: 0, strictPort: false }
});
const origin = 'http://127.0.0.1:' + site.httpServer.address().port;
let browser, page;
const errors = [];
const body = () => page.getByRole('dialog').last();
const button = (text, area = body()) =>
  area.getByRole('button', { name: text, exact: typeof text === 'string' });
const click = (text, area) => button(text, area).click();
const field = (label, area = body()) => area.getByLabel(label, { exact: true });
const tab = (text) => click(text, body().getByRole('navigation'));
const wait = async (locator) => locator.first().waitFor({ state: 'visible' });
const shot = async (name) => {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: dir + '/eco-' + name + '.png',
    animations: 'disabled'
  });
};
const close = async () => {
  // Updating an edit can hide its action before all affected views have
  // reloaded. A busy dialog deliberately ignores Escape during that interval.
  const dialog = await body()
    .and(page.locator(':not([aria-busy="true"])'))
    .elementHandle();
  await page.keyboard.press('Escape');
  await page.waitForFunction((element) => !element.isConnected, dialog);
  await dialog.dispose();
};
const dialogFits = async () => {
  const overflow = await page.evaluate(() =>
    [...document.querySelectorAll('.k-panel.modal,.desk-content,.desk-body')]
      .filter((n) => n.scrollWidth > n.clientWidth + 3)
      .map((n) => [n.className, n.clientWidth, n.scrollWidth])
  );
  assert.deepEqual(overflow, []);
};
const download = async (label) => {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    click(label)
  ]);
  return readFile(await file.path(), 'utf8');
};
const upload = async (label, name, content) => {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    click(label)
  ]);
  await chooser.setFiles({
    name,
    mimeType: 'text/plain',
    buffer: Buffer.from(content, 'utf8')
  });
};
try {
  browser = await chromium.launch({
    channel:
      process.env.KAVA_BROWSER ||
      (process.platform === 'win32' ? 'msedge' : undefined),
    args: ['--mute-audio'],
    headless: true
  });
  page = await browser.newPage({
    viewport: { width: 1380, height: 880 },
    locale: 'fr-FR'
  });
  page.setDefaultTimeout(4900);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (['warning', 'error'].includes(m.type()))
      errors.push(m.text().slice(0, 350));
  });
  await page.route('**/*', (r) => {
    const next = new URL(r.request().url());
    if (next.origin === origin) return r.continue();
    errors.push('Unexpected remote ' + next.host);
    return r.abort();
  });
  await page.goto(origin, { waitUntil: 'networkidle' });
  await wait(page.getByRole('article', { name: 'Deep Focus Cut' }));
  const originalCount = await page.getByRole('article').count();
  await page
    .locator('input[type=url]')
    .first()
    .fill('https://example.org/atelier');
  await wait(button('Ajouter à la bibliothèque'));
  await shot('save-link');
  await click('Ajouter à la bibliothèque');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(
    await page.getByRole('article').count(),
    originalCount,
    'adding a link must not enqueue a job'
  );
  await click('Ordre et horaires', page);
  await wait(body().getByText(/Transférer seulement/));
  await shot('schedule');
  await close();
  await page.keyboard.press('Control+k');
  await wait(body().getByRole('searchbox'));
  await body().getByRole('searchbox').fill('tropical house preview');
  await wait(button('Gérer · Tropical House Preview'));
  await click('Gérer · Tropical House Preview');
  await wait(button('Conserver hors connexion'));
  await click('Corriger');
  await field('Titre').fill('Océan du matin');
  await field('Artiste').fill('Étoiles');
  await field('Album').fill('Été à Québec');
  await field('Disque').fill('2');
  await field('Piste').fill('5');
  await field('Étiquettes').fill('Cours, À revoir');
  await field('Participations').fill('Guitare');
  await click('Aperçu des corrections');
  await shot('corrections');
  const visibleAboveParent = await page.evaluate(() => {
    const panels = document.querySelectorAll('.k-panel');
    const shades = document.querySelectorAll('.k-shade');
    return (
      panels.length === 2 &&
      shades.length === 2 &&
      Number(getComputedStyle(shades[1]).zIndex) >=
        Number(getComputedStyle(panels[0]).zIndex)
    );
  });
  assert.ok(
    visibleAboveParent,
    'the overlay for a nested dialog must dim its parent'
  );
  await click('Appliquer les corrections');
  await wait(button(/Annuler la dernière correction/));
  await click('Playlists');
  await body()
    .getByRole('checkbox', { name: /Studio Focus/ })
    .check();
  await body()
    .getByRole('checkbox', { name: /Tropical Escape/ })
    .check();
  await click('Enregistrer les classements');
  await click('Fiche');
  await wait(
    body().getByText(
      /Tropical Escape · Studio Focus|Studio Focus · Tropical Escape/
    )
  );
  await click('Marquer terminé');
  await wait(button('Repartir du début'));
  await click('Repartir du début');
  assert.equal(
    await button('Supprimer la fiche…').count(),
    1,
    'a link can also be removed via global search'
  );
  await click('Supprimer la fiche…');
  await wait(button(/Supprimer les fiches/));
  assert.equal(await body().locator('#trash-cancel:focus').count(), 1);
  assert.equal(
    await button(/Mettre à la Corbeille/).count(),
    0,
    'a link has no file'
  );
  await click('Annuler');
  await wait(button('Supprimer la fiche…'));
  await shot('media-card');
  await close();
  await body().getByRole('searchbox').fill('ocean matin');
  await wait(button('Gérer · Océan du matin'));
  await shot('global');
  console.log(
    'OK link without transfer, metadata preview, two lists, reset, global search without accents'
  );
  await tab('Artistes et albums');
  await click(/Étoiles/);
  await wait(body().getByText(/Disque 2 · Piste 5/));
  await click('Albums');
  await click(/Été à Québec/);
  await wait(button('Gérer · Océan du matin'));
  await shot('album');
  await tab('Mes sélections');
  await click('Cours');
  await click('À revoir');
  await field('Disponibilité').selectOption('link');
  await field('Nom de la sélection').fill('Réviser');
  await click('Enregistrer cette vue');
  await wait(button('Mettre à jour'));
  await body().getByText('Gérer les étiquettes', { exact: false }).click();
  await field('Étiquette à modifier').selectOption('Cours');
  await field('Nouveau nom de l’étiquette').fill('Tutoriels');
  await click('Renommer');
  await click('Renommer', body().getByRole('alert'));
  await wait(button('Tutoriels'));
  assert.equal(await button('Tutoriels').getAttribute('aria-pressed'), 'true');
  await wait(button('Gérer · Océan du matin'));
  await shot('smart-list');
  // Undoing a global tag change must also restore the filter of a saved view.
  await click('Gérer · Océan du matin');
  await click('Corriger');
  await click(/Annuler la dernière correction/);
  await button(/Annuler la dernière correction/).waitFor({ state: 'hidden' });
  const tagsSaved = () =>
    page.evaluate(
      () => JSON.parse(localStorage.getItem('kava.desk.v1')).views[0].rule.tags
    );
  assert.deepEqual(await tagsSaved(), ['Cours', 'À revoir']);
  await close();
  await wait(button('Cours'));
  assert.equal(await button('Cours').getAttribute('aria-pressed'), 'true');
  await wait(button('Gérer · Océan du matin'));
  if (!(await field('Étiquette à modifier').isVisible()))
    await body().getByText('Gérer les étiquettes', { exact: false }).click();
  await field('Étiquette à modifier').selectOption('Cours');
  await field('Nouveau nom de l’étiquette').fill('Tutoriels');
  await click('Renommer');
  await click('Renommer', body().getByRole('alert'));
  await wait(button('Tutoriels'));
  assert.deepEqual(await tagsSaved(), ['Tutoriels', 'À revoir']);
  console.log(
    'PASS global tag rename and undo preserve the saved rule and visible results'
  );
  await field('Nom de la playlist').fill('Mon instantané');
  await click('Créer une copie statique');
  await tab('Playlists');
  await field('Playlist à organiser').selectOption('playlist-tropics');
  await wait(button('Monter Ocean Breeze'));
  await button(/Déplacer Ocean Breeze/).press('Alt+ArrowUp');
  await page.waitForFunction(() =>
    document
      .querySelector('[data-rank="0"]')
      ?.textContent.includes('Ocean Breeze')
  );
  await shot('order');
  await click('Comparer');
  await field('Comparer avec').selectOption('playlist-focus');
  await wait(body().getByText(/1 en commun/));
  await wait(body().getByText(/4 titres/));
  await body()
    .getByRole('checkbox', { name: /Alterner/ })
    .check();
  await field('Nom de la playlist').fill('Quatre titres');
  await click('Créer une playlist fusionnée');
  await click('Selon la durée');
  await field('Temps disponible en minutes').fill('8');
  await wait(body().getByText(/de marge/));
  await click('Groupes');
  await field('Nom du groupe').fill('Route');
  await body()
    .getByRole('checkbox', { name: /Tropical Escape/ })
    .check();
  await click('Enregistrer le groupe');
  await wait(field('Déplacer Tropical Escape'));
  await shot('universe');
  console.log(
    'OK creator and album page, multiple labels renamed, static copy, durable reorder, merge, timed queue and groups'
  );
  await tab('Playlists');
  await click('M3U8');
  const playlist = await download('Exporter en M3U8');
  assert.ok(
    playlist.includes('Ocean Breeze.mp3') && !playlist.includes('https:')
  );
  await upload(
    'Importer un fichier M3U8',
    'Hls.m3u8',
    '#EXTM3U\n#EXT-X-TARGETDURATION:10\nseg.ts'
  );
  await wait(
    body()
      .getByRole('alert')
      .getByText(/manifeste|HLS/)
      .or(body().getByText(/manifeste de diffusion/))
  );
  await upload(
    'Importer un fichier M3U8',
    'Été.m3u8',
    playlist +
      '\nOcean Breeze.mp3\nNon présent.mp3\nhttps://example.org/ignored'
  );
  await wait(
    body().getByText(
      /2 correspondances · 1 en attente · 1 doublon · 1 adresse ignorée/
    )
  );
  await click('Importer la playlist');
  await wait(button('Voir la playlist importée'));
  await tab('Mes fichiers');
  await click('Hors connexion');
  await body()
    .getByRole('checkbox', { name: /Tropical Escape/ })
    .check();
  await body()
    .getByRole('checkbox', { name: /Studio Focus/ })
    .check();
  await click('Vérifier les pistes');
  await wait(body().getByText(/3 \/ 4 titre/));
  await field('Durée en minutes').fill('1');
  await wait(body().getByText(/Budget dépassé/));
  await shot('offline');
  await tab('Sauvegardes');
  const archive = await download('Exporter la bibliothèque');
  const data = JSON.parse(archive);
  assert.ok(!/https?:|C:\\|token=/.test(archive));
  assert.ok(data.playlists.length >= 5);
  assert.equal(data.views[0].rule.tags.includes('Tutoriels'), true);
  assert.equal(
    data.playlists.find((l) => l.id === 'playlist-tropics').itemIds[0],
    'library-audio-2'
  );
  for (let n = 0; n < 2; n++) {
    await upload('Choisir une sauvegarde', 'Organisation.json', archive);
    await click('Restaurer…');
    await click('Confirmer la restauration');
    await wait(body().getByText(/Bibliothèque restaurée/));
  }
  const again = JSON.parse(await download('Exporter la bibliothèque'));
  assert.deepEqual(again.playlists, data.playlists);
  assert.deepEqual(again.views, data.views);
  await shot('archive');
  console.log(
    'OK M3U8 preview, HLS refusal, offline shared IDs, budget, two archive restorations'
  );
  await page.setViewportSize({ width: 825, height: 560 });
  await page.evaluate(() => (document.documentElement.style.fontSize = '125%'));
  for (const name of [
    'Reprendre',
    'Rechercher',
    'Playlists',
    'Mes sélections',
    'Mes fichiers',
    'Sauvegardes',
    'Artistes et albums'
  ]) {
    await tab(name);
    await dialogFits();
    if (name === 'Reprendre') await shot('resume-zoom');
  }
  await page.setViewportSize({ width: 580, height: 610 });
  await tab('Mes sélections');
  await dialogFits();
  await shot('smart-small');
  await tab('Reprendre');
  await body()
    .locator('summary')
    .filter({ hasText: 'Historique et démarrage' })
    .click();
  await field('Écran d’ouverture').selectOption('resume');
  await close();
  await page.goto(origin + '/?start=normal');
  await wait(body().getByRole('heading', { name: 'Reprendre', exact: true }));
  assert.equal(
    await page.evaluate(() =>
      [...document.querySelectorAll('audio,video')].some((v) => !v.paused)
    ),
    false
  );
  assert.deepEqual(errors, []);
  console.log(
    'OK compact and large text, resume landing and no automatic playback'
  );
  // Only the browser-mode fixtures can be removed here. Native deletion goes to
  // the Recycle Bin and is covered separately with synthetic DB tests.
  await page.evaluate(() => {
    if (window.__TAURI_INTERNALS__) throw Error('browser fixtures only');
    const id = 'library-audio-2',
      other = 'library-audio-1';
    const store = (name, data) =>
      localStorage.setItem(name, JSON.stringify(data));
    store('kava.desk.v1', {
      marks: [
        { mediaId: id, id: 'drop', time: 51, text: 'hidden note' },
        { mediaId: other, id: 'keep', time: 42, text: 'other note' }
      ],
      history: [{ id, when: 10 }],
      done: [id]
    });
    store('kava.media.positions.v1', [{ id, duration: 120, position: 30 }]);
    store('kava.preview.text-tracks', [
      { mediaId: id, key: 'a', indexed: true, cues: [] }
    ]);
    store('kava.playback.options.v1', {
      categories: { [id]: 'speech' },
      tracks: { [id]: { source: 'a' } }
    });
  });
  await page.goto(origin + '/?fixture=remove#library', {
    waitUntil: 'networkidle'
  });
  const row = page
    .locator('.media-table-row,.media-tile')
    .filter({ hasText: 'Ocean Breeze' })
    .first();
  const associate = async (name) => {
    await row.click({ button: 'right' });
    await page
      .getByRole('menuitem', { name: /^Associer à une playlist/ })
      .click();
    await button(name).click();
  };
  const verifyLists = async (tropical, studio) => {
    await row.click({ button: 'right' });
    await page
      .getByRole('menuitem', { name: 'Ajouter à des playlists', exact: true })
      .click();
    assert.equal(
      await body()
        .getByRole('checkbox', { name: /Tropical Escape/ })
        .isChecked(),
      tropical
    );
    assert.equal(
      await body()
        .getByRole('checkbox', { name: /Studio Focus/ })
        .isChecked(),
      studio
    );
    await close();
  };
  await associate(/Studio Focus/);
  assert.equal(await button('Ajouter aussi').count(), 1);
  assert.equal(
    await button('Ajouter aussi').getAttribute('aria-pressed'),
    'true'
  );
  await shot('classification');
  await click('Confirmer');
  await verifyLists(true, true);
  await associate(/Studio Focus/);
  await click('Déplacer vers');
  await click('Annuler');
  await verifyLists(true, true);
  await associate(/Studio Focus/);
  await click('Déplacer vers');
  await click('Confirmer');
  await verifyLists(false, true);
  console.log('OK additive playlist assignment, cancel and explicit move');
  const remove = async () => {
    await row.click({ button: 'right' });
    await page
      .getByRole('menuitem', { name: 'Supprimer de la bibliothèque' })
      .click();
    await wait(button('Annuler'));
  };
  await page.keyboard.press('Control+k');
  await body().getByRole('searchbox').fill('Ocean Breeze');
  await click('Gérer · Ocean Breeze');
  await click('Supprimer la fiche et le fichier…');
  await wait(button(/Mettre à la Corbeille/));
  await click('Annuler');
  await wait(button('Supprimer la fiche et le fichier…'));
  await close();
  await close();
  await remove();
  await click('Annuler');
  assert.equal(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem('kava.desk.v1')).marks.length
    ),
    2
  );
  await remove();
  await click(/Mettre à la Corbeille/);
  await row.waitFor({ state: 'detached' });
  const removed = await page.evaluate(() =>
    Object.fromEntries(
      [
        'kava.desk.v1',
        'kava.media.positions.v1',
        'kava.preview.text-tracks',
        'kava.playback.options.v1'
      ].map((key) => [key, JSON.parse(localStorage.getItem(key))])
    )
  );
  assert.deepEqual(
    removed['kava.desk.v1'].marks.map((m) => m.id),
    ['keep']
  );
  assert.equal(JSON.stringify(removed).includes('library-audio-2'), false);
  console.log(
    'OK cancel and confirmed entry deletion only remove the chosen local metadata'
  );
} catch (error) {
  if (page) {
    await shot('failure').catch(() => {});
    console.error(
      (
        await body()
          .innerText({ timeout: 500 })
          .catch(() => page.locator('body').innerText())
      ).slice(0, 1200),
      errors
    );
  }
  throw error;
} finally {
  await browser?.close();
  await new Promise((resolve) => site.httpServer.close(resolve));
}
