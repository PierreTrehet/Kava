// Exercise the real Windows transfer engine against synthetic localhost media.
// Requires an isolated debug executable, like scripts/windows-streaming.mjs.
import assert from 'node:assert/strict';
import {
  copyFile,
  mkdir,
  readFile,
  realpath,
  stat,
  writeFile
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { startLab, fixtureServer, samples, until } from './windows-lab.mjs';

const lab = await startLab();
let page, server;
const i = JSON.parse(await readFile('src/locales/intake/fr.json', 'utf8'));
const messages = [];
const invoke = (cmd, args = {}) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [cmd, args]
  );
const list = () => invoke('library_get_playlists');
const queue = async () => (await invoke('get_queue_snapshot')).jobs;
const move = (id, position = 0) =>
  invoke('transfer_priority', { id, position });
const schedule = (policy) => invoke('transfer_schedule', { policy });
const edit = (payload) => invoke('library_edit_playlist', { payload });
const byLabel = (name, root = page) =>
  root.getByRole('button', { name, exact: true });
const start = async () => {
  page = await lab.start();
  page.on('pageerror', (e) => messages.push(e.message));
  page.on('console', (e) => {
    if (['error', 'warning'].includes(e.type()))
      messages.push(e.text().slice(0, 180));
  });
  await page.locator('.kava-rail').waitFor();
};
const close = async () => {
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
};
async function finished(ids) {
  let jobs, states;
  try {
    await until(
      async () => {
        jobs = (await queue()).filter((job) => ids.includes(job.id));
        states = jobs.map((j) => j.state + ':' + (j.error || ''));
        return (
          jobs.length === ids.length &&
          jobs.every((j) => ['done', 'error'].includes(j.state))
        );
      },
      'Missing transfer completion',
      60000
    );
  } catch (error) {
    console.error('Last states:', states);
    throw error;
  }
  return jobs;
}

