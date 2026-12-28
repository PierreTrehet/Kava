import assert from 'node:assert/strict';
import test from 'node:test';
import { snapshotOf, sessionQueue } from '../src/lib/listening.ts';
import { usePlayerStore } from '../src/store/playerStore.ts';
import {
  activeCard,
  bindPreview,
  decoderKey,
  decoderEntry,
  rememberStream,
  usePreviewStore,
  watchStreamQueue,
  withPreview
} from '../src/store/streamPreview.ts';

const state = usePlayerStore.getState;
const preview = (kind = 'audio') => ({
  id: 'preview-playing',
  preview: true,
  title: 'Direct',
  savedLink: true,
  webpageUrl: 'https://example.invalid/fichier',
  path: '',
  kind,
  durationSec: 1200
});
const retained = (item) => ({ ...item, id: 'saved', preview: false });
const audio = { id: 'audio', path: 'song.mp3', kind: 'audio' };
const movie = { id: 'movie', path: 'video.mp4', kind: 'video' };

function open(context, item) {
  usePlayerStore.setState(usePlayerStore.getInitialState(), true);
  usePreviewStore.setState({ current: null });
  context.after(watchStreamQueue());
  rememberStream(item);
  state().load(
    item.id,
    [item.id],
    item.kind === 'audio' ? 'mediaElement' : 'video',
    62
  );
  state().play();
  state().enqueue([audio.id, movie.id], false);
}

test('the current stream and its neighbours survive switches of decoder but remain out of exports', (context) => {
  const direct = preview();
  open(context, direct);
  const entries = [audio, movie];
  const list = () => withPreview(entries, usePreviewStore.getState().current);
  assert.deepEqual(list(), [audio, movie, direct]);
  const known = new Set(list().map((e) => e.id));
  assert.equal(snapshotOf(state(), known), undefined);
  assert.deepEqual(sessionQueue(state(), known, 'all'), {
    ids: ['audio', 'movie'],
    excluded: 1
  });
  assert.equal(state().next(true), audio.id);
  rememberStream(audio);
  state().load(audio.id, state().queue, 'mpv');
  const checkpoint = snapshotOf(state(), known);
  assert.doesNotMatch(
    JSON.stringify(checkpoint),
    /preview-|example\.invalid|Direct/
  );
  const back = state().previous();
  assert.equal(
    list().find((e) => e.id === back),
    direct
  );
  assert.equal(state().currentId, direct.id);
  state().load(movie.id, [movie.id], 'video');
  assert.equal(usePreviewStore.getState().current, null);
  assert.equal(list(), entries);
  rememberStream({ ...direct, path: 'local.mp3' });
  assert.equal(list(), entries);
});

for (const kind of ['audio', 'video']) {
  test(
    'keeping a paused ' +
      kind +
      ' stream binds its real ID without resetting its decoder or queue',
    (context) => {
      const direct = preview(kind);
      open(context, direct);
      usePlayerStore.setState({
        shuffle: true,
        queueEdited: true,
        originalOrder: ['movie', direct.id, 'audio'],
        durationSec: 1200
      });
      state().pause();
      const card = retained(direct);
      const active = bindPreview(direct, card);
      assert.equal(active.id, card.id);
      assert.equal(decoderKey(usePreviewStore.getState(), card.id), direct.id);
      assert.equal(activeCard(direct), active);
      assert.equal(decoderEntry(active), direct);
      assert.equal(decoderEntry(card), card);
      assert.equal(state().currentId, card.id);
      assert.deepEqual(state().queue, ['saved', 'audio', 'movie']);
      assert.deepEqual(state().originalOrder, ['movie', 'saved', 'audio']);
      assert.equal(state().status, 'paused');
      assert.equal(state().progressSec, 62);
      assert.equal(state().durationSec, 1200);
      assert.equal(state().queueEdited, true);
      assert.equal(state().engine, kind === 'audio' ? 'mediaElement' : 'video');
      const saved = snapshotOf(state(), new Set(state().queue));
      assert.equal(saved.currentId, 'saved');
      assert.doesNotMatch(
        JSON.stringify(saved),
        /preview-|example\.invalid|Direct/
      );
      assert.equal(usePreviewStore.getState().current, null);
      assert.equal(state().next(true), 'audio');
      assert.equal(decoderKey(usePreviewStore.getState(), card.id), card.id);
      assert.equal(state().previous(), 'saved');
    }
  );
}

test('a late save does not restart another title, restore a dismissed stream or clear private mode', (context) => {
  const direct = preview();
  open(context, direct);
  state().next();
  state().load('audio', state().queue, 'mpv', 13);
  state().enqueue(['saved'], false);
  usePlayerStore.setState({ privateQueue: true });
  assert.equal(bindPreview(direct, retained(direct)), undefined);
  assert.deepEqual(state().queue, ['saved', 'audio', 'movie']);
  assert.equal(state().privateQueue, true);
  assert.equal(state().currentId, 'audio');
  assert.equal(state().progressSec, 13);
  assert.equal(activeCard(direct), direct);
  state().load('movie', ['movie'], 'video', 5);
  assert.equal(bindPreview(direct, retained(direct)), undefined);
  assert.deepEqual(state().queue, ['movie']);
});
