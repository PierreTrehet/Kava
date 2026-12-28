// Build the desktop debug executable first. All files belong to the disposable
// Playwright/WebView2 lab and all source signals are generated locally.
import assert from 'node:assert/strict';
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  writeFile
} from 'node:fs/promises';
import { join } from 'node:path';
import { startLab, generate, until } from './windows-lab.mjs';
const lab = await startLab();
const shots = 'output/playwright';
await mkdir(shots, { recursive: true });
const selected = join(lab.dir, 'Déposer ce dossier');
const mp4 = join(selected, 'Clip.mp4');
const known = join(lab.dir, 'audio', 'Déjà importé.m4a');
const outside = join(lab.dir, 'Pas sélectionné.mp4');
const extra = join(lab.dir, 'Fichier isolé.m4a');
const messages = [];
let page, cdp;
const invoke = (cmd, args = {}) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [cmd, args]
  );
const button = (name, root = page) =>
  root.getByRole('button', { name, exact: true });
const shot = (name) =>
  page.screenshot({
    path: join(shots, 'desktop-conversion-' + name + '.png'),
    animations: 'disabled',
    timeout: 4000
  });
const readLibrary = () => invoke('library_get_items');
const review = () => page.locator('.file-drop');
const batch = () => page.locator('.conversion-batch');
async function start() {
  page = await lab.start();
  page.on('pageerror', (e) => messages.push(e.message));
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type()))
      messages.push(m.text().slice(0, 220));
  });
  cdp = await page.context().newCDPSession(page);
  await page.waitForFunction(
    () =>
      document.querySelector('.kava-rail') &&
      typeof window.__KAVA_DROP__ === 'function'
  );
}
async function drop(files) {
  const data = { items: [], files, dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await cdp.send('Input.dispatchDragEvent', { type, x: 400, y: 230, data });
  }
  await review()
    .getByRole('button', { name: 'Lire sans importer' })
    .waitFor({ timeout: 18000 });
}
try {
  await mkdir(selected);
  generate(selected, [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=25:duration=12',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=480:duration=12',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-threads',
    '2',
    '-c:a',
    'aac',
    '-shortest',
    'Clip.mp4'
  ]);
  generate(selected, ['-i', 'Clip.mp4', '-vn', '-c:a', 'copy', 'Piste 1.m4a']);
  for (let n = 2; n <= 8; n++)
    await copyFile(
      join(selected, 'Piste 1.m4a'),
      join(selected, 'Piste ' + n + '.m4a')
    );
  generate(selected, ['-i', 'Clip.mp4', '-an', '-c:v', 'copy', 'Muet.mp4']);
  await copyFile(mp4, outside);
  await copyFile(join(selected, 'Piste 1.m4a'), known);
  await copyFile(known, extra);
  await writeFile(join(selected, 'Ignorer.txt'), 'plain text');
  await writeFile(
    join(selected, 'Invalide.mp4'),
    'ffconcat version 1.0\nfile Clip.mp4\n'
  );
  const original = await readFile(mp4);
  await start();
  assert.ok(
    await page.evaluate(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['text'], 'untrusted.mp4'));
      const event = new DragEvent('drop', { dataTransfer: transfer });
      try {
        window.__KAVA_DROP__(event);
        return false;
      } catch {
        return true;
      }
    })
  );
  await until(
    async () => (await readLibrary()).some((item) => item.path === known),
    'Seed file missing'
  );
  assert.equal((await readLibrary()).length, 1);
  await drop([known, selected]);
  await shot('drop');
  assert.equal(await review().getByRole('checkbox').count(), 11);
  await review().getByText('Déposer ce dossier', { exact: true }).waitFor();
  await review().getByText('Déjà en bibliothèque', { exact: true }).waitFor();
  assert.equal(await review().getByText('Invalide.mp4').count(), 0);
  await assert.rejects(invoke('convert_prepare', { payload: { path: mp4 } }));
  await assert.rejects(invoke('video_prepare', { path: outside }));
  await button('Annuler', review()).click();
  assert.equal((await readLibrary()).length, 1);
  assert.deepEqual(await readdir(join(lab.dir, 'video')), []);
  assert.equal((await invoke('convert_list')).length, 0);
  console.log(
    'CANCEL · real DOM File objects and folder, one known, ten candidates, no changes'
  );
  await drop([
    extra,
    mp4,
    join(selected, 'Piste 2.m4a'),
    join(selected, 'Piste 3.m4a')
  ]);
  await button('Lire sans importer', review()).click();
  await review().waitFor({ state: 'hidden' });
  const loaded = await until(async () => {
    const state = await invoke('player_state');
    return state?.engine === 'mpv' &&
      state.path === extra &&
      state.state === 'playing' &&
      state.positionMs > 100
      ? state
      : null;
  }, 'Dropped audio was not played by mpv');
  assert.equal((await readLibrary()).length, 1);
  await assert.rejects(
    invoke('player_load', { payload: { path: outside, kind: 'video' } })
  );
  await assert.rejects(invoke('convert_prepare', { payload: { path: extra } }));
  await button('File de lecture').first().click();
  const queue = page.locator('.k-queue');
  await queue.locator('.k-grip').first().waitFor();
  const titles = () => queue.locator('.k-queue-item strong').allTextContents();
  const before = await titles();
  assert.deepEqual(before, ['Clip', 'Piste 2', 'Piste 3']);
  await queue
    .locator('.k-grip')
    .nth(2)
    .dragTo(queue.locator('.k-queue-item').nth(1));
  await until(
    async () =>
      JSON.stringify(await titles()) ===
      JSON.stringify(['Clip', 'Piste 3', 'Piste 2']),
    'The existing HTML queue drag was intercepted'
  );
  assert.equal(await review().count(), 0);
  await shot('queue');
  await queue.getByText('Clip', { exact: true }).click();
  await page.waitForFunction(() => {
    const v = document.querySelector('video');
    return v && !v.paused && v.videoWidth === 640 && v.currentTime > 0.1;
  });
  assert.equal((await readLibrary()).length, 1);
  await button(
    'Fermer',
    page.getByRole('dialog').filter({ has: page.locator('video') })
  ).click();
  await page.locator('video').waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  console.log(
    'PLAY ·',
    loaded.engine,
    'and local WebView2 video, zero imports, real queue reordered'
  );
  await drop([known, extra, mp4]);
  await button('Ajouter à la bibliothèque', review()).click();
  await review().waitFor({ state: 'hidden' });
  await until(
    async () => (await readLibrary()).length === 3,
    'Expected two copies in the library'
  );
  assert.ok(
    (await readFile(join(lab.dir, 'video', 'Clip.mp4'))).equals(original)
  );
  assert.ok(
    (await readFile(join(lab.dir, 'audio', 'Fichier isolé.m4a'))).equals(
      await readFile(extra)
    )
  );
  assert.equal(
    (await readdir(join(lab.dir, 'audio'))).filter((n) =>
      n.startsWith('Déjà importé')
    ).length,
    1
  );
  console.log('COPY · originals and known item protected');

  await drop([selected]);
  await button('Convertir', review()).click();
  await batch().waitFor();
  await button('Audio seul', batch()).click();
  await button('Convertir (9)', batch()).waitFor();
  await batch()
    .getByText(/aucune piste audio/)
    .waitFor();
  await shot('preview');
  await assert.rejects(invoke('video_prepare', { path: outside }));
  await assert.rejects(
    invoke('convert_prepare', { payload: { path: outside } })
  );
  await assert.rejects(
    invoke('convert_enqueue', {
      plan: {
        sourcePath: mp4,
        out: { dir: lab.dir, template: 'override.mp3', overwrite: true },
        target: { container: 'mp3', acodec: 'libmp3lame' }
      }
    })
  );
  await button('Convertir (9)', batch()).click();
  await button('Suivre les conversions', batch()).waitFor();
  assert.equal(await batch().locator('.batch-row').count(), 1);
  await button('Suivre les conversions', batch()).click();
  await batch().waitFor({ state: 'hidden' });
  const jobs = await until(
    async () => {
      const all = await invoke('convert_list');
      if (all.some((job) => job.status === 'error'))
        throw new Error(
          JSON.stringify(
            all.map((job) => [job.target_container, job.error_message])
          )
        );
      return all.length === 9 && all.every((job) => job.status === 'done')
        ? all
        : null;
    },
    'Expected exactly nine completed outputs',
    30000
  );
  assert.equal(new Set(jobs.map((job) => job.output_path)).size, 9);
  for (const job of jobs) {
    assert.equal(job.size_bytes, (await stat(job.output_path)).size);
    assert.equal(job.overwrite, false);
    assert.equal(job.target_container, 'mp3');
  }
  await assert.rejects(invoke('convert_prepare', { payload: { path: mp4 } }));
  assert.ok((await readFile(mp4)).equals(original));
  console.log(
    'BATCH · 10 checked, silent video skipped, 9 distinct measured outputs'
  );
  await drop([mp4]);
  await button('Convertir', review()).click();
  await batch()
    .getByRole('checkbox', { name: 'Taille maximale par fichier' })
    .check();
  await batch().getByLabel('Taille en Mo').fill('1');
  await button('Convertir (1)', batch()).click();
  await batch().waitFor({ state: 'hidden' });
  const bounded = await until(
    async () => {
      const item = (await invoke('convert_list')).find(
        (job) => job.target_container === 'mp4'
      );
      return item?.status === 'done' ? item : null;
    },
    'Two-pass conversion did not finish',
    30000
  );
  const expected = JSON.parse(bounded.params_json);
  assert.equal(expected.batch.profile.maxBytes, 1_000_000);
  assert.ok(expected.target.params.videoBitrate);
  assert.equal(bounded.size_bytes, (await stat(bounded.output_path)).size);
  assert.ok(bounded.size_bytes <= 1_000_000);
  assert.ok((await readFile(mp4)).equals(original));
  await shot('result');
  const shared = (await readLibrary()).find((item) => item.path === known);
  const addMembership = (name) =>
    invoke('library_edit_playlist', {
      payload: { action: 'collect', name, ids: [shared.id] }
    });
  const primary = await addMembership('Studio');
  const secondary = await addMembership('Escapades');
  await lab.stop();
  await start();
  const reloaded = await invoke('convert_list');
  assert.equal(reloaded.length, 10);
  assert.equal(
    reloaded.find((job) => job.id === bounded.id).size_bytes,
    bounded.size_bytes
  );
  await assert.rejects(invoke('convert_prepare', { payload: { path: mp4 } }));
  console.log(
    'TARGET ·',
    bounded.size_bytes,
    'bytes, journal preserved after restart, grants discarded'
  );

  await button('Conversions', page.locator('aside.kava-rail')).click();
  await button('Convertir un lot').click();
  const picker = page.locator('.conversion-picker');
  const facet = picker.locator('.pick-filter select').first();
  const single = picker.locator('.k-pick-file');
  for (const group of [primary, secondary]) {
    const option = facet.locator('option[value="' + group.id + '"]');
    await option.waitFor({ state: 'attached', timeout: 3000 });
    assert.equal(await option.getAttribute('data-count'), '1');
    await facet.selectOption(group.id);
    await until(
      async () => (await single.count()) === 1,
      'Expected one filtered file'
    );
    assert.match(await single.innerText(), /Déjà importé/);
    assert.match(await single.innerText(), /Studio/);
    assert.match(await single.innerText(), /Escapades/);
  }
  await facet.selectOption('');
  await until(
    async () => (await single.count()) > 1,
    'Expected the unfiltered picker'
  );
  await picker.getByRole('searchbox').fill('deja escapades');
  await until(
    async () => (await single.count()) === 1,
    'Expected one hit by secondary membership'
  );
  assert.match(await single.innerText(), /Déjà importé/);
  console.log(
    'PICKER · secondary playlist, intersection, search and unique count after restart'
  );
  const choose = async (title) => {
    const field = picker.getByRole('searchbox');
    await field.fill(title);
    const row = picker
      .locator('.k-pick-file')
      .filter({ has: page.getByText(title, { exact: true }) });
    await row.waitFor();
    await row.press('Space');
    await until(
      async () => (await row.getAttribute('aria-pressed')) === 'true',
      'Keyboard selection failed'
    );
  };
  await choose('Déjà importé');
  await choose('Fichier isolé');
  await button('Profils et taille cible (2)', picker).click();
  await button('Audio seul', batch()).click();
  await button('Convertir (2)', batch()).waitFor();
  await batch().getByText('Déjà importé', { exact: true }).waitFor();
  const temporarilyMissing = join(lab.dir, 'Média absent.m4a');
  await rename(known, temporarilyMissing);
  try {
    await button('Convertir (2)', batch()).click();
    await button('Réessayer les échecs (1)', batch()).waitFor();
    await shot('retry');
    assert.equal(await batch().locator('.batch-row').count(), 1);
    await batch().getByText('Déjà importé', { exact: true }).waitFor();
  } finally {
    await rename(temporarilyMissing, known);
  }
  await button('Réessayer les échecs (1)', batch()).click();
  await batch().waitFor({ state: 'hidden' });
  const afterRetry = await until(async () => {
    const all = await invoke('convert_list');
    return all.length === 12 && all.every((j) => j.status === 'done')
      ? all
      : null;
  }, 'Retry the missing source once without creating duplicate outputs');
  for (const title of ['Déjà importé', 'Fichier isolé']) {
    assert.equal(
      afterRetry.filter((j) => j.source_path.endsWith(title + '.m4a')).length,
      1
    );
  }
  for (const job of reloaded) {
    const recovered = afterRetry.find((item) => item.id === job.id);
    assert.equal(recovered.output_path, job.output_path);
    assert.equal(recovered.size_bytes, (await stat(job.output_path)).size);
  }
  console.log(
    'RETRY · keyboard selection, disappeared source, retry only that file, all originals and completed jobs preserved'
  );

  generate(lab.dir, [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=720x480:duration=1:rate=1',
    '-vf',
    'noise=alls=45:allf=u',
    '-frames:v',
    '1',
    '-threads',
    '1',
    'cover.png'
  ]);
  generate(lab.dir, [
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=300:duration=2',
    '-i',
    'cover.png',
    '-map',
    '0:a',
    '-map',
    '1:v',
    '-c:a',
    'libmp3lame',
    '-c:v',
    'copy',
    '-disposition:v:0',
    'attached_pic',
    'Pochette.mp3'
  ]);
  const withArt = join(lab.dir, 'Pochette.mp3');
  const artData = await readFile(withArt);
  assert.ok(artData.length > 200_000);
  await drop([withArt]);
  await button('Convertir', review()).click();
  await button('Audio seul', batch()).click();
  await batch()
    .getByRole('checkbox', { name: 'Taille maximale par fichier' })
    .check();
  await batch().getByLabel('Taille en Mo').fill('0,2');
  await button('Convertir (1)', batch()).click();
  await batch().waitFor({ state: 'hidden' });
  const overrun = await until(async () => {
    const job = (await invoke('convert_list')).find(
      (item) => item.source_path === withArt
    );
    return job?.status === 'done' ? job : null;
  }, 'Attached cover art should be preserved');
  assert.equal((await stat(overrun.output_path)).size, overrun.size_bytes);
  assert.ok(overrun.size_bytes > 200_000);
  assert.ok((await readFile(withArt)).equals(artData));
  await page
    .locator('.k-job')
    .filter({ hasText: 'Pochette.mp3' })
    .getByRole('alert')
    .filter({ hasText: /Taille cible dépassée/ })
    .waitFor();
  await shot('overrun');
  console.log(
    'OVERRUN ·',
    overrun.size_bytes,
    'bytes with cover, measured and warning visible before sharing'
  );
  assert.deepEqual(
    messages.filter((m) => !/preloaded|Tracking Prevention/i.test(m)),
    []
  );
} catch (error) {
  if (page) {
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-900),
      messages
    );
    await shot('failed').catch(() => {});
  }
  console.error('Lab process', lab.logs.slice(-850));
  throw error;
} finally {
  await lab.dispose();
}
