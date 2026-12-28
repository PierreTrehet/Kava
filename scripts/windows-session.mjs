// A cold start on an isolated WebView2/SQLite profile with three mixed titles.
import assert from 'node:assert/strict';
import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import { startLab, generate, until } from './windows-lab.mjs';
const lab = await startLab();
let page;
const dialog = () => page.getByRole('dialog').last();
const action = (name, root = dialog()) =>
  root.getByRole('button', { name, exact: true }).click({ timeout: 6000 });
const invoke = (command, args) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [command, args]
  );
const bar = () => page.locator('.k-player');
const session = () =>
  page.evaluate(() =>
    JSON.parse(localStorage.getItem('kava.session.v1') || 'null')
  );
const position = (id) =>
  page.evaluate(
    (id) =>
      JSON.parse(localStorage.getItem('kava.media.positions.v1') || '[]').find(
        (p) => p.id === id
      )?.position,
    id
  );
const flush = () =>
  page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
const lists = () => invoke('library_get_playlists');
const reboot = async () => {
  if (page) await lab.stop();
  page = await lab.start();
  await page.locator('.kava-rail').waitFor();
  assert.notEqual(
    (await invoke('player_state')).state,
    'playing',
    'no audio on startup'
  );
  assert.equal(await page.locator('video:not([muted])').count(), 0);
};
const resume = async () => {
  await page.keyboard.press('Control+k');
  await action('Reprendre', dialog().getByRole('navigation'));
};
const videoStarted = async (min) =>
  page.waitForFunction((t) => {
    const el = document.querySelector('video');
    return el && !el.paused && el.currentTime > t && el.videoWidth > 0;
  }, min);
const audioStarted = () =>
  until(async () => {
    const s = await invoke('player_state');
    return s.state === 'playing' && s.positionMs > 200 && s;
  }, 'mpv did not start');
