// Optional companion of nearby-camera.ps1. Exercise the React controls
// in a hidden WebView2 window with a temporary database.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { generate, startLab, until } from './windows-lab.mjs';

const target = await realpath(resolve('target'));
const folder = await realpath(process.env.KAVA_NEARBY_CAMERA_LAB);
assert.equal(dirname(folder), target);
assert.match(basename(folder), /^camera-lab-[a-f0-9]{32}$/);
const path = (name) => join(folder, name);
const write = async (name, bytes) => {
  await writeFile(path(name + '.new'), bytes, { flag: 'wx' });
  await rename(path(name + '.new'), path(name));
};
async function signal(name, timeout = 120000) {
  const result = await until(
    async () => {
      if (await readFile(path('abort'), 'utf8').catch(() => ''))
        return { abort: true };
      return { reply: await readFile(path(name), 'utf8') };
    },
    'Missing ' + name,
    timeout
  );
  if (result.abort) throw new Error('Test driver stopped');
  return result.reply;
}

process.env.KAVA_NEARBY_EMULATOR = '1';
process.env.KAVA_KEEP_LAB = '0';
const lab = await startLab();
const source = join(lab.dir, 'video', 'Mire de test.mp4');
const streaming = process.env.KAVA_NEARBY_CAMERA_STREAMING === '1';
const other = join(
  lab.dir,
  'video',
  streaming ? 'Direct Wi-Fi.mp4' : 'Reste sur ce PC.mp4'
);
let stage = 'indexation locale';
try {
  for (const [i, file] of [source, other].entries()) {
    generate(lab.dir, [
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=480x270:rate=15:duration=' + (streaming ? 45 : 9 + i),
      '-an',
      '-c:v',
      'libx264',
      '-threads',
      '2',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'veryfast',
      '-movflags',
      '+faststart',
      file
    ]);
  }
  let page = await lab.start();
  const call = (cmd, args = {}) =>
    page.evaluate(
      ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
      [cmd, args]
    );
  await call('library_rescan_items');
  const status = () => call('nearby_status', { network: true });
  await until(
    async () => (await call('library_get_items')).length === 2,
    'missing fixtures'
  );
  const initial = await status();
  assert.ok(!initial.live && !initial.peers.length);
  assert.ok(
    initial.interfaces.length === 1 &&
      initial.interfaces[0].address === '127.0.0.1',
    'The UI test may only listen on loopback'
  );
  let panel = page.locator('.nearby-panel').first();
  const click = (name, root = panel) =>
    root.getByRole('button', { name, exact: true }).click();
  stage = 'ouverture des appareils';
  await page
    .locator('aside nav')
    .first()
    .getByLabel('Réglages', { exact: true })
    .click();
  await click('Mes appareils', page.locator('main'));
  const select = panel.locator('.nearby-address select');
  assert.equal(await select.inputValue(), '127.0.0.1');
  stage = 'affichage du QR';
  await click('Activer et afficher le QR');
  const qr = panel.locator('.nearby-qr');
  const png = await qr.screenshot({ scale: 'css', animations: 'disabled' });
  assert.ok((await status()).live?.endpoint.startsWith('10.0.2.2:'));
  // Present the QR pixels displayed by WebView2. No reconstruction from the
  // invitation, no QR or comparison values in the test report.
  const frame = await page.evaluate(async (png) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    const img = new Image();
    img.src = 'data:image/png;base64,' + png;
    await img.decode();
    if (
      img.width < 150 ||
      img.width > 320 ||
      Math.abs(img.width - img.height) > 1
    )
      throw new Error('QR display size');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 1280, 720);
    ctx.drawImage(
      img,
      360 - Math.floor(img.width / 2),
      360 - Math.floor(img.height / 2)
    );
    return canvas.toDataURL('image/png').split(',')[1];
  }, png.toString('base64'));
  if (!process.argv.includes('--display-only'))
    await write('frame.png', Buffer.from(frame, 'base64'));
  console.log('OK · QR affiché dans WebView2 et rendu à la caméra.');
  if (process.argv.includes('--display-only')) {
    await click('Fermer et invalider ce QR');
    await until(
      async () => !(await status()).live?.invitation,
      'QR still active'
    );
  } else {
    stage = 'comparaison des deux codes';
    const mobile = (await signal('confirmed.txt')).trim();
    const comparison = (
      await panel.locator('.nearby-compare').innerText()
    ).replaceAll(' ', '');
    assert.ok(/^[A-F0-9]{8}$/.test(comparison) && comparison === mobile);
    await click('Même code, autoriser');
    await signal('seen', 25000);
    stage = 'sélection Windows';
    const paired = await status();
    assert.equal(paired.peers.length, 1);
    assert.equal(paired.outgoing.length, 0);
    await click('Envoyer', panel.locator('article'));
    const row = panel
      .locator('.nearby-row')
      .filter({ hasText: 'Mire de test' });
    await row.locator('input').check();
    assert.equal(await panel.locator('.nearby-row input:checked').count(), 1);
    await click('Envoyer au téléphone');
    await until(
      async () => (await status()).outgoing.length === 1,
      'Offer not placed'
    );
    await write(
      'offer',
      createHash('sha256')
        .update(await readFile(source))
        .digest('hex')
    );
    console.log('OK · code commun et envoi choisi dans Mes appareils.');
    stage = 'réception sur Android';
    await signal('received');
    const batch = await until(async () => {
      const [batch] = (await status()).outgoing;
      return batch?.confirmed && batch;
    }, 'Missing receipt');
    assert.ok(batch.confirmed === 1 && batch.count === 1);
    if (streaming) {
      stage = 'lecture sans copie sur le téléphone';
      await click('Streaming', panel.locator('.nearby-nav'));
      const all = panel.getByRole('button', {
        name: 'Toute la bibliothèque',
        exact: true
      });
      await all.waitFor();
      assert.equal(await all.getAttribute('aria-pressed'), 'true');
      await click('Autoriser le streaming');
      await panel
        .getByRole('button', { name: 'Mettre à jour le streaming' })
        .waitFor();
      assert.equal((await status()).peers[0].streaming.all, true);
      await write('stream', 'ready');
      await signal('played', 150000);
      if (process.env.KAVA_NEARBY_CAMERA_UPGRADE === '1') {
        stage = 'lien ajouté à la bibliothèque après le partage';
        assert.equal((await call('online_list')).length, 0);
        const bookmark = await call('online_save', {
          link: {
            url: 'https://developer.mozilla.org/shared-assets/videos/flower.mp4',
            title: 'Fleur du PC',
            uploader: 'Kava',
            kind: 'video'
          }
        });
        assert.equal((await call('online_list')).length, 1);
        await write('link', 'ready');
        await signal('upgraded');
        stage = 'redémarrage complet du PC de test, sans ouvrir Mes appareils';
        await lab.stop();
        page = await lab.start();
        panel = page.locator('.nearby-panel').first();
        const resumed = await until(async () => {
          const current = await status();
          return current.live && current;
        }, 'Partage Windows inactif après la réouverture');
        assert.ok(resumed.autoStart && !resumed.live.invitation);
        assert.ok(resumed.live.endpoint === paired.live.endpoint);
        assert.ok(
          resumed.peers[0].streaming.all &&
            resumed.peers[0].id === paired.peers[0].id
        );
        await write('reopened', 'ready');
        console.log(
          'OK · Kava relancé sur le PC, même association et partage rétabli sans QR.'
        );
        stage = 'lecture du lien sur Android après les deux redémarrages';
        await signal('link-played', 180000);
        assert.equal((await status()).peers[0].id, paired.peers[0].id);
        await call('library_remove_items', {
          payload: { ids: [bookmark.id], paths: {}, deleteFiles: false }
        });
        assert.equal((await call('online_list')).length, 0);
        await write('link-removed', 'ok');
        await signal('link-gone', 45000);
        await page
          .locator('aside nav')
          .first()
          .getByLabel('Réglages', { exact: true })
          .click();
        await click('Mes appareils', page.locator('main'));
        await click('Streaming', panel.locator('.nearby-nav'));
        console.log(
          'OK · lien en lecture seule, même association et retrait du lien.'
        );
      }
      await click('Arrêter le streaming');
      await panel
        .getByRole('button', { name: 'Autoriser le streaming' })
        .waitFor();
      assert.equal((await status()).peers[0].streaming.ids.length, 0);
      console.log('OK · lecture à distance puis retrait du fichier Windows.');
      stage = 'lecture depuis l’APK signé';
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      const nav = page.locator('aside nav').first();
      await nav.getByLabel('Bibliothèque', { exact: true }).click();
      await signal('publishing', 90000);
      stage = 'détection de la copie vérifiée';
      const phoneTitles = async () =>
        (await call('nearby_phone_catalog', { since: null })).phones.flatMap(
          (phone) => phone.items
        );
      const confirmedCopy = await until(
        async () => (await phoneTitles())[0],
        'No signed publication'
      );
      assert.ok(
        confirmedCopy.localId,
        'PC original not recognized after one-off transfer'
      );
      const filter = page.locator('.library-locations');
      await click('Téléphone uniquement', filter);
      const card = page
        .locator('[data-phone-stream]')
        .filter({ hasText: 'Mire de test' });
      assert.equal(await card.count(), 0);
      await write('matched', 'ok');
      await signal('unpublished', 45000);
      await until(
        async () => (await phoneTitles()).length === 0,
        'Old publication still active'
      );
      // This is a synthetic file in the disposable WebView2 test profile.
      // When the PC original goes missing the selected Android copy must be playable.
      const moved = join(lab.dir, 'disconnected-original.mp4');
      await rename(source, moved);
      await write('missing', 'ok');
      await signal('republished', 45000);
      stage = 'lecture depuis le téléphone sans original sur le PC';
      await card.waitFor({ timeout: 15000 });
      assert.equal(await page.locator('[data-media-id]').count(), 1);
      const photo = card.locator('img[src*="phone-art-"]');
      await until(
        async () =>
          photo.evaluateAll((images) => images.some((i) => i.naturalWidth > 0)),
        'No signed phone image'
      );
      await page.screenshot({ path: path('phone-library.png') });
      await click('Lire', card);
      await page.waitForFunction(
        () => {
          const player = document.querySelector('video[src*="phone-"]');
          return (
            player &&
            !player.paused &&
            player.videoWidth > 0 &&
            player.currentTime > 0.5
          );
        },
        undefined,
        { timeout: 25000 }
      );
      await write('playing', 'ok');
      await signal('withdrawn', 45000);
      stage = 'arrêt du streaming sans dissociation';
      await until(
        async () => (await phoneTitles()).length === 0,
        'Publication still active'
      );
      await card.waitFor({ state: 'detached', timeout: 15000 });
      await page.locator('video[src*="phone-"]').waitFor({ state: 'detached' });
      assert.equal(await page.locator('img[src*="phone-art-"]').count(), 0);
      await filter.waitFor({ state: 'visible', timeout: 15000 });
      await rename(moved, source);
      assert.equal((await call('library_get_items')).length, 2);
      console.log(
        'OK · vignette, vidéo de l’APK signé et arrêt depuis le téléphone.'
      );
      await nav.getByLabel('Réglages', { exact: true }).click();
      await click('Mes appareils', page.locator('main'));
    }
    stage = 'révocation';
    await click('Appareils');
    await click('Révoquer');
    await click('Confirmer', page.locator('.nearby-confirm'));
    await until(
      async () => !(await status()).peers.length,
      'Phone still authorized'
    );
    if (streaming)
      await page
        .locator('.library-locations')
        .waitFor({ state: 'detached', timeout: 15000 });
  }
  await click('Arrêter');
  await until(async () => !(await status()).live, 'Still sharing');
  console.log('OK · arrêt du partage Windows.');
} catch (error) {
  console.error(
    'Étape en échec · ' +
      stage +
      ' · ' +
      error.name +
      ' · ' +
      (error.stack
        ?.split('\n')
        .find((s) => s.includes('nearby-desktop.mjs:'))
        ?.split('nearby-desktop.mjs:')
        .at(-1) ?? '')
  );
  process.exitCode = 1;
} finally {
  await lab.dispose();
}
