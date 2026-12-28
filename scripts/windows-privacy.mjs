// An isolated WebView2 and simulated tones, with mpv's null output.
import assert from 'node:assert/strict';
import { startLab, generate, until } from './windows-lab.mjs';
const lab = await startLab();
let page;
const dialog = () => page.getByRole('dialog').last();
const action = (name, root = dialog()) =>
  root.getByRole('button', { name, exact: true }).click();
const invoke = (cmd) =>
  page.evaluate((cmd) => window.__TAURI_INTERNALS__.invoke(cmd), cmd);
const playing = async (title) =>
  until(async () => {
    const state = await invoke('player_state');
    return (
      state.state === 'playing' &&
      state.path.includes(title) &&
      state.positionMs > 2250
    );
  }, 'No active playback of ' + title);
const resume = async () => {
  await page.keyboard.press('Control+k');
  await action('Reprendre', dialog().getByRole('navigation'));
};
const state = () =>
  page.evaluate(() => ({
    session: JSON.parse(localStorage.getItem('kava.session.v1') || 'null'),
    history: JSON.parse(localStorage.getItem('kava.desk.v1') || '{}').history,
    metadata: navigator.mediaSession.metadata?.title
  }));
const play = async (query) => {
  await page.keyboard.press('Control+k');
  await dialog().getByRole('searchbox').fill(query);
  const choices = dialog().getByRole('button', { name: /^Lire · / });
  await choices.first().waitFor();
  const titles = await choices.evaluateAll((items) =>
    items.map((e) => e.getAttribute('aria-label').slice(7))
  );
  await choices.first().click();
  await playing(titles[0]);
  return titles;
};
try {
  for (const [i, title] of [
    'Essai privé 1',
    'Essai privé 2',
    'Normal'
  ].entries()) {
    generate(lab.dir, [
      '-f',
      'lavfi',
      '-i',
      'sine=f=' + (450 + i * 90) + ':d=42',
      '-metadata',
      'title=' + title,
      '-c:a',
      'flac',
      'audio/' + title + '.flac'
    ]);
  }
  page = await lab.start();
  await page.locator('.kava-rail').waitFor();
  await invoke('library_rescan_items');
  const rows = await until(async () => {
    const rows = await invoke('library_get_items');
    return rows.length === 3 && rows;
  }, 'Missing audio fixtures');
  const normal = rows.find((e) => e.title === 'Normal');
  assert.ok(normal);
  await resume();
  await dialog().getByText('Historique et démarrage', { exact: true }).click();
  await dialog()
    .getByLabel('Enregistrer l’historique de lecture sur ce PC', {
      exact: true
    })
    .check();
  await action('Mode discret');
  await page.keyboard.press('Escape');
  const titles = await play('essai prive');
  assert.equal(titles.length, 2);
  assert.deepEqual(await state(), {
    session: null,
    history: [],
    metadata: 'Kava'
  });
  await resume();
  await action('Mode discret activé');
  await page.keyboard.press('Escape');
  await action('Suivant', page.locator('.k-player'));
  await playing(titles[1]);
  assert.deepEqual(
    await state(),
    { session: null, history: [], metadata: 'Kava' },
    'Going to the next item must not publish a private queue'
  );
  console.log(
    'PASS private history, session and media controls after disabling privacy on a live queue'
  );
  await play('Normal');
  await until(
    async () => (await state()).history?.length === 1,
    'History must start again with the next non-private selection'
  );
  const visible = await state();
  assert.deepEqual(visible.session.queue, [normal.id]);
  assert.equal(visible.history[0].id, normal.id);
  assert.equal(visible.metadata, normal.title);
  await lab.stop();
  page = await lab.start();
  await page.locator('.kava-rail').waitFor();
  assert.deepEqual((await state()).session.queue, [normal.id]);
  assert.notEqual((await invoke('player_state')).state, 'playing');
  console.log(
    'PASS next public selection, restart at rest with no private entries'
  );
} catch (e) {
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 800 })
          .catch(() => '')
      ).slice(-550)
    );
  throw e;
} finally {
  await lab.dispose();
}
