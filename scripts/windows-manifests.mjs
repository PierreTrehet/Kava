// Check master playlists without downloading a single segment or key.
import { startLab, fixtureServer } from './windows-lab.mjs';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const lab = await startLab();
let server, page;
try {
  const root = join(lab.dir, 'synthetic');
  await mkdir(root);
  const save = (name, text) => writeFile(join(root, name), text);
  const master = (...children) =>
    '#EXTM3U\n' +
    children
      .map((child) => '#EXT-X-STREAM-INF:BANDWIDTH=300000\n' + child + '\n')
      .join('');
  const leaf =
    '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:8\n#EXT-X-MEDIA-SEQUENCE:4\n#EXTINF:8,\nnever.ts\n';
  await save('vod.m3u8', leaf + '#EXT-X-ENDLIST\n');
  await save('live.m3u8', leaf);
  await save(
    'protected.m3u8',
    '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="never.key"\n' +
      leaf.slice(8) +
      '#EXT-X-ENDLIST\n'
  );
  await save('relay.m3u8', master('live.m3u8'));
  await save('live-master.m3u8', master('vod.m3u8', 'relay.m3u8'));
  await save('locked-master.m3u8', master('vod.m3u8', 'protected.m3u8'));
  await save('both.m3u8', master('live.m3u8', 'protected.m3u8'));
  await save('active.mpd', '<MPD type="dynamic"><Period/></MPD>');
  await save(
    'protected.mpd',
    '<MPD><Period><ContentProtection/></Period></MPD>'
  );
  await save('never.ts', 'no media');
  await save('never.key', 'no key');
  server = await fixtureServer(root);
  page = await lab.start();
  await page.locator('.kava-rail').waitFor();
  const invoke = (cmd, args = {}) =>
    page.evaluate(
      ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
      [cmd, args]
    );
  for (const file of [
    'live-master.m3u8',
    'active.mpd',
    'locked-master.m3u8',
    'both.m3u8',
    'protected.mpd'
  ]) {
    const link = {
      url: server.origin + '/' + file,
      kind: 'video',
      title: file
    };
    const { id } = await invoke('online_save', { link });
    const isLive = ['live-master.m3u8', 'active.mpd'].includes(file);
    if (isLive) {
      const opened = await invoke('online_open', { id });
      assert.equal(opened.live, true, file + ' should be labelled live');
      await invoke('online_close', { id: opened.id });
    } else await assert.rejects(invoke('online_open', { id }), /protég/i);
    await assert.rejects(
      invoke('online_offline', { id }),
      isLive ? /direct/i : /protég/i
    );
    assert.equal((await invoke('get_queue_snapshot')).jobs.length, 0);
    assert.ok((await invoke('online_list')).some((e) => e.id === id));
    console.log(
      'PASS',
      file,
      isLive
        ? 'live label, VOD copy refused'
        : 'protection recognized without transfer'
    );
  }
  assert.ok(server.received.every((e) => !e.name.startsWith('never.')));
} finally {
  server?.close();
  await lab.dispose();
}