const saveQueue = async (name, scope) => {
  await action('File de lecture', bar());
  await action('Enregistrer la file en playlist');
  await dialog()
    .getByRole('combobox', { name: 'Partie de la file à enregistrer' })
    .selectOption(scope);
  await dialog()
    .getByRole('textbox', { name: 'Nom de la playlist' })
    .fill(name);
  await action('Enregistrer la file en playlist');
  const list = await until(
    async () => (await lists()).find((p) => p.name === name),
    'mixed queue was not saved'
  );
  await page.keyboard.press('Escape');
  return list.itemIds;
};
try {
  for (const [i, title] of ['Début', 'Fin'].entries()) {
    generate(lab.dir, [
      '-f',
      'lavfi',
      '-i',
      'sine=f=' + (390 + i * 100) + ':d=50',
      '-metadata',
      'title=' + title,
      '-c:a',
      'flac',
      'audio/' + title + '.flac'
    ]);
  }
  generate(lab.dir, [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=320x180:rate=12:duration=70',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=550:sample_rate=44100:duration=70',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-threads',
    '2',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '24',
    '-c:a',
    'aac',
    '-movflags',
    '+faststart',
    '-metadata',
    'title=Partie vidéo',
    'video/Partie vidéo.mp4'
  ]);
  await reboot();
  await invoke('library_rescan_items');
  const rows = await until(async () => {
    const rows = await invoke('library_get_items');
    return rows.length === 3 && rows;
  }, 'missing session fixtures');
  const ids = ['Début', 'Partie vidéo', 'Fin'].map(
    (title) => rows.find((e) => e.title === title).id
  );
  await invoke('library_edit_playlist', {
    payload: { action: 'collect', name: 'Session mixte', ids }
  });
  await reboot();
  await page.keyboard.press('Control+k');
  await dialog().getByRole('searchbox').fill('session mixte');
  await action('Session mixte');
  await action('Lire', page.locator('[data-media-id="' + ids[0] + '"]'));
  assert.match((await audioStarted()).path, /Début/);
  await action('Suivant', bar());
  await videoStarted(0.1);
  await page.locator('video').evaluate((v) => {
    v.currentTime = 13;
  });
  await videoStarted(13);
  await action('Bibliothèque', page.locator('.kava-rail'));
  await videoStarted(13.15);
  await action('Mettre en pause', bar());
  const time = await page.locator('video').evaluate((v) => v.currentTime);
  const saved = await until(async () => {
    const s = await session();
    return (
      s?.currentId === ids[1] && Math.abs(s.progressSec - time) < 0.45 && s
    );
  }, 'no paused video checkpoint');
  assert.deepEqual(saved.queue, ids);
  assert.deepEqual(await saveQueue('Mon parcours', 'all'), ids);
  const tail = await saveQueue('La suite', 'rest');
  assert.deepEqual(tail, ids.slice(2));
  console.log(
    'PASS mixed audio + video + audio queue, saved copy and remaining selection'
  );
  await reboot();
  const catalog = await lists();
  for (const name of ['Session mixte', 'Mon parcours'])
    assert.deepEqual(catalog.find((p) => p.name === name).itemIds, ids);
  assert.deepEqual((await session()).queue, ids);
  await resume();
  await action('Reprendre la session en pause');
  await bar()
    .getByText(/Partie vidéo/)
    .first()
    .waitFor();
  assert.notEqual((await invoke('player_state')).state, 'playing');
  assert.equal(await page.locator('video').count(), 0);
  assert.ok(Math.abs((await session()).progressSec - time) < 0.45);
  await action('Lire', bar());
  await videoStarted(0);
  const after = await page.locator('video').evaluate((v) => v.currentTime);
  assert.ok(
    Math.abs(after - time) < 1,
    'position after restart ' + time + ' → ' + after
  );
  console.log(
    'PASS paused mixed session at',
    time,
    'resumed on request at',
    after
  );
  await action('Bibliothèque', page.locator('.kava-rail'));
  await action('Suivant', bar());
  assert.match((await audioStarted()).path, /Fin/);
  await action('Mettre en pause', bar());
  await until(
    async () => (await session()).currentId === ids[2],
    'audio never became current'
  );
  assert.deepEqual(
    (await lists()).find((p) => p.name === 'Mon parcours').itemIds,
    ids
  );
  await lab.stop();
  page = undefined;
  await rename(
    join(lab.dir, 'audio', 'Fin.flac'),
    join(lab.dir, 'detached.flac')
  );
  await reboot();
  await invoke('library_rescan_items');
  await resume();
  await dialog()
    .getByText(/1 titre absent/)
    .waitFor();
  await action('Reprendre la session en pause');
  await bar().getByText(/Début/).first().waitFor();
  const fallback = await session();
  assert.equal(fallback.currentId, ids[0]);
  assert.equal(fallback.progressSec, 0);
  assert.deepEqual(fallback.queue, ids.slice(0, 2));
  assert.notEqual((await invoke('player_state')).state, 'playing');
  assert.deepEqual(
    (await lists()).find((p) => p.name === 'Mon parcours').itemIds,
    ids
  );
  console.log(
    'PASS detached file reported, manual recovery stays silent and never rewrites saved playlists'
  );
  await resume();
  await action('Commencer ailleurs');
  await flush();
  assert.equal(
    await session(),
    null,
    'hiding a restored paused queue must respect dismissal'
  );
  await reboot();
  assert.equal(await session(), null);
  await page.keyboard.press('Control+k');
  await dialog().getByRole('searchbox').fill('Partie vidéo');
  await action('Lire · Partie vidéo');
  await videoStarted(0.1);
  await page.locator('video').evaluate((v) => {
    v.currentTime = 18;
  });
  await videoStarted(18);
  await action('Bibliothèque', page.locator('.kava-rail'));
  await action('Mettre en pause', bar());
  await until(
    async () =>
      (await position(ids[1])) >= 18 && (await session())?.progressSec >= 18,
    'paused position not saved'
  );
  await page.keyboard.press('Control+k');
  await dialog().getByRole('searchbox').fill('Partie vidéo');
  await action('Gérer · Partie vidéo');
  await action('Repartir du début');
  await flush();
  assert.equal((await session())?.progressSec, 0);
  assert.equal(await position(ids[1]), undefined);
  await action('Marquer terminé');
  await flush();
  assert.equal(await session(), null);
  assert.equal(await position(ids[1]), undefined);
  await reboot();
  assert.equal(await session(), null);
  assert.equal(await position(ids[1]), undefined);
  console.log(
    'PASS idle flush and cold restart respect dismissal, restart from zero and manual completion'
  );
} catch (error) {
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 700 })
          .catch(() => '')
      ).slice(-680),
      await session().catch(() => null)
    );
  throw error;
} finally {
  await lab.dispose();
}
