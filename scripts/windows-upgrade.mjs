// Start the real debug app on a populated copy of the public 0.4.11 schema.
// Never read a user's profile or change the active Kava installation.
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { generate, startLab, until } from './windows-lab.mjs';

const lab = await startLab();
const path = join(lab.dir, 'kava.db');
const backups = join(lab.dir, 'backups');
const audio = join(lab.dir, 'audio', 'Album.flac');
let page;
const call = (command, args = {}) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [command, args]
  );
try {
  generate(lab.dir, [
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=600:duration=21',
    '-metadata',
    'title=Album',
    '-c:a',
    'flac',
    audio
  ]);
  const bytes = await readFile(audio);
  const sql = await readFile(
    'src-tauri/tests/fixtures/kava-0.4.11.sql',
    'utf8'
  );
  const old = new DatabaseSync(path);
  try {
    old.exec(sql);
    old.exec("INSERT INTO library_favorites VALUES ('legacy')");
    const then = '2026-11-01T10:10:00Z';
    old
      .prepare('INSERT INTO library_playlists VALUES(?,?,?,?,?)')
      .run('trip', 'Archives', '["legacy"]', then, then);
    old
      .prepare(
        "INSERT INTO prefs(id,lang,lang_auto,updates_auto,audio_dir,video_dir,parallel_downloads) VALUES(1,'fr',0,0,?,?,3)"
      )
      .run(join(lab.dir, 'audio'), join(lab.dir, 'video'));
    old
      .prepare(
        "INSERT INTO downloads(id,title,kind,source,url,path,duration_sec,status,progress,playlist_id,playlist_name,size_bytes,created_at,updated_at) VALUES('legacy','Album','audio','unknown','https://example.org/album',?,21,'done',100,'trip','Archives',?,?,?)"
      )
      .run(audio, bytes.length, then, then);
    old
      .prepare(
        "INSERT INTO downloads(id,title,kind,source,url,status,progress,playlist_id,playlist_name,created_at,updated_at) VALUES('wait','En attente','audio','unknown','https://example.org/wait','paused',28,'trip','Archives',?,?)"
      )
      .run(then, then);
  } finally {
    old.close();
  }
  let id;
  for (let boot = 0; boot < 2; boot++) {
    page = await lab.start();
    await page.locator('.kava-rail').waitFor();
    const links = await call('online_list');
    assert.deepEqual(
      links.map((link) => link.id),
      id ? [id] : []
    );
    const pending = async () =>
      (await call('get_queue_snapshot')).jobs.find((j) => j.id === 'wait');
    assert.equal((await pending()).state, 'paused');
    assert.ok((await call('library_get_favorites')).includes('legacy'));
    const rows = await call('library_get_items');
    assert.equal(rows.filter((i) => i.path === audio).length, 1);
    assert.equal(rows.find((i) => i.id === 'legacy').path, audio);
    const list = async () =>
      (await call('library_get_playlists')).find((l) => l.id === 'trip');
    if (!id) {
      id = (
        await call('online_save', {
          link: {
            title: 'Conférence',
            url: 'https://example.org/talk',
            kind: 'video'
          },
          playlistId: 'trip'
        })
      ).id;
      await call('library_edit_playlist', {
        payload: { action: 'rename', id: 'trip', name: 'Nouveau nom' }
      });
    }
    assert.deepEqual((await list()).itemIds, ['legacy', id]);
    assert.equal((await list()).name, 'Nouveau nom');
    await page.keyboard.press('Control+k');
    const dialog = page.getByRole('dialog').last();
    await dialog.getByRole('searchbox').fill('Album');
    await dialog
      .getByRole('button', { name: 'Lire · Album', exact: true })
      .click();
    await until(
      async () => (await call('player_state')).state === 'playing',
      'old file no longer plays'
    );
    await lab.stop();
    const saved = await readdir(backups);
    assert.equal(saved.length, 1);
    const compare = new DatabaseSync(join(backups, saved[0]), {
      readOnly: true
    });
    const now = new DatabaseSync(path, { readOnly: true });
    try {
      for (const [db, version, name] of [
        [compare, 1, 'Archives'],
        [now, 2, 'Nouveau nom']
      ]) {
        assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
        assert.equal(
          db.prepare('PRAGMA user_version').get().user_version,
          version
        );
        assert.equal(
          db.prepare('SELECT name FROM library_playlists').get().name,
          name
        );
        assert.equal(
          db.prepare('SELECT parallel_downloads FROM prefs').get()
            .parallel_downloads,
          3
        );
        assert.equal(
          db
            .prepare("SELECT playlist_name FROM downloads WHERE id='wait'")
            .get().playlist_name,
          name
        );
      }
    } finally {
      compare.close();
      now.close();
    }
    assert.equal((await stat(audio)).size, bytes.length);
    assert.ok(bytes.equals(await readFile(audio)));
    console.log(
      'PASS',
      boot
        ? 'restart'
        : '0.4.11 → ' +
            JSON.parse(await readFile('package.json', 'utf8')).version,
      'one checked backup, prefs, original plays, playlist, paused job and favorite intact'
    );
  }
  const future = new DatabaseSync(path);
  future.exec('PRAGMA user_version=99');
  future.close();
  await assert.rejects(lab.start(), /stopped before creating/);
  assert.match(lab.logs, /KAVA_OPEN_REFUSED newer-library/);
  assert.doesNotMatch(lab.logs, /panicked/);
  await lab.stop();
  assert.equal((await readdir(backups)).length, 1);
  const untouched = new DatabaseSync(path, { readOnly: true });
  assert.equal(untouched.prepare('PRAGMA user_version').get().user_version, 99);
  untouched.close();
  console.log(
    'PASS future schema refused with an actionable message and no mutation'
  );
} finally {
  await lab.dispose();
}
