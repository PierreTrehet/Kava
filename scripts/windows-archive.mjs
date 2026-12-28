// Export from one isolated native catalog, restore twice on a second one.
// The debug lab supplies only the destination that the OS picker would choose.
import { startLab, generate, until } from './windows-lab.mjs';
import assert from 'node:assert/strict';
import { readFile, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
const from = await startLab();
const to = await startLab();
let page;
const invoke = (cmd, params = {}) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [cmd, params]
  );
const file = (lab) => join(lab.dir, 'backup.json');
const dialog = () => page.getByRole('dialog').last();
const click = (name, root = dialog()) =>
  root.getByRole('button', { name, exact: true }).click();
const open = async () => {
  await page.keyboard.press('Control+k');
  await click('Sauvegardes', dialog().getByRole('navigation'));
  await dialog()
    .getByRole('button', { name: 'Exporter la bibliothèque' })
    .waitFor();
};
const scan = async (lab) => {
  page = await lab.start();
  await invoke('library_rescan_items');
  const media = await until(async () => {
    const items = await invoke('library_get_items');
    return items.length === 2 && items;
  }, 'missing desktop backup fixtures');
  return media.sort((a, b) => a.path.localeCompare(b.path));
};
const first = 'Première écoute',
  second = 'À revoir';
const preferences = () =>
  page.evaluate(() =>
    Object.fromEntries(
      [
        'kava.desk.v1',
        'kava.media.positions.v1',
        'kava.library.pinnedPlaylists'
      ].map((k) => [k, JSON.parse(localStorage.getItem(k) || 'null')])
    )
  );
