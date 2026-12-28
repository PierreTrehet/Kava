import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canPlay,
  isRemote,
  matchCopy,
  estimateSelection,
  chooseHeight,
  stablePage
} from '../src/lib/hybrid.ts';
import { collectionDiff } from '../src/lib/collections.ts';
import { qualitySummary } from '../src/lib/transferReport.ts';
import { batchReview, nextBatch } from '../src/pages/Downloads/links.ts';

const track = {
  id: 'a',
  videoId: 'movie',
  kind: 'video',
  webpageUrl: 'https://example.org/post/123?utm_source=site',
  part: 2,
  path: 'D:\\Kava\\test.mp4'
};
test('availability follows the file and stable reference independently', () => {
  assert.ok(canPlay(track));
  assert.equal(canPlay({ ...track, path: '' }), false);
  assert.equal(canPlay({ ...track, missing: true }), false);
  assert.equal(canPlay({ ...track, missing: true, savedLink: true }), true);
  assert.equal(isRemote({ ...track, savedLink: true }), false);
  assert.equal(isRemote({ ...track, path: '', savedLink: true }), true);
});
test('a duplicate must represent the same selection and kind, even outside the queue', () => {
  const lookup = (patch) =>
    matchCopy([track], {
      ...track,
      webpageUrl: 'https://example.org/post/123',
      ...patch
    });
  assert.equal(lookup({})?.id, 'a');
  for (const change of [
    { part: 1 },
    { kind: 'audio' },
    { videoId: 'other' },
    { webpageUrl: 'https://other.org/post/123' }
  ])
    assert.equal(lookup(change), undefined);
  assert.equal(
    stablePage('https://youtu.be/d_e-3456789?si=test'),
    stablePage('https://www.youtube.com/watch?v=d_e-3456789&list=RD1')
  );
  assert.equal(
    stablePage('https://media.example/stream?X-Amz-Signature=expired'),
    null
  );
  for (const extra of [
    '/token/abc',
    '?AWSAccessKeyId=123',
    '/episode#page?key=private',
    '/video?api-key=123',
    '/auth%2Fsession'
  ])
    assert.equal(stablePage('https://example.org' + extra), null);
});
test('an HTML5 player can move without duplicating the copy or inheriting another one', () => {
  const source = {
    ...track,
    videoId: 'kava-html5-v1-' + 'a'.repeat(64),
    part: 2
  };
  assert.equal(matchCopy([source], { ...source, part: 1 }), source);
  assert.equal(matchCopy([source], { ...source, part: undefined }), source);
  assert.equal(
    matchCopy([source], {
      ...source,
      videoId: 'kava-html5-v1-' + 'b'.repeat(64)
    }),
    undefined
  );
  assert.equal(
    matchCopy([source], { ...source, videoId: undefined }),
    undefined
  );
  assert.equal(matchCopy([source], { ...source, kind: 'audio' }), undefined);
  assert.equal(
    matchCopy([source], {
      ...source,
      webpageUrl: 'https://other.example.org/post'
    }),
    undefined
  );
});
test('reports the real format and unknown totals, with explicit fallback choices', () => {
  assert.deepEqual(
    estimateSelection([{ filesize: 20 }, { filesizeApprox: 10 }, {}]),
    { bytes: 30, unknown: 1, approximate: true }
  );
  const formats = [
    { height: 360 },
    { height: 1080 },
    { height: 2160, isDrm: true }
  ];
  assert.equal(chooseHeight(formats, 720, 'lower').height, 360);
  assert.equal(chooseHeight(formats, 950, 'nearest').height, 1080);
  assert.equal(chooseHeight(formats, 720, 'strict'), undefined);
  assert.equal(chooseHeight([{ height: 1080 }], 720, 'lower').height, 1080);
  assert.match(
    qualitySummary('video', { target: 720, source: 360 }),
    /720p.*360p/
  );
  assert.match(qualitySummary('video', { target: 720 }), /vérifier/i);
});
test('collection comparison never deletes a missing member or merges two tracks by title', () => {
  const stale = {
    ...track,
    id: 'gone',
    webpageUrl: 'https://example.org/gone'
  };
  const incoming = [
    {
      videoId: 'movie',
      url: 'https://example.org/post/123',
      index: 2,
      title: 'Même titre'
    },
    {
      videoId: 'new',
      url: 'https://example.org/new',
      index: 3,
      title: 'Même titre'
    }
  ];
  const diff = collectionDiff(
    'https://example.org/playlist',
    [track, stale],
    incoming.map((entry) => ({ key: entry.videoId, entry }))
  );
  assert.deepEqual(diff.added, ['new']);
  assert.deepEqual(
    diff.missing.map((x) => x.id),
    ['gone']
  );
});
test('batch review preserves all unconfirmed items across three groups', () => {
  let lines = Array.from(
    { length: 108 },
    (_, i) => 'https://example.org/' + i
  ).join('\n');
  for (const size of [50, 50, 8]) {
    const { group } = batchReview(lines, [], new Map());
    assert.equal(group.length, size);
    lines = nextBatch(lines, group);
  }
  assert.equal(lines, '');
});
