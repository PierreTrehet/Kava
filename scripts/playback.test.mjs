import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatTime,
  formatBytes,
  formatTotalDuration,
  searchText
} from '../src/lib/mediaFormat.ts';
import {
  audioCheckpoint,
  usePlaybackPositions
} from '../src/store/playbackPositions.ts';
import { usePlayerStore } from '../src/store/playerStore.ts';

function freshQueue(ids) {
  usePlayerStore.setState(usePlayerStore.getInitialState(), true);
  usePlayerStore.getState().load(ids[0], ids, 'mpv');
  return usePlayerStore.getState;
}

test('shuffle matches the visible queue and walks back through the actual tracks', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  const state = freshQueue(ids);
  state().toggleShuffle();
  const order = state().queue;
  assert.equal(order[0], 'a');
  assert.deepEqual(new Set(order), new Set(ids));
  for (const id of order.slice(1)) {
    assert.equal(state().next(), id);
    state().load(id, [...order], 'mpv');
    state().load(id, state().queue, 'mediaElement');
    assert.deepEqual(state().queue, order);
  }
  assert.equal(state().next(), null);
  for (const id of order.slice(0, -1).reverse())
    assert.equal(state().previous(), id);
  assert.equal(state().previous(), null);
  state().toggleShuffle();
  assert.deepEqual(state().queue, ids);
});

test('manual inserts, moves and removals do not disappear on engine switch', () => {
  const state = freshQueue(['a', 'b', 'c']);
  state().toggleShuffle();
  state().enqueue(['d', 'b', 'b', 'a'], true);
  state().enqueue(['e'], false);
  assert.deepEqual(state().queue, ['a', 'd', 'b', 'c', 'e']);
  state().shiftUpcoming('d', 1);
  assert.equal(state().next(true), 'b');
  state().removeUpcoming('b');
  state().discard(new Set(['c', 'd']));
  state().toggleShuffle();
  assert.deepEqual(state().queue, ['a', 'b', 'e']);
});

test('drag order survives a decoder change and is cleared by a new playlist', () => {
  const state = freshQueue(['a', 'b', 'c', 'd']);
  state().moveUpcoming('d', 'b');
  assert.equal(state().queueEdited, true);
  assert.equal(state().next(true), 'd');
  state().load('d', [...state().queue], 'video');
  assert.equal(state().queueEdited, true);
  assert.equal(state().next(), 'b');
  assert.equal(state().previous(), 'd');
  state().replaceQueue(['d', 'a']);
  assert.equal(state().queueEdited, false);
  assert.equal(state().next(), 'a');
});

test('a missing item never replaces the cursor while skipping a mixed queue', () => {
  const state = freshQueue(['a', 'missing', 'b', 'gone']);
  const playable = new Set(['a', 'b']);
  state().play();
  assert.equal(state().previous(playable), null);
  assert.equal(state().next(false, playable), 'b');
  state().play();
  assert.equal(state().next(true, playable), null);
  assert.equal(state().currentId, 'b');
  assert.equal(state().status, 'playing');
  assert.equal(state().previous(playable), 'a');
  state().cycleRepeat();
  assert.equal(state().previous(playable), 'b');
  assert.equal(state().next(true, playable), 'a');
  state().cycleRepeat();
  assert.equal(state().next(false, playable), 'a');
  assert.equal(state().next(true, playable), 'b');
});

test('repeat, explicit skip and end of list', () => {
  const state = freshQueue(['a', 'b']);
  state().cycleRepeat();
  assert.equal(state().previous(), 'b');
  assert.equal(state().next(), 'a');
  state().cycleRepeat();
  assert.equal(state().next(), 'a');
  assert.equal(state().next(true), 'b');
  state().cycleRepeat();
  assert.equal(state().next(), null);
  state().toggleShuffle();
  state().load('z', ['z']);
  assert.equal(state().next(), null);
});

test('long audio has an optional resume point, short tracks and completed files do not', (context) => {
  let clock = 1_800_000_000_000;
  context.mock.method(Date, 'now', () => clock);
  const state = usePlaybackPositions.getState;
  audioCheckpoint('song', 180, 210);
  assert.equal(state().records.length, 0);
  audioCheckpoint('mix', 123.4, 5613);
  clock += 3000;
  audioCheckpoint('mix', 1045, 5613);
  const saved = { id: 'mix', position: 1045, duration: 5613, updatedAt: clock };
  assert.deepEqual(state().records, [saved]);
  clock += 3000;
  audioCheckpoint('mix', 1045, 5613);
  assert.deepEqual(
    state().records,
    [saved],
    'a repeated bookmark must not supersede a newer device'
  );
  audioCheckpoint('mix', 5612, 5613);
  assert.equal(state().records.length, 0);
  for (let i = 0; i < 230; i++) state().save(String(i), 6, 30);
  assert.equal(state().records.length, 200);
  state().remove(['228', '229']);
  assert.equal(state().records[0].id, '227');
});

test('localized labels keep media time exact and library totals readable', () => {
  assert.equal(formatTime(5613), '1:33:33');
  assert.equal(formatTime(4), '0:04');
  assert.equal(formatTime(NaN), '0:00');
  assert.equal(searchText(' Été À Hawaï  '), 'ete a hawai');
  assert.match(formatTotalDuration(49 * 3600, 'fr'), /2.*j.*1.*h/);
  assert.match(formatBytes(1.24e12, 'fr'), /1,2.*To/);
  assert.match(formatBytes(9.12e6, 'en'), /9.1.*MB/);
});
