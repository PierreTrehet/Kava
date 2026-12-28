// Exercise storage and the actual offline audit with a mix of accessible,
// corrupt, unindexed and remote media. Only synthetic files under the lab.
import { startLab, generate, until, fixtureServer } from './windows-lab.mjs';
import assert from 'node:assert/strict';
import { join, basename } from 'node:path';
import {
  mkdir,
  copyFile,
  writeFile,
  rename,
  readFile,
  utimes
} from 'node:fs/promises';

const lab = await startLab();
let server, page;
const invoke = (cmd, args = {}) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [cmd, args]
  );
const dialog = () => page.getByRole('dialog').last();
const action = (label, root = dialog()) =>
  root
    .getByRole('button', { name: label, exact: true })
    .click({ timeout: 5000 });
try {
  const root = join(lab.dir, 'synthetic');
  await mkdir(root);
  generate(root, [
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=441:duration=2',
    '-c:a',
    'aac',
    'test.m4a'
  ]);
  const paths = Array.from({ length: 56 }, (_, i) =>
    join(lab.dir, 'audio', 'Titre-' + String(i).padStart(2, '0') + '.m4a')
  );
  for (const path of paths) await copyFile(join(root, 'test.m4a'), path);
  server = await fixtureServer(root);
  page = await lab.start();
  await page.locator('.kava-rail').waitFor();
  // Wait for Kava's first real scan instead of competing with the startup
  // scan. We need a change *after* the index is committed, before a refresh.
  await until(
    async () =>
      (await invoke('library_index_status')).some(
        (row) => row.passes > 0 && row.available === paths.length
      ),
    'automatic index before changing test files',
    30000
  );
  const catalog = await until(
    async () => {
      const files = await invoke('library_get_items');
      return files.length === paths.length && files;
    },
    'import of 56 synthetic tracks',
    30000
  );
  const ids = paths.map(
    (p) => catalog.find((i) => basename(i.path) === basename(p)).id
  );
  const first = ids[0];
  const link = (file) => ({
    kind: 'audio',
    title: file,
    url: server.origin + '/' + file + '.m4a'
  });
  await invoke('online_save', { link: link('source'), attachId: first });
  const remote = await invoke('online_save', { link: link('Web') });
  await invoke('library_set_favorite', { id: first, favorite: true });
  await invoke('library_edit_playlist', {
    payload: { action: 'collect', name: 'Sélection A', ids: ids.slice(0, 47) }
  });
  await invoke('library_edit_playlist', {
    payload: {
      action: 'collect',
      name: 'Sélection B',
      ids: ids.slice(21).concat(remote.id)
    }
  });
  const storage = await invoke('storage_overview');
  const base = await readFile(paths[0]);
  await rename(paths[1], join(root, 'held.m4a'));
  await writeFile(paths[2], Buffer.alloc(0));
  await writeFile(paths[3], Buffer.alloc(1024, 0x7f));
  // Both replacements are still valid M4A recordings. Their stale library
  // identities must not authorize export, offline status or a recycle action.
  await writeFile(paths[4], Buffer.concat([base, Buffer.alloc(128)]));
  const edited = Buffer.from(base);
  const tag = edited.indexOf('Lavf');
  assert.ok(tag > 0);
  edited[tag] = 75;
  await writeFile(paths[5], edited);
  const later = new Date(Date.now() + 2000);
  await utimes(paths[5], later, later);
  const checks = await invoke('storage_check', {
    ids: [...ids.slice(0, 6), remote.id]
  });
  assert.deepEqual(
    [...ids.slice(0, 6), remote.id].map(
      (id) => checks.find((row) => row.id === id)?.state
    ),
    ['ready', 'missing', 'empty', 'unreadable', 'changed', 'changed', 'online']
  );
  const hashes = await invoke('archive_hashes', {
    ids: [ids[0], ids[4], ids[5]]
  });
  assert.deepEqual(Object.keys(hashes), [ids[0]]);
  for (const i of [4, 5]) {
    const id = ids[i];
    await assert.rejects(
      invoke('library_remove_items', {
        payload: { ids: [id], paths: { [id]: paths[i] }, deleteFiles: true }
      }),
      /changé|changed/i
    );
  }
  assert.ok(edited.equals(await readFile(paths[5])));
  console.log(
    'PASS changed files remain unverified, excluded from fingerprints and protected from removal'
  );
  assert.deepEqual(
    storage.copyIds,
    [],
    'The import is an original, even after attaching a link'
  );
  await assert.rejects(invoke('storage_check', { ids: ids.slice(0, 41) }));
  assert.equal(server.received.length, 0);
  console.log(
    'PASS original file with attached link, FFprobe ready / missing / empty / unreadable / online, no external fetch'
  );
  await page.keyboard.press('Control+k');
  await action('Mes fichiers', dialog().getByRole('navigation'));
  await action('Hors connexion');
  for (const label of [/Sélection A/, /Sélection B/])
    await dialog()
      .getByRole('checkbox', { name: label })
      .check({ timeout: 4000 });
  const rows = dialog().locator('.tools-list button.k-line');
  await action('Vérifier les pistes');
  await dialog()
    .getByText(/51 \/ 57 titre/)
    .waitFor({ timeout: 18000 });
  assert.equal(await rows.count(), 50);
  await dialog()
    .getByText('1–50 / 57', { exact: true })
    .waitFor({ timeout: 2500 });
  await action('Suivant');
  assert.equal(await rows.count(), 7);
  const filter = dialog().getByRole('checkbox', {
    name: /À vérifier ou à corriger/
  });
  await filter.check({ timeout: 4000 });
  assert.equal(await rows.count(), 6);
  const labels = await rows.allTextContents();
  for (const word of [
    'Fichier absent',
    'Fichier vide',
    'Aucune piste lisible',
    'Le fichier a changé',
    'Web'
  ])
    assert.ok(
      labels.some((t) => t.includes(word)),
      word
    );
  await dialog().getByLabel('Durée en minutes').fill('1');
  await dialog()
    .getByText(/Budget dépassé/)
    .waitFor({ timeout: 2000 });
  await page.screenshot({ path: 'output/playwright/offline-check.png' });
  assert.equal(server.received.length, 0);
  assert.ok(base.equals(await readFile(paths[0])));
  assert.ok((await invoke('library_get_favorites')).includes(first));
  console.log(
    'PASS offline audit of two overlapping lists, 57 unique titles, 51 readable, 6 pending, bounded pages, duration budget, no downloads'
  );
  const now = new Date();
  await utimes(paths[5], now, now);
  await invoke('library_rescan_items');
  const refreshed = await invoke('storage_check', { ids: ids.slice(4, 6) });
  assert.deepEqual(
    refreshed.map((r) => r.state),
    ['ready', 'ready']
  );
  console.log(
    'PASS explicit reindex of edited imports updates the offline report'
  );
} catch (error) {
  if (page) {
    const audit = await dialog()
      .innerText({ timeout: 1200 })
      .catch(() => '');
    console.error(audit.slice(0, 1350));
  }
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 1200 })
          .catch(() => '')
      ).slice(-420)
    );
  throw error;
} finally {
  server?.close();
  await lab.dispose();
}