const verify = async (ids, playlist) => {
  const lists = await invoke('library_get_playlists');
  assert.equal(lists.length, 2);
  assert.deepEqual(lists.find((p) => p.name === first).itemIds, ids);
  assert.deepEqual(
    lists.find((p) => p.name === second).itemIds,
    ids.slice().reverse()
  );
  assert.deepEqual(await invoke('library_get_favorites'), [ids[0]]);
  const details = (await invoke('organizer_details'))[ids[0]];
  assert.equal(details.title, 'Révision');
  assert.deepEqual(details.tags, ['Étude', 'Matin']);
  assert.ok(details.notes == null);
  const saved = await preferences();
  const prefs = saved['kava.desk.v1'];
  assert.deepEqual(saved['kava.library.pinnedPlaylists'], [playlist]);
  assert.equal(prefs.views.length, 1);
  assert.equal(prefs.views[0].rule.playlistId, playlist);
  assert.equal(prefs.marks.length, 1);
  assert.equal(prefs.marks[0].mediaId, ids[0]);
  assert.equal(prefs.marks[0].time, 24.5);
  assert.deepEqual(prefs.done, [ids[1]]);
  assert.equal(prefs.universes[0].cover, ids[1]);
  assert.deepEqual(prefs.universes[0].playlists, [playlist]);
  assert.equal(saved['kava.media.positions.v1'].length, 1);
  assert.equal(saved['kava.media.positions.v1'][0].id, ids[0]);
  assert.equal(saved['kava.media.positions.v1'][0].position, 43.125);
};
try {
  for (let i = 0; i < 2; i++) {
    generate(from.dir, [
      '-f',
      'lavfi',
      '-i',
      'sine=f=' + (290 + 110 * i) + ':sample_rate=11025:d=700',
      '-metadata',
      'title=Répétition',
      '-c:a',
      'flac',
      'audio/' + i + '.flac'
    ]);
    await copyFile(
      join(from.dir, 'audio', i + '.flac'),
      join(to.dir, 'audio', 'autre-' + i + '.flac')
    );
  }
  const a = await scan(from);
  const ids = a.map((e) => e.id);
  const make = (name, ids) =>
    invoke('library_edit_playlist', {
      payload: { action: 'collect', name, ids }
    });
  const list = await make(first, ids);
  await make(second, ids.slice().reverse());
  await invoke('library_set_favorite', { id: ids[0], favorite: true });
  await invoke('organizer_edit', {
    changes: [
      [
        ids[0],
        {
          title: 'Révision',
          artist: 'Voix',
          tags: ['Étude', 'Matin'],
          notes: 'private-value'
        }
      ]
    ]
  });
  await page.evaluate(
    ([ids, list]) => {
      localStorage.setItem(
        'kava.desk.v1',
        JSON.stringify({
          views: [
            {
              id: 'v',
              name: 'Mes cours',
              rule: { playlistId: list, kind: 'audio' }
            }
          ],
          marks: [
            { id: 'm', mediaId: ids[0], time: 24.5, text: 'Premier exemple' }
          ],
          done: [ids[1]],
          history: [{ id: 'private-value', when: Date.now() }],
          universes: [
            {
              id: 'g',
              title: 'Répéter',
              description: 'Groupe',
              color: '#123456',
              cover: ids[1],
              playlists: [list]
            }
          ]
        })
      );
      localStorage.setItem(
        'kava.library.pinnedPlaylists',
        JSON.stringify([list])
      );
      localStorage.setItem(
        'kava.media.positions.v1',
        JSON.stringify([
          { id: ids[0], duration: 700, position: 43.125, updatedAt: Date.now() }
        ])
      );
    },
    [ids, list.id]
  );
  await from.stop();
  page = await from.start();
  await open();
  await dialog()
    .getByRole('checkbox', { name: /empreinte SHA-256/ })
    .check();
  await click('Exporter la bibliothèque');
  await dialog()
    .getByText(/Sauvegarde enregistrée/)
    .waitFor();
  const text = await readFile(file(from), 'utf8');
  assert(
    !text.includes('private-value') &&
      !text.includes('file:') &&
      !text.includes('\\') &&
      !text.includes('history')
  );
  const archive = JSON.parse(text);
  assert.equal(archive.media.length, 2);
  for (const media of a) {
    const sha = createHash('sha256')
      .update(await readFile(media.path))
      .digest('hex');
    assert.equal(archive.media.find((m) => m.id === media.id).sha256, sha);
  }
  assert.deepEqual(archive.favorites, [ids[0]]);
  assert.equal(archive.playlists.length, 2);
  console.log(
    'PASS local JSON, two SHA-256 values match independently hashed files, free notes, paths and history excluded'
  );
  await from.stop();
  await copyFile(file(from), file(to));
  const b = await scan(to);
  const current = b.map((m) => m.id);
  assert.ok(current.every((id) => !ids.includes(id)));
  await to.stop();
  page = await to.start();
  await open();
  for (let n = 0; n < 2; n++) {
    await click('Choisir une sauvegarde');
    await click('Restaurer…');
    if (!n) {
      await click('Annuler');
      assert.deepEqual(await invoke('library_get_playlists'), []);
      assert.deepEqual(await invoke('library_get_favorites'), []);
      await click('Restaurer…');
    }
    await click('Confirmer la restauration');
    await dialog()
      .getByText(/Bibliothèque restaurée/)
      .waitFor();
    await verify(current, list.id);
  }
  await to.stop();
  page = await to.start();
  await verify(current, list.id);
  console.log(
    'PASS changed paths and IDs, two orders, cancellation, favorites, marks, corrections, pins, rules, positions after two restores and a cold launch'
  );
  // A restore merges an incoming export. Existing unrelated notes, even those
  // containing line breaks and local-only information, must not be exported first.
  const later = await make('Classement local', current);
  const note = 'Aide https://example.org/memo\nDeuxième étape';
  await page.evaluate(
    ([id, list, note]) => {
      const prefs = JSON.parse(localStorage.getItem('kava.desk.v1'));
      prefs.views.push({
        id: 'later-v',
        name: 'Sélection privée',
        rule: { q: 'C:/archive' }
      });
      prefs.marks.push({ id: 'later-m', mediaId: id, time: 57, text: note });
      prefs.universes[0].playlists.push(list);
      localStorage.setItem('kava.desk.v1', JSON.stringify(prefs));
    },
    [current[1], later.id, note]
  );
  await to.stop();
  page = await to.start();
  await open();
  await click('Choisir une sauvegarde');
  await click('Restaurer…');
  await click('Confirmer la restauration');
  await dialog()
    .getByText(/Bibliothèque restaurée/)
    .waitFor();
  await to.stop();
  page = await to.start();
  const merged = (await preferences())['kava.desk.v1'];
  assert.equal(merged.marks.find((m) => m.id === 'later-m')?.text, note);
  assert.equal(
    merged.views.find((v) => v.id === 'later-v')?.rule.q,
    'C:/archive'
  );
  assert.deepEqual(merged.universes[0].playlists, [list.id, later.id]);
  console.log(
    'PASS restore keeps private on-device notes, multi-line text, saved searches and newer group memberships'
  );
} catch (error) {
  if (page)
    console.error(
      (
        await page
          .locator('body')
          .innerText({ timeout: 700 })
          .catch(() => '')
      ).slice(-745)
    );
  throw error;
} finally {
  await from.dispose();
  await to.dispose();
}
