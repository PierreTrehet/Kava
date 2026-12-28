import test from 'node:test';
import assert from 'node:assert/strict';
import {
  orderFromSource,
  moveIntoGroup,
  pendingImport,
  storageTotals,
  allowance
} from '../src/lib/libraryRules.ts';
import { m3uEntries } from '../src/lib/curation.ts';
import * as rules from '../src/lib/libraryRules.ts';

test('reestablish known source order, preserving locally added and missing titles', () => {
  assert.deepEqual(
    orderFromSource(
      ['c', 'manual', 'b', 'unresolved', 'a'],
      ['a', 'b', 'gone', 'c', 'c']
    ),
    ['a', 'b', 'c', 'manual', 'unresolved']
  );
  assert.deepEqual(orderFromSource(['b', 'a'], []), ['b', 'a']);
});
test('storage counts a local copy once and budgets both defaults on a shared volume', () => {
  const local = { id: 'l', path: 'D:/Mix.mp4', sizeBytes: 500 };
  const ref = { id: 'b', path: 'D:\\MIX.mp4', sizeBytes: 500 };
  const link = {
    id: 'v',
    kind: 'video',
    path: '',
    savedLink: true,
    webpageUrl: 'https://example.com',
    durationSec: 100
  };
  const track = { ...link, id: 'm', durationSec: 0, kind: 'audio' };
  const totals = storageTotals([
    local,
    ref,
    link,
    track,
    { ...local, path: 'D:/tmp.mp3', savedLink: true, sizeBytes: 900 },
    { ...local, id: 'x', path: 'D:/Missing.mp4', missing: true }
  ]);
  assert.equal(totals.copies, 900);
  assert.equal(totals.originals, 500);
  assert.equal(totals.online, 2);
  const cost = allowance([link, track], {
    audio: 5000,
    video: 5000,
    shared: true
  });
  assert.equal(cost.enough, false);
  assert.equal(cost.estimated, 1);
  assert.equal(cost.unknown, 1);
  assert.equal(
    allowance([track], { audio: null, video: null }).enough,
    undefined
  );
  assert.equal(allowance([local], { audio: null, video: null }).enough, true);
});

test('a relinked import does not become a removable copy just because it has a saved link', () => {
  const items = [
    { id: 'author', path: 'C:/audio.flac', savedLink: true, sizeBytes: 700 },
    { id: 'copy', path: 'C:/offline.m4a', savedLink: true, sizeBytes: 200 }
  ];
  const totals = storageTotals(items, ['copy']);
  assert.equal(totals.originals, 700);
  assert.equal(totals.copies, 200);
});

test('groups are independent of playlist and source identities', () => {
  const all = [
    { id: 'first', title: 'First', playlists: ['a', 'b'] },
    { id: 'last', title: 'Last', playlists: ['c'] }
  ];
  const next = moveIntoGroup(all, 'last', 'a');
  assert.deepEqual(
    next.map((g) => g.playlists),
    [['b'], ['c', 'a']]
  );
  assert.deepEqual(
    moveIntoGroup(next, null, 'a').map((g) => g.playlists),
    [['b'], ['c']]
  );
  assert.deepEqual(all[0].playlists, ['a', 'b']);
  assert.deepEqual(moveIntoGroup(next, 'last', 'a'), next);
});
test('a pending title resolves only when a unique file matches and keeps its original position', () => {
  const rows = [
    { id: 'a', label: 'a.mp3' },
    { reason: 'missing', label: 'Été.mp3' },
    { id: 'a', label: 'a.mp3' },
    { reason: 'network', label: 'Adresse externe ignorée' },
    { id: 'c', label: 'c.mp3' }
  ];
  const files = [
    { id: 'a', path: 'T:/a.mp3' },
    { id: 'b', path: 'T:/été.mp3' },
    { id: 'c', path: 'T:/c.mp3' }
  ];
  const r = pendingImport(rows, files);
  assert.deepEqual(r.ids, ['a', 'b', 'c']);
  assert.equal(r.duplicates, 1);
  assert.equal(r.ignored, 1);
  assert.equal(r.missing, 0);
  const two = pendingImport(rows, [...files, { id: 'v', path: 'U:/Été.mp3' }]);
  assert.equal(two.missing, 1);
  assert.equal(two.rows[1].reason, 'ambiguous');
  assert.deepEqual(two.ids, ['a', 'c']);
  assert.deepEqual(rows[1], { reason: 'missing', label: 'Été.mp3' });
});

