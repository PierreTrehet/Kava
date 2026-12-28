// A saved post must never attach the video that took a different ID's place.
import { startLab, generate, fixtureServer, until } from './windows-lab.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
const lab = await startLab();
let server, page;
const invoke = (cmd, args = {}) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [cmd, args]
  );
try {
  const root = join(lab.dir, 'synthetic');
  await mkdir(root);
  for (const i of [1, 2])
    generate(root, [
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=12:duration=4',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=' + i * 340 + ':duration=4',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-threads',
      '2',
      '-c:a',
      'aac',
      'film' + i + '.mp4'
    ]);
  await writeFile(
    join(root, 'post.html'),
    '<title>Atelier</title><video src="film1.mp4"></video><video src="film2.mp4"></video>'
  );
  server = await fixtureServer(root);
  page = await lab.start();
  await page.locator('.kava-rail').waitFor();
  const url = server.origin + '/post.html';
  const report = await invoke('analyze_url', { payload: { url } });
  const [a, b] = report.playlist.entries;
  assert.equal(b.index, 2);
  assert.notEqual(a.id, b.id);
  const link = {
    url,
    part: 2,
    title: 'Vidéo choisie',
    videoId: b.id,
    kind: 'video'
  };
  const { id } = await invoke('online_save', { link });
  await invoke('library_set_favorite', { id, favorite: true });
  // The HTML extractor still reports post-2 at the second position, even
  // though it now points to film1. URL query rotation must not change identity.
  await writeFile(
    join(root, 'post.html'),
    '<title>Atelier</title><video src="film2.mp4?expires=123"></video><video src="film1.mp4"></video>'
  );
  const swapped = (await invoke('analyze_url', { payload: { url } })).playlist
    .entries;
  assert.equal(
    swapped[0].id,
    b.id,
    'The saved identity must follow the media, even after a swap'
  );
  assert.equal(swapped[1].id, a.id);
  assert.match(b.id, /^kava-html5-v1-[a-f0-9]{64}$/);
  const same = await invoke('online_save', { link: { ...link, part: 1 } });
  assert.equal(
    same.id,
    id,
    'The same source at a different position must reuse the card'
  );
  const openStart = server.received.length;
  const streamed = await invoke('online_open', { id });
  await invoke('online_close', { id: streamed.id });
  const opened = server.received.slice(openStart).map((x) => x.name);
  assert.ok(
    opened.includes('film2.mp4') && !opened.includes('film1.mp4'),
    JSON.stringify(opened)
  );
  console.log(
    'PASS source selection follows the original clip after a DOM reorder without keeping a signed query'
  );
  await writeFile(
    join(root, 'post.html'),
    '<title>Atelier</title><video src="film2.mp4?token=first"></video><video src="film2.mp4?token=second"></video>'
  );
  await assert.rejects(invoke('online_open', { id }), /chang|ambigu/i);
  const ambiguous = await invoke('analyze_url', { payload: { url } });
  assert.equal(
    ambiguous.ok,
    false,
    'Never fall back to the first of two indistinguishable videos'
  );
  assert.equal(ambiguous.reason, 'SOURCE_CHANGED');
  await writeFile(
    join(root, 'post.html'),
    '<title>Atelier</title><video src="film1.mp4"></video>'
  );
  const before = server.received.length;
  await assert.rejects(
    invoke('online_open', { id }),
    /chang|piste|publication/i
  );
  const job = async (key = id) =>
    until(
      async () => {
        const line = (await invoke('get_queue_snapshot')).jobs.find(
          (row) => row.id === key
        );
        return line && ['done', 'error'].includes(line.state) && line;
      },
      'post did not finish',
      45000
    );
  await invoke('online_offline', { id });
  const wrong = await job();
  assert.equal(
    wrong.state,
    'error',
    'Never attach part 2 if its video ID differs'
  );
  assert.equal(wrong.error, 'SOURCE_CHANGED');
  assert(
    !server.received
      .slice(before)
      .some(
        (event) => /film[12]\.mp4/.test(event.name) && event.method === 'GET'
      ),
    'Do not request a replacement clip'
  );
  assert.ok(!(await invoke('library_get_items')).find((e) => e.id === id).path);
  console.log('PASS stale part refused for playback and for offline copy');
  await copyFile(join(root, 'film2.mp4'), join(root, 'restored.mp4'));
  await writeFile(
    join(root, 'post.html'),
    '<title>Atelier</title><video src="restored.mp4"></video><video src="film1.mp4"></video>'
  );
  const restored = (await invoke('analyze_url', { payload: { url } })).playlist
    .entries[0];
  assert.notEqual(restored.id, b.id);
  await invoke('online_replace', { id, url, part: 1, videoId: restored.id });
  const retry = server.received.length;
  await invoke('queue_control_batch', { ids: [id], action: 'retry' });
  assert.equal((await job()).state, 'error');
  assert.equal(
    server.received.length,
    retry,
    'Do not reuse the stale job after replacing a reference'
  );
  const resumed = server.received.length;
  await invoke('online_offline', { id });
  const ok = await job();
  assert.equal(
    ok.state,
    'done',
    'Explicit repair should permit the new selection'
  );
  const requested = server.received.slice(resumed).map((r) => r.name);
  assert.ok(
    requested.includes('restored.mp4') && !requested.includes('film1.mp4')
  );
  const rows = await invoke('library_get_items');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, id);
  assert.ok(rows[0].path);
  assert.equal(rows[0].part, 1);
  assert.ok((await invoke('library_get_favorites')).includes(id));
  console.log(
    'PASS repaired selection, correct clip only, original card and favorite retained'
  );
  const batchUrl = server.origin + '/batch.html';
  await writeFile(
    join(root, 'batch.html'),
    '<title>Lot</title><video src="film2.mp4"></video><video src="film1.mp4"></video>'
  );
  const playlist = {
    title: 'Les deux vidéos',
    entries: [a, b].map((e) => ({
      index: e.index,
      url: batchUrl,
      videoId: e.id
    }))
  };
  const startBatch = server.received.length;
  const task = await invoke('enqueue_download', {
    payload: { url: batchUrl, target: 'video', videoFmt: 'mp4', playlist }
  });
  const result = await job(task.id);
  assert.equal(result.state, 'done', JSON.stringify(result));
  const media = server.received
    .slice(startBatch)
    .filter((e) => e.method === 'GET' && /^film/.test(e.name))
    .map((e) => e.name);
  assert.deepEqual([...new Set(media)], ['film1.mp4', 'film2.mp4']);
  console.log(
    'PASS batch resolved and saved in the selected order even after the page order changed'
  );
  // If one clip disappears, validate the entire batch before touching either file.
  await writeFile(
    join(root, 'short.html'),
    '<title>Lot</title><video src="film2.mp4"></video>'
  );
  const partialStart = server.received.length;
  const partial = await invoke('enqueue_download', {
    payload: {
      url: server.origin + '/short.html',
      target: 'video',
      videoFmt: 'mp4',
      playlist
    }
  });
  const rejected = await job(partial.id);
  assert.equal(rejected.state, 'error');
  assert(
    !server.received
      .slice(partialStart)
      .some((e) => e.method === 'GET' && /^film/.test(e.name))
  );
  console.log(
    'PASS a missing batch member stops the whole selection before media requests'
  );
  // An access failure must not cause a fallback to a similarly named clip.
  const blockedUrl = server.origin + '/blocked.html';
  await writeFile(
    join(root, 'blocked.html'),
    '<title>Extrait</title><video src="film1.mp4"></video><video src="film2.mp4"></video>'
  );
  const blocked = (
    await invoke('online_save', {
      link: { ...link, url: blockedUrl, part: 1, videoId: a.id }
    })
  ).id;
  server.forbidden.add('film1.mp4');
  const deniedStart = server.received.length;
  await invoke('online_offline', { id: blocked });
  assert.equal((await job(blocked)).state, 'error');
  const denied = server.received
    .slice(deniedStart)
    .filter((e) => e.method === 'GET')
    .map((e) => e.name);
  assert(denied.includes('film1.mp4'), JSON.stringify(denied));
  assert(!denied.includes('film2.mp4'), JSON.stringify(denied));
  assert(
    denied.filter((n) => n === 'blocked.html').length <= 2,
    JSON.stringify(denied)
  );
  assert.ok(
    !(await invoke('library_get_items')).find((e) => e.id === blocked).path
  );
  console.log(
    'PASS HTTP 403 leaves the card untouched and never falls back to another clip'
  );
} finally {
  server?.close();
  await lab.dispose();
}
