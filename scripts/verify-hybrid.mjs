// Requires the synthetic, isolated catalog created by windows-streaming.mjs.
import assert from 'node:assert/strict';
import { rename, stat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { generate, until } from './windows-lab.mjs';

export async function verifyHybrid({
  page,
  lab,
  invoke,
  play,
  stopVideo,
  saved,
  list,
  root,
  address
}) {
  const item = async (id) =>
    (await invoke('library_get_items')).find((i) => i.id === id);
  const position = (id) =>
    page.evaluate(
      (id) =>
        JSON.parse(
          localStorage.getItem('kava.media.positions.v1') || '[]'
        ).find((v) => v.id === id)?.position,
      id
    );
  const inList = async (id) =>
    (await invoke('library_get_playlists'))
      .find((p) => p.id === list.id)
      ?.itemIds.includes(id);
  const { id, title, url } = saved['sample.mp4'];
  const path = (await item(id)).path;
  const changed = address('sample.mp4?revision=2');
  assert.ok(path.startsWith(lab.dir));
  generate(root, [
    '-i',
    'sample.mp4',
    '-frames:v',
    '1',
    '-vf',
    'scale=96:54',
    'cover.png'
  ]);
  const artwork = await invoke('organizer_artwork', {
    path: join(root, 'cover.png')
  });
  await invoke('organizer_edit', {
    changes: [[id, { title: title + ' corrigé', artwork, tags: ['Atelier'] }]]
  });
  await invoke('online_replace', { id, url: changed });
  await invoke('storage_evict');
  const repaired = await item(id);
  assert.equal(repaired.title, title + ' corrigé');
  assert.equal(repaired.artworkPath, artwork);
  assert.equal(repaired.webpageUrl, changed);
  assert.equal(repaired.path, path);
  assert.equal(await inList(id), true);
  assert.ok((await invoke('library_get_favorites')).includes(id));
  assert.ok((await position(id)) > 15);
  await assert.rejects(
    invoke('online_drop_copy', { id, expectedPath: path + '.other' })
  );
  await assert.rejects(
    invoke('online_replace', { id, url: saved['sample.mpd'].url })
  );
  await assert.rejects(invoke('online_forget', { id: saved['sample.mpd'].id }));
  assert.ok((await stat(path)).size > 0);
  await invoke('online_forget', { id });
  const detached = await item(id);
  assert.ok(!detached.savedLink && !detached.webpageUrl);
  assert.equal(detached.path, path);
  assert.ok((await stat(path)).size > 0);
  const linked = await invoke('online_save', {
    link: { title, url, kind: 'video' },
    attachId: id
  });
  assert.equal(linked.id, id);
  // Even a path match is insufficient after the copy has changed.
  const size = (await stat(path)).size;
  const late = new Date(Date.now() + 5000);
  await utimes(path, late, late);
  await assert.rejects(
    invoke('online_drop_copy', { id, expectedPath: path }),
    /changé/i
  );
  assert.equal((await stat(path)).size, size);
  assert.equal((await item(id)).path, path);
  console.log('PASS modified offline file protected at its original path');
  // Move only our own generated file. This exercises the missing-copy path
  // without putting synthetic videos into the user's Windows recycle bin.
  await rename(path, join(lab.dir, 'held.bin'));
  await invoke('online_drop_copy', { id, expectedPath: path });
  const remote = await item(id);
  assert.ok(!remote.path && remote.savedLink && remote.webpageUrl === url);
  assert.equal(remote.artworkPath, artwork);
  assert.equal(remote.title, title + ' corrigé');
  assert.equal(await inList(id), true);
  assert.ok((await invoke('library_get_favorites')).includes(id));
  assert.ok((await position(id)) > 15);
  assert.equal((await invoke('library_get_items')).length, 4);
  console.log(
    'PASS source repair, collision protection, forget, reattach and detach missing copy'
  );
  for (const file of ['sample.m3u8', 'sample.mpd']) {
    const { id, title } = saved[file];
    await play(title, 'video');
    const video = page.locator('video');
    await video.evaluate((el) => {
      el.currentTime = 11;
    });
    await page.waitForFunction(
      () => document.querySelector('video').currentTime > 11.35
    );
    await stopVideo();
    await until(
      async () => (await position(id)) > 10,
      'No bookmark for ' + file
    );
    await play(title, 'video');
    await page.waitForFunction(
      () => document.querySelector('video')?.currentTime > 10,
      null,
      { timeout: 4500 }
    );
    await invoke('online_offline', { id });
    await stopVideo();
    const copy = await until(
      async () => {
        const i = await item(id);
        if (i?.path) return i;
        const failed = (await invoke('get_queue_snapshot')).jobs.find(
          (j) => j.id === id && j.status === 'error'
        );
        if (failed) return { failed };
      },
      'No finalized copy of ' + file,
      48000
    );
    if (copy.failed)
      throw Error(
        file + ' download error ' + JSON.stringify(copy.failed).slice(-1000)
      );
    assert.ok(copy.path.startsWith(lab.dir));
    const report = await invoke('organizer_inspect', { id, checksum: true });
    assert.ok(
      report.audio &&
        report.height === 360 &&
        Math.abs(report.duration - 24) < 2,
      JSON.stringify(report)
    );
    assert.equal(await inList(id), true);
    assert.ok(copy.savedLink);
    await play(title, 'video');
    await page.waitForFunction(
      () => document.querySelector('video')?.currentTime > 10,
      null,
      { timeout: 4500 }
    );
    await stopVideo();
    console.log(
      'PASS online and offline resume',
      file,
      report.format,
      report.duration,
      report.size
    );
  }
}