try {
  process.env.NO_PROXY = 'localhost,127.0.0.1';
  const root = await samples(lab.dir);
  const clips = Array.from({ length: 5 }, (_, n) => 'film' + (n + 1) + '.mp4');
  for (const name of clips)
    await copyFile(join(root, 'sample.mp4'), join(root, name));
  await writeFile(
    join(root, 'two.html'),
    '<title>Atelier</title><video src="film1.mp4"></video><video src="film2.mp4"></video>'
  );
  await writeFile(
    join(root, 'feed.xml'),
    '<rss><channel><title>Atelier</title><item><guid>A</guid><enclosure url="https://example.org/first.mp3"/></item></channel></rss>'
  );
  await writeFile(join(root, 'unsafe.xml'), '<!DOCTYPE rss><rss/>');
  server = await fixtureServer(root);
  const address = (name) => server.origin + '/' + name;
  await start();
  const now = new Date(),
    minute = now.getHours() * 60 + now.getMinutes();
  const policy = {
    enabled: true,
    start: (minute + 90) % 1440,
    end: (minute + 120) % 1440,
    maxKib: 2048
  };
  const closed = await schedule(policy);
  assert.equal(closed.open, false);
  assert.ok(closed.parallel > 0);
  await assert.rejects(schedule({ ...policy, maxKib: 1 }), /Kio/);
  await assert.rejects(schedule({ ...policy, end: policy.start }), /heure/);
  const target = await edit({ action: 'collect', name: 'Atelier', ids: [] });
  const folderPath = join(lab.dir, 'Films');
  await mkdir(folderPath);
  const folder = await invoke('library_create_folder', {
    payload: { name: 'Films', path: folderPath, kind: 'video' }
  });
  const delivery = { playlistId: target.id, folderId: folder.id };
  const profiles = [
    {
      id: 'studio',
      name: 'Studio',
      kind: 'video',
      height: 720,
      format: 'mp4',
      fallback: 'lower',
      ...delivery
    },
    {
      id: 'native',
      name: 'Original',
      kind: 'audio',
      format: 'original',
      fallback: 'strict'
    }
  ];
  await invoke('intake_save_profiles', { items: profiles });
  await assert.rejects(
    invoke('intake_save_profiles', {
      items: [{ ...profiles[1], folderId: folder.id }]
    })
  );
  const saved = await invoke('intake_profiles');
  assert.equal(saved.length, 2);
  assert.equal(saved[0].folderId, folder.id);
  assert.ok(!JSON.stringify(saved).includes('Films'));
  const bytes = (await stat(join(root, 'sample.mp4'))).size;
  const space = await invoke('intake_space', {
    kind: 'video',
    folderId: folder.id,
    bytes,
    merging: true
  });
  assert.ok(space.available > space.required && space.required > bytes);
  await assert.rejects(
    invoke('intake_space', {
      kind: 'audio',
      folderId: folder.id,
      bytes,
      merging: false
    })
  );
  const payload = (name) => ({
    url: address(name),
    target: 'video',
    formatId: 'best',
    videoFmt: 'mp4',
    ...delivery,
    meta: { title: name.split('.')[0], durationSec: 24 }
  });
  const enqueue = async (p) =>
    (await invoke('enqueue_download', { payload: p })).id;
  const ids = [];
  for (const name of clips) ids.push(await enqueue(payload(name)));
  assert.equal((await list()).length, 1);
  assert.equal((await list())[0].itemIds.length, 0);
  assert.equal((await queue()).length, 5);
  assert.equal(
    await invoke('queue_control_batch', { ids: [ids[0]], action: 'pause' }),
    1
  );
  const other = await edit({ action: 'collect', name: 'Autre', ids: [] });
  await edit({ action: 'rename', id: other.id, name: 'Spectacles' });
  await edit({ action: 'delete', id: other.id });
  const paused = (await queue()).find((j) => j.id === ids[0]);
  assert.equal(paused.state, 'paused');
  assert.equal(paused.playlist_id, target.id);
  assert.equal(
    await invoke('queue_control_batch', { ids: [ids[0]], action: 'resume' }),
    1
  );
  const first = await invoke('transfer_dispatch');
  assert.equal(first.running, 0);
  assert.equal(first.waiting.length, 5);
  const last = first.waiting.at(-1);
  const changed = await move(last);
  assert.deepEqual(changed.waiting, [last, ...first.waiting.slice(0, -1)]);
  const order = [...changed.waiting];
  order.splice(2, 0, order.pop());
  assert.deepEqual((await move(changed.waiting.at(-1), 2)).waiting, order);
  assert.equal(server.received.length, 0);
  console.log(
    '06/09/12/13 · five held jobs, profile and destination validation, priority'
  );
  await lab.stop();
  await start();
  const restored = await invoke('transfer_dispatch');
  assert.deepEqual(restored.policy, policy);
  assert.deepEqual(restored.waiting, order);
  assert.equal(restored.running, 0);
  assert.deepEqual(await invoke('intake_profiles'), saved);
  await byLabel(i.schedule).first().press('Enter');
  const modal = page.getByRole('dialog');
  await modal.getByLabel(i.rate, { exact: true }).waitFor();
  assert.equal(
    await modal.getByLabel(i.rate, { exact: true }).inputValue(),
    '2048'
  );
  await close();
  assert.equal(server.received.length, 0);
  const opened = await schedule({ ...policy, enabled: false, maxKib: 0 });
  assert.ok(opened.open);
  assert.ok(opened.running <= opened.parallel);
  const done = await finished(ids);
  assert.deepEqual(
    done.map((j) => j.error || j.state),
    Array(5).fill('done')
  );
  for (const job of done) {
    assert.equal(dirname(job.path), folderPath);
    assert.ok((await stat(job.path)).size > 0);
  }
  await until(
    async () => (await list())[0].itemIds.length === 5,
    'Five media in selected playlist'
  );
  const kept = (await list())[0].itemIds;
  assert.equal((await list()).length, 1);
  assert.deepEqual([...kept].sort(), [...ids].sort());
  await page.locator('.transfer-title').first().click();
  await modal.getByText(i.measured, { exact: true }).waitFor();
  assert.match(await modal.locator('.tools-box').innerText(), /360p/);
  await close();
  console.log('04 · FFprobe reports the actual 360p file in transfer details');
  // Exercise the WebView's receipt filter without bringing the test window to
  // the foreground. The native pipe is covered separately in chrome-native.
  const openLot = (jobIds) =>
    page.evaluate(
      (jobIds) =>
        window.dispatchEvent(
          new CustomEvent('kava:receipt', { detail: { id: jobIds[0], jobIds } })
        ),
      jobIds
    );
  const rowCount = (n) =>
    until(
      async () => (await page.locator('.transfer-title').count()) === n,
      'Expected exactly ' + n + ' visible transfers'
    );
  await openLot([ids[1], ids[2]]);
  await rowCount(2);
  await openLot([ids[0]]);
  await rowCount(1);
  await byLabel(i.seeAll).click();
  await rowCount(5);
  console.log('07 · Two receipt filters then all five transfers');
  const homonym = await edit({
    action: 'collect',
    name: 'Atelier',
    ids: [kept[1]]
  });
  assert.notEqual(homonym.id, target.id);
  assert.deepEqual(
    (await list()).find((p) => p.id === target.id).itemIds,
    kept
  );
  const source = address('two.html');
  const associate = (playlistId, ids) =>
    invoke('intake_link_collection', { url: source, playlistId, ids });
  await associate(target.id, ids);
  await assert.rejects(associate(homonym.id, [kept[1]]));
  const manual = [...kept].reverse();
  await edit({ action: 'order', id: target.id, ids: manual });
  console.log(
    '06/09/12/13 · policy persisted, released after restart, verified five outputs and two memberships'
  );
  const cleared = await invoke('queue_control_batch', { ids, action: 'clear' });
  assert.equal(cleared, 5);
  assert.equal((await queue()).length, 0);
  const copies = await invoke('library_get_items');
  assert.ok(kept.every((id) => copies.some((item) => item.id === id)));
  await lab.stop();
  await start();
  const input = page.locator('input[type=url]').first();
  const dialog = page.getByRole('dialog');
  await input.fill(address(clips[0]));
  await dialog
    .locator('.standard-options button')
    .filter({ hasText: 'MP4' })
    .first()
    .click();
  await byLabel(i.playCopy, dialog).waitFor();
  assert.ok(await dialog.locator('footer .primary').isDisabled());
  await byLabel(i.otherVersion, dialog).click();
  await until(
    async () => await dialog.locator('footer .primary').isEnabled(),
    'Explicit second version unavailable'
  );
  await close();
  assert.equal((await queue()).length, 0);
  console.log('05 · clearing transfer history preserved library identities');
  const stale = await enqueue({
    ...payload('sample.mp4'),
    formatId: 'removed-format',
    meta: { title: 'Retry verification' }
  });
  const staleJob = (await finished([stale]))[0];
  assert.equal(staleJob.state, 'error');
  await edit({ action: 'rename', id: target.id, name: 'Atelier bis' });
  await lab.stop();
  await start();
  await page.locator('.transfer-title').first().click();
  const issue = page.getByRole('dialog');
  await byLabel(i.previewReport, issue).click();
  await issue.locator('pre').waitFor();
  const report = await issue.locator('pre').innerText();
  assert.doesNotMatch(
    report,
    /https?:|[A-Z]:\\|127\.0\.0\.1|Retry verification|Films|Atelier|removed-format/i
  );
  console.log(
    '68 · native diagnostic preview excludes title, source, path and selector'
  );
  await byLabel(i.retryQuality, issue).click();
  await byLabel(i.createProfile, issue).waitFor();
  assert.equal(
    await issue.getByLabel(i.folderTarget, { exact: true }).inputValue(),
    folder.id
  );
  assert.equal(
    await issue.getByLabel(i.playlist, { exact: true }).inputValue(),
    target.id
  );
  assert.match(
    await issue.locator('.standard-options [aria-pressed=true]').innerText(),
    /MP4/
  );
  assert.equal((await queue()).length, 1);
  await issue.locator('footer .primary').click();
  await until(
    async () => (await queue()).length === 2,
    'Missing replacement transfer'
  );
  const fresh = (await queue()).find((j) => j.id !== stale);
  const replacement = (await finished([fresh.id]))[0];
  assert.equal(replacement.state, 'done');
  assert.equal(dirname(replacement.path), folderPath);
  await until(
    async () =>
      (await list())
        .find((p) => p.id === target.id)
        .itemIds.includes(replacement.id),
    'Replacement added to renamed playlist'
  );
  console.log(
    '11 · unavailable format, review before retry, destination survived a rename and restart'
  );
  const renamed = (await list()).find((p) => p.id === target.id);
  assert.equal(renamed.name, 'Atelier bis');
  assert.deepEqual(renamed.itemIds, [...manual, replacement.id]);
  const linked = () => invoke('intake_collection', { url: source });
  assert.deepEqual(await linked(), {
    url: source,
    playlistId: target.id,
    order: ids
  });
  await associate(target.id, [ids[0], replacement.id]);
  assert.deepEqual((await linked()).order, [...ids, replacement.id]);
  assert.deepEqual(
    (await list()).find((p) => p.id === target.id),
    renamed
  );
  console.log(
    '14 · rename and homonym, retained local order distinct from source order'
  );
  const feed = (url) => invoke('intake_feed', { url });
  assert.match(await feed(address('feed.xml')), /Atelier/);
  await assert.rejects(feed(address('unsafe.xml')), /XML/);
  const count = server.received.length;
  await assert.rejects(feed(address('feed.xml') + '?access_token=synthetic'));
  assert.equal(count, server.received.length);
  console.log(
    '15 · local RSS transport rejects tokens before request and forbids external XML declarations'
  );
  const multi = await invoke('analyze_url', { payload: { url: source } });
  assert.equal(multi.ok, true);
  const parts = multi.playlist.entries;
  assert.deepEqual(
    parts.map((e) => e.index),
    [1, 2]
  );
  assert.notEqual(parts[0].id, parts[1].id);
  await schedule(policy);
  const pick = parts[1];
  const old = await enqueue({
    ...payload('two.html'),
    formatId: 'removed-format',
    meta: { title: 'Second clip', videoId: pick.id }
  });
  await lab.stop();
  // Seed just one independently failed clip in the offline, disposable lab.
  // No test account or public site is needed for a real reanalysis and retry.
  const dbPath = join(lab.dir, 'kava.db');
  assert.equal(await realpath(dbPath), dbPath);
  assert.equal(
    await readFile(join(lab.dir, '.kava-synthetic-ui'), 'utf8'),
    'offline'
  );
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    assert.equal(
      db
        .prepare(
          "UPDATE downloads SET status='error',error_code='FORMAT_UNAVAILABLE',playlist_items='2' WHERE id=? AND status='queued' AND video_id=?"
        )
        .run(old, pick.id).changes,
      1
    );
  } finally {
    db.close();
  }
  await start();
  await assert.rejects(
    invoke('intake_retry_part', {
      job: old,
      part: 1,
      payload: { ...payload('two.html'), meta: { videoId: parts[0].id } }
    }),
    /RETRY_UNAVAILABLE/
  );
  const previous = (await queue()).length;
  await page
    .getByRole('article', { name: 'Second clip' })
    .locator('.transfer-title')
    .click();
  const retry = page.getByRole('dialog');
  await byLabel(i.retryQuality, retry).click();
  // A generic HTML5 source now has an identity and its own stream choices.
  // A retry must open only that player's quality selector, never its siblings.
  assert.match(pick.id, /^kava-html5-v1-/);
  assert.ok(pick.formats?.some((format) => format.kind === 'progressive'));
  await byLabel(i.createProfile, retry).waitFor();
  assert.equal(await retry.locator('.remote-track').count(), 0);
  assert.match(
    await retry.locator('.standard-options [aria-pressed=true]').innerText(),
    /MP4/
  );
  assert.equal(
    await retry.getByLabel(i.folderTarget, { exact: true }).inputValue(),
    folder.id
  );
  assert.equal(
    await retry.getByLabel(i.playlist, { exact: true }).inputValue(),
    target.id
  );
  assert.equal((await queue()).length, previous);
  await retry.locator('footer .primary').click();
  await until(
    async () => (await queue()).length === previous + 1,
    'Missing second clip in the queue'
  );
  const part = (await queue()).find((j) => j.state === 'queued');
  assert.equal(part.video_id, pick.id);
  assert.equal(part.playlist_items, '2');
  assert.ok(!part.playlist_total);
  const offset = server.received.length;
  await schedule({ ...policy, enabled: false, maxKib: 0 });
  assert.equal((await finished([part.id]))[0].state, 'done');
  const requested = server.received.slice(offset).map((r) => r.name);
  assert.ok(requested.includes(clips[1]));
  assert.ok(!requested.includes(clips[0]));
  console.log(
    '11 · second clip reanalyzed and received alone from a two-player page'
  );
  assert.deepEqual(messages, []);
} finally {
  server?.close();
  await lab.dispose();
}
