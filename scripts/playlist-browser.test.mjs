import test from 'node:test';
import assert from 'node:assert/strict';
import {
  indexPlaylists,
  browsePlaylists,
  playlistLetters,
  playlistQueue
} from '../src/lib/playlistIndex.ts';

const list = (id, name, modified) => ({
  id,
  name,
  updatedAt: '2026-07-0' + modified + 'T08:00:00Z'
});
const track = (playlistId, id, title, kind, durationSec) => ({
  playlistId,
  id,
  title,
  kind,
  durationSec,
  uploader: 'Émilie Joli',
  path: 'D:/' + title + '.mp4'
});
const items = [
  track('mixed', 'b', 'Cœurs en concert', 'audio', 25),
  track('mixed', 'd', 'Film en concert', 'video', 14),
  track('audio', 'a', 'Orage', 'audio', 81),
  track('videos', 'c', 'Jour', 'video', 12),
  track('mixed', 'e', 'Épisode', 'video', 10),
  track(undefined, 'free', 'Sans playlist', 'audio', 1)
];
const records = [
  list('mixed', 'À écouter', 1),
  list('audio', 'Été', 4),
  list('empty', '1970', 3),
  list('videos', 'Films', 2)
];
test('ordered rows and legacy assignments coexist without duplicating a shared recording', () => {
  const playlists = [
    { ...records[0], itemIds: ['e', 'a', 'b', 'a', 'missing'] },
    { ...records[1], itemIds: ['a'] },
    records[3]
  ];
  const result = indexPlaylists(playlists, items);
  assert.deepEqual(
    result.map((row) => row.tracks.map((item) => item.id)),
    [['e', 'a', 'b', 'd'], ['a'], ['c']]
  );
  assert.equal(result[0].seconds, 130);
});
const rows = () => indexPlaylists(records, items);
const search = (criteria, pins = []) =>
  browsePlaylists(
    rows(),
    { scope: 'all', sort: 'recent', query: '', ...criteria },
    new Set(pins),
    'fr'
  );
const ids = (criteria, pins) => search(criteria, pins).map((x) => x.entry.id);

test('playlist categories do not include empty or mixed lists in single-kind filters', () => {
  assert.deepEqual(ids({ scope: 'audio' }), ['audio']);
  assert.deepEqual(ids({ scope: 'video' }), ['videos']);
  assert.deepEqual(ids({ scope: 'mixed' }), ['mixed']);
  assert.deepEqual(ids({}), ['audio', 'empty', 'videos', 'mixed']);
  assert.equal(search({ scope: 'mixed' })[0].seconds, 49);
});

test('title and creator search point at one real matching item without starting playback', () => {
  assert.equal(search({ query: '  Emilie  coeuRS ' })[0].match.id, 'b');
  assert.equal(search({ query: 'a ecouter' })[0].match, undefined);
  assert.deepEqual(search({ query: 'film coeurs' }), []);
  assert.equal(search({ query: 'ecouter episode' })[0].match.id, 'e');
});

test('pins lead every order and the alphabet maps into the filtered list', () => {
  const byName = search({ sort: 'name' }, ['videos']);
  assert.deepEqual(
    [...playlistLetters(byName)],
    [
      ['A', 1],
      ['E', 2],
      ['#', 3]
    ]
  );
  assert.deepEqual(ids({ sort: 'size' }), [
    'mixed',
    'audio',
    'videos',
    'empty'
  ]);
  assert.deepEqual(ids({ sort: 'duration' }), [
    'audio',
    'mixed',
    'videos',
    'empty'
  ]);
  assert.deepEqual(ids({ sort: 'duration' }, ['empty']), [
    'empty',
    'audio',
    'mixed',
    'videos'
  ]);
  assert.deepEqual(
    records.map((l) => l.id),
    ['mixed', 'audio', 'empty', 'videos']
  );
});

test('a playlist queue follows visible order, including mixed results, without missing files', () => {
  assert.deepEqual(playlistQueue([items[1], items[0], items[4]]), [
    'd',
    'b',
    'e'
  ]);
  const videos = items.filter(
    (item) => item.playlistId === 'mixed' && item.kind === 'video'
  );
  assert.deepEqual(playlistQueue([...videos, { ...items[3], path: '' }]), [
    'd',
    'e'
  ]);
});
