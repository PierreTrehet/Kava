import assert from 'node:assert/strict';
import test from 'node:test';
import {
  restoreRetry,
  retryIntent,
  retryChoice
} from '../src/lib/intakeRetry.ts';

const url = 'https://x.com/kava/status/100';
const item = {
  id: 'job1',
  url,
  kind: 'video',
  format: 'mp4',
  state: 'error',
  meta: { videoId: 'part-b' },
  partSelection: '2',
  playlistId: 'list',
  folderId: 'video-only'
};
const row = (videoId, index, options = {}) => ({
  videoId,
  index,
  title: 'Same title',
  url,
  duration: 22,
  formats: [{ formatId: 'new-360', kind: 'progressive', height: 360 }],
  ...options
});
const meta = (...entries) => ({
  kind: 'playlist',
  title: 'Post',
  url,
  playlist: { id: 'post', title: 'Post', count: entries.length, entries }
});
const retry = () => retryIntent(item);

test('a single post clip follows the stable ID, not a newly occupied position', () => {
  const source = meta(row('part-b', 1), row('part-a', 2));
  const selected = restoreRetry(source, retry());
  assert.equal(selected.kind, 'single');
  assert.equal(selected.videoId, 'part-b');
  assert.equal(selected.retry.part, 1);
  assert.equal(selected.retry.job, item.id);
  assert.equal(selected.playlist, undefined);
  assert.equal(selected.formats[0].height, 360);
  assert.equal(selected.retry.kind, 'video');
  assert.equal(
    source.playlist.entries.length,
    2,
    'never mutate the shared analysis'
  );
  for (const changed of [
    meta(row('part-a', 1), row('part-c', 2)),
    meta(row('part-b', 1), row('part-b', 2)),
    meta(row('part-b', 2, { audioIssue: 'music' })),
    meta(row('part-b', 0)),
    { kind: 'single', videoId: 'part-c', url }
  ])
    assert.equal(restoreRetry(changed, retry()), undefined);
});

test('a disappearing story is not replaced by the next one, including on a restricted format response', () => {
  const s = retryIntent({
    ...item,
    url: 'https://www.instagram.com/stories/author/',
    partSelection: 'stories:part-b'
  });
  assert.equal(restoreRetry(meta(row('part-c', 1)), s), undefined);
  const retry = restoreRetry(
    meta(row('part-c', 1), row('part-b', 2, { formats: undefined })),
    s
  );
  assert.equal(retry.retry.part, 2);
  assert.deepEqual(
    retry.playlist.entries.map((e) => e.videoId),
    ['part-b']
  );
  assert.equal(retry.videoId, 'part-b');
  assert.equal(retry.playlist.count, 1);
});

test('a retry preserves the original collection subset and current source order, without selecting new or completed items', () => {
  const group = retryIntent({
    ...item,
    partSelection: '1-2,4',
    playlistProgress: { done: 1, total: 3 }
  });
  const data = meta(
    row('C', 1),
    row('other', 2),
    row('A', 3),
    row('B', 4),
    row('D', 5, { audioIssue: 'missing' })
  );
  const selected = restoreRetry(data, group, [
    { videoId: 'B' },
    { videoId: 'C' },
    { videoId: 'D' },
    { videoId: 'gone' }
  ]);
  assert.deepEqual(selected.retry.selection, [true, false, false, true, false]);
  assert.equal(selected.retry.missing, 2);
  const old = restoreRetry(data, group, []);
  assert.ok(
    old.retry.selection.every((v) => !v),
    'an old transfer without reliable entries must not silently select all'
  );
  assert.equal(restoreRetry({ kind: 'single', url }, group, []), undefined);
  const repeated = meta(
    row('same', 1, { url: 'https://example.org/one' }),
    row('same', 2, { url: 'https://example.org/two' })
  );
  assert.deepEqual(
    restoreRetry(repeated, group, [
      { videoId: 'same', url: 'https://example.org/two' }
    ]).retry.selection,
    [false, true]
  );
  assert.deepEqual(
    restoreRetry(repeated, group, [
      { videoId: 'missing', url: 'https://example.org/one' }
    ]).retry.selection,
    [false, false]
  );
});

test('an isolated retry keeps video, audio, folder and playlist distinct without bypassing manual choice', () => {
  const video = {
      id: 'video',
      kind: 'video',
      plan: { format: { displayExt: 'mp4' } }
    },
    audio = {
      id: 'mp3',
      kind: 'audio',
      plan: { audioOutputFormat: 'mp3', format: {} }
    },
    original = {
      id: 'audio',
      kind: 'audio',
      plan: { format: { displayExt: 'm4a' } }
    };
  const choices = [audio, original, video];
  assert.equal(retryChoice(choices, retry()), 'video');
  assert.equal(retryChoice([audio, original], retry()), null);
  assert.equal(
    retryChoice(
      choices,
      retryIntent({ ...item, kind: 'audio', format: 'm4a' })
    ),
    'audio'
  );
  assert.equal(
    retryChoice(
      choices,
      retryIntent({ ...item, kind: 'audio', format: 'mp3' })
    ),
    'mp3'
  );
  assert.equal(retry().folderId, 'video-only');
  assert.equal(retry().playlistId, 'list');
  const single = retryIntent({
    ...item,
    partSelection: undefined,
    url: 'https://example.org/single'
  });
  const changed = restoreRetry(meta(row('A', 1), row('B', 2)), single);
  assert.ok(changed.retry.selection.every((v) => !v));
});