test('pending M3U8 retries resolve relative homonyms against the original folder, even after a restart', () => {
  const directory = 'D:\\Ma musique\\Sélections';
  const input =
    '#EXTM3U\n../concert/Été.mp3\n..\\Studio\\ÉTÉ.mp3\n../concert/Été.mp3\nhttps://example.org/private?token=value';
  const rows = m3uEntries(input, directory + '\\Août.m3u8', []);
  const concert = {
    id: 'concert',
    path: 'd:/Ma musique/concert/Été.mp3'.normalize('NFD')
  };
  const studio = { id: 'studio', path: 'D:/MA MUSIQUE/Studio/été.mp3' };
  const first = pendingImport(rows, [concert], directory);
  assert.deepEqual(first.ids, ['concert']);
  assert.equal(first.missing, 1);
  assert.equal(first.ignored, 1);
  assert.equal(first.duplicates, 1);
  assert.equal(first.rows[1].reason, 'missing');
  assert.equal(JSON.stringify(first.rows).includes('private'), false);
  const saved = JSON.parse(JSON.stringify({ rows: first.rows, directory }));
  const retry = pendingImport(saved.rows, [studio, concert], saved.directory);
  assert.deepEqual(retry.ids, ['concert', 'studio']);
  assert.equal(retry.missing, 0);
  assert.equal(retry.duplicates, 1);
  assert.deepEqual(pendingImport(rows, [studio, concert], directory), retry);
});

test('pending M3U8 never substitutes another folder, including absolute paths and offline disks', () => {
  const studio = { id: 'studio', path: 'D:/Studio/Été.mp3' };
  const concert = { id: 'concert', path: 'Z:/concert/Été.mp3', missing: true };
  const input = 'Z:/concert/Été.mp3\nD:/Studio/Été.mp3';
  const rows = m3uEntries(input, 'D:/Listes/A.m3u8', [concert, studio]);
  const first = pendingImport(rows, [concert, studio]);
  assert.equal(first.missing, 1);
  assert.equal(first.duplicates, 0);
  assert.deepEqual(first.ids, ['studio']);
  assert.deepEqual(
    pendingImport(first.rows, [{ ...concert, missing: false }, studio]).ids,
    ['concert', 'studio']
  );
  assert.equal(
    pendingImport([{ label: '../concert/Été.mp3' }], [studio]).missing,
    1
  );
  assert.equal(
    pendingImport(
      [{ label: '../concert/Été.mp3' }, { label: 'Été.mp3' }],
      [studio],
      'D:/Listes'
    ).missing,
    2
  );
});

