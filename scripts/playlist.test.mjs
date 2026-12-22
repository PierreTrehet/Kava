import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPlaylistChange } from '../src/lib/playlistChanges.ts';

const start = '2026-07-12T08:00:00Z';
const updatedAt = '2026-08-07T10:20:00Z';
const list = (id, itemIds) => ({ id, name: 'List ' + id, itemIds, createdAt: start, updatedAt: start });
const track = (id, playlistId) => ({
  id,
  playlistId,
  playlistName: playlistId && 'List ' + playlistId,
  title: 'Song ' + id
});

test('playlist edits keep membership exclusive, preserve order and only change affected media', () => {
  const lists = [list('a', ['one', 'two']), list('b', ['four'])];
  const entries = [track('one', 'a'), track('two', 'a'), track('three'), track('four', 'b')];
  const made = applyPlaylistChange(lists, entries, {
    action: 'create',
    name: 'Evening',
    id: 'c',
    ids: ['three', 'one', 'three'],
    updatedAt
  });
  assert.deepEqual(
    made.playlists.map((p) => p.itemIds),
    [['two'], ['four'], ['three', 'one']]
  );
  assert.equal(made.playlists[1], lists[1]);
  assert.equal(made.items[1], entries[1]);
  assert.equal(made.items[0].playlistName, 'Evening');
  assert.equal(entries[0].playlistId, 'a');
  const renamed = applyPlaylistChange(made.playlists, made.items, {
    action: 'rename',
    id: 'c',
    name: 'Morning',
    updatedAt
  });
  assert.equal(renamed.items[2].playlistName, 'Morning');
  const assigned = applyPlaylistChange(renamed.playlists, renamed.items, {
    action: 'assign',
    id: 'c',
    ids: ['two', 'three', 'two'],
    updatedAt
  });
  assert.deepEqual(assigned.playlists[2].itemIds, ['three', 'one', 'two']);
  const detached = applyPlaylistChange(assigned.playlists, assigned.items, {
    action: 'assign',
    id: null,
    ids: ['two'],
    updatedAt
  });
  assert.equal(detached.items[1].playlistId, undefined);
  const removed = applyPlaylistChange(detached.playlists, detached.items, {
    action: 'delete',
    id: 'c',
    name: 'Morning',
    updatedAt
  });
  assert.equal(removed.items.length, 4);
  assert.deepEqual(
    removed.items.map((t) => t.playlistId),
    [undefined, undefined, undefined, 'b']
  );
  assert.equal(removed.items[3], entries[3]);
});

test('legacy multiple assignments resolve to the next list when deleting the first one', () => {
  const older = list('x', ['1']);
  const other = list('y', ['1', '2']);
  const result = applyPlaylistChange([older, other], [track('1', 'x'), track('2', 'y')], {
    action: 'delete',
    id: 'x',
    name: 'List x',
    updatedAt
  });
  assert.deepEqual(
    result.items.map((t) => t.playlistName),
    ['List y', 'List y']
  );
  const noChange = applyPlaylistChange(result.playlists, result.items, {
    action: 'create',
    id: 'z',
    ids: [],
    name: 'New',
    updatedAt
  });
  assert.equal(noChange.items, result.items);
});
