import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPlaylistChange } from '../src/lib/playlistChanges.ts';
import { indexPlaylists, playlistQueue } from '../src/lib/playlistIndex.ts';

const track = (id, extra = {}) => ({
  id,
  title: id,
  kind: 'audio',
  path: id + '.mp3',
  ...extra
});
const list = (id, itemIds) => ({
  id,
  name: id,
  itemIds,
  updatedAt: 'before',
  createdAt: 'earlier'
});
test('add to a second playlist, reorder and remove from one list without changing the other', () => {
  const a = list('A', ['one', 'two']),
    b = list('B', ['three']);
  const entries = ['one', 'two']
    .map((id) => track(id, { playlistId: 'A', playlistName: 'A' }))
    .concat(track('three', { playlistId: 'B', playlistName: 'B' }));
  const add = applyPlaylistChange([a, b], entries, {
    action: 'add',
    id: 'B',
    ids: ['one', 'two', 'one'],
    updatedAt: 'later'
  });
  assert.deepEqual(
    add.playlists.map((p) => p.itemIds),
    [
      ['one', 'two'],
      ['three', 'one', 'two']
    ]
  );
  const order = applyPlaylistChange(add.playlists, add.items, {
    action: 'order',
    id: 'B',
    ids: ['two', 'one', 'three'],
    updatedAt: 'later'
  });
  assert.deepEqual(
    indexPlaylists(order.playlists, order.items).map((p) =>
      p.tracks.map((t) => t.id)
    ),
    [
      ['one', 'two'],
      ['two', 'one', 'three']
    ]
  );
  const remove = applyPlaylistChange(order.playlists, order.items, {
    action: 'exclude',
    id: 'A',
    ids: ['two'],
    updatedAt: 'later'
  });
  assert.deepEqual(
    remove.playlists.map((p) => p.itemIds),
    [['one'], ['two', 'one', 'three']]
  );
  assert.equal(remove.items[1].playlistId, 'B');
  assert.throws(() =>
    applyPlaylistChange(add.playlists, add.items, {
      action: 'order',
      id: 'B',
      ids: ['one', 'two'],
      updatedAt: 'later'
    })
  );
});
test('one edit applies checked and unchecked lists together, preserving untouched memberships and order', () => {
  const playlists = [
    list('A', ['one', 'two']),
    list('B', ['other']),
    list('C', ['two', 'one'])
  ];
  const items = ['one', 'two'].map((id) => track(id, { playlistId: 'A' }));
  const change = {
    action: 'classify',
    targets: { A: false, B: true },
    create: 'Éveil',
    id: 'new',
    name: 'Éveil',
    ids: ['two', 'one', 'two'],
    updatedAt: 'today'
  };
  assert.throws(() =>
    applyPlaylistChange(playlists, items, {
      ...change,
      targets: { A: false, missing: true }
    })
  );
  assert.deepEqual(playlists[0].itemIds, ['one', 'two']);
  const updated = applyPlaylistChange(playlists, items, change);
  assert.deepEqual(
    updated.playlists.map((l) => l.itemIds),
    [[], ['other', 'two', 'one'], ['two', 'one'], ['two', 'one']]
  );
  assert.equal(updated.playlists[2], playlists[2]);
  assert.deepEqual(
    updated.items.map((t) => t.playlistId),
    ['B', 'B']
  );
  const removed = applyPlaylistChange(updated.playlists, updated.items, {
    ...change,
    targets: { B: false },
    id: 'B',
    name: 'B',
    create: undefined
  });
  assert.deepEqual(
    removed.playlists.map((l) => l.itemIds),
    [[], ['other'], ['two', 'one'], ['two', 'one']]
  );
  assert.deepEqual(
    removed.items.map((t) => t.playlistId),
    ['C', 'C']
  );
});
test('play queue includes remote-only and skips offline disks', () => {
  assert.deepEqual(
    playlistQueue([
      track('local'),
      track('link', {
        savedLink: true,
        path: '',
        webpageUrl: 'https://example.org/post'
      }),
      track('gone', { missing: true })
    ]),
    ['local', 'link']
  );
});