test('a bare M3U8 filename waits for its own folder across save and restart', async () => {
  const directory = 'D:/Concert';
  const studio = { id: 'studio', path: 'D:/Studio/Intro.wav' };
  const concert = { id: 'concert', path: 'D:/Concert/Intro.wav' };
  const rows = m3uEntries('#EXTM3U\nIntro.wav', directory + '/Mix.m3u8', [
    studio
  ]);
  assert.equal(rows[0].reason, 'missing');
  const first = pendingImport(rows, [studio], directory);
  assert.deepEqual(first.ids, []);
  assert.equal(first.missing, 1);
  const edits = [];
  let pending;
  const operations = {
    edit: async (change) => {
      edits.push(change);
      return { id: 'created' };
    },
    persist: (next) => {
      pending = JSON.parse(JSON.stringify(next));
    }
  };
  await rules.savePendingImport({
    ...operations,
    draft: { id: 'draft', directory, rows, name: 'Mix' },
    preview: first,
    previous: []
  });
  assert.deepEqual(edits, []);
  const [draft] = pending;
  const retry = (items) => pendingImport(draft.rows, items, draft.directory);
  assert.deepEqual(retry([studio]).ids, []);
  const complete = retry([studio, concert]);
  assert.deepEqual(complete.ids, ['concert']);
  assert.equal(complete.missing, 0);
  await rules.savePendingImport({
    ...operations,
    draft,
    preview: complete,
    previous: pending
  });
  assert.deepEqual(edits, [
    { action: 'collect', name: 'Mix', ids: ['concert'] }
  ]);
  assert.deepEqual(pending, []);
});

test('an oversized pending import or a full store fails before creating or changing a playlist', async () => {
  const draft = { id: 'draft', name: 'Mix', rows: [] };
  const preview = pendingImport(
    [{ label: 'x.mp3' }, { label: 'y.mp3' }],
    [{ id: 'x', path: 'D:/x.mp3' }]
  );
  const previous = [
    { id: 'old', name: 'Old', rows: [{ label: 'a'.repeat(900000) }] }
  ];
  const writes = [];
  const options = {
    draft,
    preview,
    previous,
    tooMany: 'too many',
    edit: async (change) => {
      writes.push(change);
      return { id: 'created' };
    },
    persist: () => {
      throw new Error('quota');
    }
  };
  await assert.rejects(() => rules.savePendingImport(options), /too many/);
  await assert.rejects(
    () =>
      rules.savePendingImport({
        ...options,
        current: { id: 'current', itemIds: [] }
      }),
    /too many/
  );
  await assert.rejects(
    () => rules.savePendingImport({ ...options, previous: [] }),
    /quota/
  );
  assert.deepEqual(writes, []);
});

test('partial import retries preserve order, unrelated additions and the linked playlist', async () => {
  const files = [
    { id: 'a', path: 'D:/Mix/a.mp3' },
    { id: 'b', path: 'D:/Mix/b.mp3' }
  ];
  const draft = {
    id: crypto.randomUUID(),
    directory: 'D:/Mix',
    name: 'Mix',
    rows: [
      { label: 'b.mp3' },
      { label: 'a.mp3' },
      { label: 'ignored', reason: 'network' }
    ]
  };
  const previous = [{ id: 'old', name: 'Old', rows: [] }];
  const writes = [];
  let saved = previous;
  const options = {
    draft,
    preview: pendingImport(draft.rows, [files[0]], draft.directory),
    previous,
    tooMany: 'too many',
    persist: (pending) => {
      saved = pending;
    },
    edit: async (change) => {
      writes.push(change);
      return { id: 'created' };
    }
  };
  await assert.rejects(
    () =>
      rules.savePendingImport({
        ...options,
        edit: async () => {
          throw new Error('failed');
        }
      }),
    /failed/
  );
  assert.deepEqual(saved, previous);
  assert.equal(await rules.savePendingImport(options), 'created');
  assert.equal(saved[0].playlistId, 'created');
  assert.equal(saved[0].directory, 'D:/Mix');
  assert.equal(saved[0].rows.length, 2);
  const pending = saved[0];
  assert.equal(
    await rules.savePendingImport({
      ...options,
      previous: saved,
      draft: pending,
      current: { id: 'created', itemIds: ['a', 'new'] },
      preview: pendingImport(pending.rows, files, pending.directory)
    }),
    'created'
  );
  assert.deepEqual(writes, [
    { action: 'collect', name: 'Mix', ids: ['a'] },
    { action: 'add', id: 'created', ids: ['b'] },
    { action: 'order', id: 'created', ids: ['b', 'a', 'new'] }
  ]);
  assert.deepEqual(saved, previous);
});
