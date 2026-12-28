// Local browser fixtures only. Exercise the same dialog used after a drop.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';

const folder = 'output/playwright';
await mkdir(folder, { recursive: true });
const server = await preview({
  configFile: false,
  build: { outDir: process.env.KAVA_TEST_DIST || 'dist' },
  preview: { host: '127.0.0.1', port: 0, strictPort: false }
});
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const browser = await chromium.launch({
  headless: true,
  args: ['--mute-audio'],
  channel:
    process.env.KAVA_BROWSER ||
    (process.platform === 'win32' ? 'msedge' : undefined)
});
const page = await browser.newPage({
  locale: 'fr-FR',
  viewport: { width: 1100, height: 740 }
});
const errors = [];
page.setDefaultTimeout(6000);
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (['error', 'warning'].includes(m.type()))
    errors.push(m.text().slice(0, 240));
});
await page.route('**/*', (r) =>
  new URL(r.request().url()).origin === origin ? r.continue() : r.abort()
);
const find = (name, root = page) =>
  root.getByRole('button', { name, exact: true });
const pick = page.locator('.conversion-picker');
const batch = page.locator('.conversion-batch');
const shot = (name) =>
  page.screenshot({
    path: folder + '/conversion-batch-' + name + '.png',
    animations: 'disabled'
  });
async function open() {
  await find('Convertir un lot').click();
  await find('Tout sélectionner', pick).click();
  await pick
    .getByRole('status')
    .filter({ hasText: /4 sur 4/ })
    .waitFor();
  await find('Profils et taille cible (4)', pick).click();
  await find('Convertir (4)', batch).waitFor();
  await batch
    .getByRole('status')
    .filter({ hasText: /4 sur 4/ })
    .waitFor();
}
try {
  await page.goto(origin + '/#library', { waitUntil: 'networkidle' });
  await find('Conversions', page.locator('aside.kava-rail')).click();
  await open();
  assert.equal(await batch.locator('.batch-row').count(), 4);
  await batch
    .getByRole('checkbox', { name: 'Taille maximale par fichier' })
    .check();
  const size = batch.getByLabel('Taille en Mo');
  assert.equal(await size.inputValue(), '100');
  await size.fill('0,2');
  await batch
    .getByText(/trop petite/i)
    .first()
    .waitFor();
  assert.ok(await find('Convertir (0)', batch).isDisabled());
  await size.fill('120');
  await find('Audio seul', batch).click();
  await batch
    .getByRole('checkbox', { name: 'Taille maximale par fichier' })
    .check();
  await size.fill('80');
  await batch.locator('details summary').click();
  await batch
    .getByRole('combobox', { name: 'Débit audio' })
    .selectOption('128');
  await batch.getByLabel('Nom du profil').fill('Podcasts');
  await find('Enregistrer', batch).click();
  assert.ok(
    (
      await page.evaluate(() =>
        JSON.parse(localStorage.getItem('kava.conversionProfiles.v1'))
      )
    ).some((p) => p.name === 'Podcasts' && p.audioBitrate === 128)
  );
  await shot('profile');
  await find('Annuler', batch).click();
  assert.equal(await page.locator('.k-job').count(), 0);
  await open();
  await batch
    .getByRole('combobox', { name: 'Profils enregistrés' })
    .selectOption({ label: 'Podcasts' });
  assert.equal(await size.inputValue(), '80');
  for (const [width, height] of [
    [1440, 900],
    [900, 660],
    [650, 480]
  ]) {
    await page.setViewportSize({ width, height });
    await shot(String(width));
    assert.ok(
      await batch.evaluate((el) => el.scrollWidth <= el.clientWidth + 2)
    );
  }
  await find('Convertir (4)', batch).click();
  await batch.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    () => document.querySelectorAll('.k-job').length === 4
  );
  assert.equal(
    await page.locator('.k-job').filter({ hasText: 'MP3' }).count(),
    4
  );
  assert.deepEqual(errors, []);
  console.log(
    'Conversion profiles, limits, cancellation and four independent jobs passed.'
  );
} catch (error) {
  await shot('failed');
  console.error(errors);
  throw error;
} finally {
  await browser.close();
  await server.close();
}
