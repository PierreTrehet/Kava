import assert from 'node:assert/strict';
import test from 'node:test';
import { usePlayerStore } from '../src/store/playerStore.ts';
import { snapshotOf, restoreSession } from '../src/lib/listening.ts';
import {
  relinkPlayer,
  pendingRelink,
  deferDuringRelink
} from '../src/store/playerRelink.ts';
import {
  reconcileReferences,
  mergePreferences
} from '../src/lib/mediaReferences.ts';

const fixture = () => ({
  history: [
    { id: 'new', when: 90 },
    { id: 'old', when: 30 }
  ],
  marks: [
    { id: 'a', mediaId: 'new', text: 'bookmark', time: 3 },
    { id: 'b', mediaId: 'old', time: 5, text: 'keep' }
  ],
  done: ['old', 'new'],
  hidden: ['new', 'third'],
  universes: [{ id: 'group', cover: 'new', playlists: ['keep'] }],
  pending: [
    {
      id: 'list',
      rows: [
        { id: 'new', label: 'file' },
        { label: 'missing file' },
        { id: 'old', label: 'old file' }
      ]
    }
  ],
  session: {
    currentId: 'new',
    queue: ['new', 'third', 'old'],
    originalOrder: ['old', 'third', 'new'],
    progressSec: 53,
    durationSec: 85,
    updatedAt: 20,
    repeat: 'off',
    shuffle: true,
    queueEdited: true
  }
});
test('confirmed removal forgets bookmarks and playback without deleting the remaining queue', () => {
  const state = fixture();
  const result = reconcileReferences(state, new Set(['new']));
  assert.equal(result.session.currentId, 'third');
  assert.equal(result.session.progressSec, 0);
  assert.equal(result.session.durationSec, 0);
  assert.deepEqual(result.session.originalOrder, ['old', 'third']);
  assert.equal(result.session.updatedAt, 20);
  assert.deepEqual(result.marks, [state.marks[1]]);
  assert.deepEqual(result.history, [state.history[1]]);
  assert.equal(result.universes[0].cover, undefined);
  assert.deepEqual(result.universes[0].playlists, ['keep']);
  assert.deepEqual(result.pending[0].rows, state.pending[0].rows.slice(1));
  assert.equal(state.session.currentId, 'new');
  const rest = reconcileReferences(result, new Set(['old', 'third']));
  assert.equal(rest.session, undefined);
  assert.deepEqual(rest.pending[0].rows, [{ label: 'missing file' }]);
});
test('relink resolves duplicate IDs, preserves every marker and keeps the active position', () => {
  const state = fixture();
  const result = reconcileReferences(state, new Set(['new']), 'old');
  assert.equal(result.session.currentId, 'old');
  assert.equal(result.session.progressSec, 53);
  assert.deepEqual(result.session.queue, ['old', 'third']);
  assert.deepEqual(result.session.originalOrder, ['old', 'third']);
  assert.deepEqual(
    result.marks.map((m) => m.mediaId),
    ['old', 'old']
  );
  assert.deepEqual(result.done, ['old']);
  assert.equal(result.history[0].id, 'old');
  assert.equal(result.universes[0].cover, 'old');
  assert.equal(result.pending[0].rows[0].id, 'old');
  assert.deepEqual(
    mergePreferences({ old: 1, new: 2, third: 3 }, new Set(['new']), 'old'),
    { old: 1, third: 3 }
  );
  assert.deepEqual(
    mergePreferences({ new: 2, third: 3 }, new Set(['new']), 'old'),
    { old: 2, third: 3 }
  );
  assert.deepEqual(mergePreferences({ new: 2, third: 3 }, new Set(['new'])), {
    third: 3
  });
});

const audio = { id: 'song', kind: 'audio', path: 'song.mp3' };
const video = { id: 'movie', kind: 'video', path: 'movie.mp4' };
const kept = { id: 'old', kind: 'audio', path: 'recovered.mp3' };
function resetPlayer() {
  usePlayerStore.setState(usePlayerStore.getInitialState(), true);
  return usePlayerStore.getState;
}

