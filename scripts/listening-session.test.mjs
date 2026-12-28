import test from 'node:test';
import assert from 'node:assert/strict';
import {
  snapshotOf,
  restoreSession,
  sessionQueue,
  groupMatches,
  marksFor,
  markTransition
} from '../src/lib/listening.ts';
import * as listening from '../src/lib/listening.ts';

const entries = [
  {
    id: 's',
    title: 'Évasion',
    uploader: 'Juan',
    kind: 'audio',
    path: 'song.mp3',
    durationSec: 205
  },
  {
    id: 'l',
    title: 'Routes',
    uploader: 'Juan',
    kind: 'video',
    webpageUrl: 'https://media.test/route',
    savedLink: true,
    path: '',
    durationSec: 3500
  },
  {
    id: 'm',
    title: 'Rivages',
    uploader: 'Zoé',
    kind: 'audio',
    path: 'old.mp3',
    missing: true
  }
];
const state = {
  currentId: 'l',
  queue: ['s', 'l', 'm', 'preview-temp'],
  queueEdited: true,
  progressSec: 38,
  durationSec: 3500,
  shuffle: true,
  originalOrder: ['m', 'l', 's', 'preview-temp'],
  repeat: 'all',
  status: 'playing',
  engine: 'video'
};
test('restore is paused without a decoder and removes transient or absent items, retaining order and time', () => {
  const snap = snapshotOf(state, new Set(entries.map((t) => t.id)));
  assert.ok(!JSON.stringify(snap).includes('preview-'));
  const { restored, missing } = restoreSession(snap, entries);
  assert.deepEqual(missing, ['m']);
  assert.deepEqual(restored.queue, ['s', 'l']);
  assert.deepEqual(restored.originalOrder, ['l', 's']);
  assert.equal(restored.status, 'paused');
  assert.equal(restored.engine, 'none');
  assert.equal(restored.progressSec, 38);
  assert.equal(restored.repeat, 'all');
  assert.ok(restored.shuffle);
  assert.equal(
    snapshotOf({ ...state, currentId: 'preview-temp' }, new Set()),
    undefined
  );
  assert.equal(snapshotOf(state, new Set(['l']), true), undefined);
  const next = restoreSession({ ...snap, currentId: 'm' }, entries);
  assert.equal(next.restored.progressSec, 0);
});
test('freeze a whole queue, selection or upcoming part without changing the queue', () => {
  const known = new Set(['s', 'l', 'm']);
  assert.deepEqual(sessionQueue(state, known, 'all').ids, ['s', 'l', 'm']);
  assert.deepEqual(sessionQueue(state, known, 'rest').ids, ['m']);
  assert.deepEqual(
    sessionQueue(state, known, 'selection', new Set(['m', 's'])).ids,
    ['s', 'm']
  );
  assert.deepEqual(state.queue, ['s', 'l', 'm', 'preview-temp']);
  assert.equal(sessionQueue(state, known, 'all').excluded, 1);
});
test('global search matches across playlists, transfers and titles, with original reveal id', () => {
  const lists = [{ id: 'p', name: 'Voyage', itemIds: ['l', 's'] }];
  const folders = [{ id: 'f', name: 'Évasion totale' }];
  const jobs = [{ id: 'j', meta: { title: 'EVASION à Paris' } }];
  const result = groupMatches('evasion', entries, lists, folders, jobs, {});
  assert.deepEqual(
    result.media.map((i) => i.id),
    ['s']
  );
  assert.deepEqual(
    result.playlists.map((i) => [i.id, i.reveal]),
    [['p', 's']]
  );
  assert.equal(result.folders.length, 1);
  assert.equal(result.transfers.length, 1);
  assert.equal(
    groupMatches('Juan', entries, lists, folders, jobs, {}).artists[0].name,
    'Juan'
  );
});
test('hidden is independent of the saved position, finished clears it, markers are sorted and stable', () => {
  const initial = { done: [], hidden: [] };
  const hidden = markTransition(initial, 'l', 'hide');
  assert.deepEqual(hidden.hidden, ['l']);
  assert.equal(hidden.clear, false);
  const finished = markTransition(hidden, 'l', 'done');
  assert.deepEqual(finished.done, ['l']);
  assert.equal(finished.clear, true);
  const reset = markTransition(finished, 'l', 'reset');
  assert.deepEqual(reset.done, []);
  assert.equal(reset.clear, true);
  const marks = marksFor(
    [
      { id: '1', mediaId: 's', time: 25 },
      { id: '2', mediaId: 'l', time: 3 },
      { id: '3', mediaId: 's', time: 5 }
    ],
    's'
  );
  assert.deepEqual(
    marks.map((x) => x.id),
    ['3', '1']
  );
});

test('dismissal survives a hidden paused window without deleting the individual bookmark', () => {
  const guard = listening.createCheckpointGuard();
  const paused = { ...state, status: 'paused' };
  guard.hold('l', 'dismiss');
  guard.observe({ ...paused, repeat: 'one' }, paused);
  assert.equal(guard.session('l'), false);
  assert.equal(guard.position('l'), true);
  assert.equal(guard.session('s'), true);
  guard.observe(state, paused);
  assert.equal(guard.session('l'), true);
});

test('a reset suppresses stale decoder cleanup until a new seek or playback of the same title', () => {
  const guard = listening.createCheckpointGuard();
  const paused = { ...state, status: 'paused' };
  for (const action of ['done', 'reset']) {
    guard.hold('l', action);
    guard.hold('l', 'dismiss');
    guard.observe(paused, paused);
    assert.equal(guard.session('l'), false);
    assert.equal(guard.position('l'), false);
    guard.observe({ ...paused, progressSec: 81 }, paused);
    assert.equal(guard.session('l'), true);
    assert.equal(guard.position('l'), true);
    guard.hold('l', action);
    const next = { ...paused, currentId: 's' };
    guard.observe(next, paused);
    assert.equal(guard.position('s'), true);
    assert.equal(guard.position('l'), false, 'late save of the previous media');
    guard.observe(paused, next);
    assert.equal(guard.position('l'), true);
  }
  guard.hold('l', 'done');
  guard.observe({ ...state, progressSec: 0 }, state);
  assert.equal(
    guard.position('l'),
    true,
    'repeat one may restart without reporting a pause'
  );
});

test('late audio and video saves respect manual reset without affecting a confirmed device handoff', async () => {
  const { audioCheckpoint, usePlaybackPositions } =
    await import('../src/store/playbackPositions.ts');
  const positions = usePlaybackPositions.getState();
  const guard = listening.checkpoints;
  guard.hold('l', 'reset');
  audioCheckpoint('l', 42, 1200);
  positions.save('l', 42, 90);
  assert.deepEqual(usePlaybackPositions.getState().records, []);
  positions.saveSynced('l', 2001, 600000, 12345);
  audioCheckpoint('l', 42, 1200);
  assert.equal(usePlaybackPositions.getState().records[0].position, 2.001);
  positions.saveSynced('l', 0, 600000, 12346);
  assert.deepEqual(usePlaybackPositions.getState().records, []);
  guard.observe(state, { ...state, status: 'paused' });
  audioCheckpoint('l', 42, 1200);
  assert.equal(usePlaybackPositions.getState().records[0].position, 42);
});