test('linking a candidate remaps mixed live and saved orders once without touching playback', async () => {
  const player = resetPlayer();
  player().load('movie', ['movie', 'new', 'song', 'old'], 'video', 41.5);
  player().play();
  usePlayerStore.setState({
    shuffle: true,
    queueEdited: true,
    originalOrder: ['song', 'old', 'movie', 'new'],
    repeat: 'all',
    durationSec: 83
  });
  const prior = snapshotOf(player(), new Set(player().queue));
  const saved = reconcileReferences(
    { ...fixture(), session: prior },
    new Set(['new']),
    'old'
  ).session;
  assert.ok(await relinkPlayer('new', 'old', async () => kept));
  assert.deepEqual(player().queue, ['movie', 'old', 'song']);
  assert.deepEqual(player().originalOrder, ['song', 'old', 'movie']);
  assert.equal(player().currentId, 'movie');
  assert.equal(player().engine, 'video');
  assert.equal(player().status, 'playing');
  const files = [audio, video, kept];
  const checkpoint = snapshotOf(
    player(),
    new Set(files.map((item) => item.id))
  );
  assert.deepEqual({ ...checkpoint, updatedAt: saved.updatedAt }, saved);
  const { restored, missing } = restoreSession(checkpoint, files);
  assert.deepEqual(missing, []);
  assert.equal(restored.progressSec, 41.5);
  assert.deepEqual(restored.queue, saved.queue);
  assert.equal(player().next(), 'old');
  player().toggleShuffle();
  assert.deepEqual(player().queue, saved.originalOrder);
});

test('a loaded candidate is protected, a restored cursor has no decoder to interrupt', async () => {
  const player = resetPlayer();
  player().load('new', ['song', 'new'], 'mpv', 45);
  for (const status of ['loading', 'playing', 'paused']) {
    player().setStatus(status);
    assert.equal(
      await relinkPlayer('new', 'old', () => assert.fail('write')),
      false
    );
    assert.equal(player().currentId, 'new');
    assert.deepEqual(player().queue, ['song', 'new']);
  }
  usePlayerStore.setState({ engine: 'none' });
  assert.ok(await relinkPlayer('new', 'old', async () => kept));
  assert.equal(player().currentId, 'old');
  assert.equal(player().progressSec, 45);
  assert.equal(player().status, 'paused');
  assert.deepEqual(player().queue, ['song', 'old']);
  assert.equal(player().originalOrder, null);
});

test('linking preserves concurrent queue edits and failure leaves the old ID playable', async () => {
  const player = resetPlayer();
  player().load('song', ['song', 'new', 'movie'], 'mediaElement');
  player().play();
  const before = player();
  const failure = relinkPlayer('new', 'old', async () => {
    throw new Error('changed');
  });
  const waiting = pendingRelink('new');
  assert.ok(waiting);
  assert.equal(pendingRelink('movie'), undefined);
  await assert.rejects(failure, /changed/);
  assert.equal(await waiting, undefined);
  assert.equal(player(), before);
  const result = relinkPlayer('new', 'old', async () => kept);
  const whileWriting = pendingRelink('new');
  player().moveUpcoming('movie', 'new');
  assert.ok(await result);
  assert.equal(await whileWriting, kept);
  assert.equal(pendingRelink('new'), undefined);
  assert.deepEqual(player().queue, ['song', 'movie', 'old']);
  assert.equal(player().queueEdited, true);
});

test('a queued decoder waits for the final ID without reverting edits or a newer start', async () => {
  const player = resetPlayer();
  const entry = { ...kept, id: 'new' };
  player().load('song', ['song', 'new', 'movie', 'bonus'], 'mpv');
  player().play();
  const starts = [];
  const open = (file, queue) => starts.push([file.id, queue]);
  const linked = relinkPlayer('new', 'old', async () => kept);
  assert.equal(player().next(), 'new');
  const play = deferDuringRelink(entry, player().queue, open);
  player().moveUpcoming('bonus', 'movie');
  assert.deepEqual(starts, []);
  await linked;
  await play;
  assert.deepEqual(starts, [['old', ['song', 'old', 'bonus', 'movie']]]);
  assert.equal(player().currentId, 'old');
  const other = relinkPlayer('movie', 'video', async () => ({
    ...video,
    id: 'video'
  }));
  const stale = deferDuringRelink(video, player().queue, open);
  assert.equal(deferDuringRelink(audio, player().queue, open), undefined);
  await other;
  await stale;
  assert.equal(starts.length, 1);
});

test('an individual open during relink is independent of an empty queue', async () => {
  resetPlayer();
  const candidate = { ...kept, id: 'new' };
  const linking = relinkPlayer(candidate.id, kept.id, async () => kept);
  const starts = [];
  await deferDuringRelink(candidate, [], (file) => starts.push(file.id));
  await linking;
  assert.deepEqual(starts, ['old']);
});
