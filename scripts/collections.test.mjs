import test from 'node:test';
import assert from 'node:assert/strict';
import {
  summarizeCollection,
  collectionDiff,
  collectionSources
} from '../src/lib/collections.ts';

test('selection of a single shared-page track retains the parent address and original index', () => {
  const p = 'https://example.org/list';
  const page = 'https://example.org/shared';
  const raw = [
    { key: '1', entry: { url: page, index: 1, videoId: 'clip' } },
    {
      key: '3',
      entry: { url: page + '?utm_source=site', index: 3, videoId: 'clip' }
    },
    {
      key: '4',
      entry: { url: 'https://example.org/other', index: 4, videoId: 'other' }
    }
  ];
  const before = structuredClone(raw);
  const resolved = collectionSources(p, raw);
  const chosen = resolved.filter((row) => row.key === '3');
  assert.deepEqual(chosen, [
    { key: '3', entry: { url: p, index: 3, videoId: 'clip' } }
  ]);
  assert.deepEqual(resolved[2], raw[2]);
  assert.deepEqual(raw, before);
  const prior = chosen.map(({ entry }) => ({
    id: 'file',
    webpageUrl: entry.url,
    part: entry.index,
    videoId: entry.videoId
  }));
  const result = collectionDiff(p, prior, raw);
  assert.deepEqual(result.common, ['3']);
  assert.deepEqual(result.added, ['1', '4']);
});
test('source refresh compares retained IDs, not title, order or selected positions', () => {
  const p = 'https://example.org/collection';
  const before = [
    { id: 'a', webpageUrl: p, videoId: 'a', kind: 'video', part: 1 },
    { id: 'b', webpageUrl: p, videoId: 'b', kind: 'video', part: 2 }
  ];
  const changes = collectionDiff(p, before, [
    { entry: { url: p, index: 1, videoId: 'c' }, key: 'c' },
    { entry: { url: p, index: 2, videoId: 'a' }, key: 'a' }
  ]);
  assert.deepEqual(changes.added, ['c']);
  assert.deepEqual(
    changes.missing.map((i) => i.id),
    ['b']
  );
  assert.deepEqual(changes.common, ['a']);
  const multiple = collectionDiff(
    p,
    [{ ...before[0], videoId: 'same' }],
    [
      { entry: { videoId: 'same', url: p, index: 1 }, key: 'x' },
      { entry: { videoId: 'same', url: p, index: 2 }, key: 'y' }
    ]
  );
  assert.deepEqual(multiple.added, ['y']);
});
test('two tracks with a shared subpage and repeated extractor ID retain the selected part', () => {
  const parent = 'https://example.org/list';
  const url = 'https://example.org/watch/123';
  const prior = { id: 'copy', webpageUrl: url, videoId: 'same', part: 2 };
  const parts = [1, 2].map((index) => ({
    key: 'part-' + index,
    entry: { url: url + '?utm_campaign=feed', videoId: 'same', index }
  }));
  const result = collectionDiff(parent, [prior], parts);
  assert.deepEqual(result.common, ['part-2']);
  assert.deepEqual(result.added, ['part-1']);
  assert.deepEqual(result.missing, []);
  const old = [{ ...prior, id: 'first', part: 1 }, prior];
  const removed = collectionDiff(parent, old, [parts[1]]);
  assert.deepEqual(removed.common, ['part-2']);
  assert.deepEqual(
    removed.missing.map((x) => x.id),
    ['first']
  );
  const noIds = collectionDiff(
    parent,
    [{ ...prior, videoId: undefined }],
    parts.map(({ entry, key }) => ({
      entry: { ...entry, videoId: undefined },
      key
    }))
  );
  assert.deepEqual(noIds.common, ['part-2']);
});
test('a reused subpage never matches a different source ID and stable IDs follow reordered rows', () => {
  const parent = 'https://example.org/list';
  const url = 'https://example.org/watch/123';
  const rows = ['fresh', 'a'].map((videoId, i) => ({
    entry: { url, videoId, index: i + 1 },
    key: videoId
  }));
  const original = { id: 'a', videoId: 'a', webpageUrl: url, part: 1 };
  const prior = [original, { ...original, id: 'b', videoId: 'b', part: 2 }];
  const diff = collectionDiff(parent, prior, rows);
  assert.deepEqual(diff.added, ['fresh']);
  assert.deepEqual(diff.common, ['a']);
  assert.deepEqual(
    diff.missing.map((x) => x.id),
    ['b']
  );
  const replacement = collectionDiff(parent, [original], [rows[0]]);
  assert.deepEqual(replacement.added, ['fresh']);
  assert.deepEqual(replacement.missing, [original]);
});

test('a matching but unavailable item stays in its collection without being offered as new', () => {
  const p = 'https://example.org/collection';
  const before = [
    { id: 'saved', webpageUrl: p, videoId: 'same', kind: 'video', part: 2 }
  ];
  const changes = collectionDiff(p, before, [
    {
      entry: { url: p, index: 1, videoId: 'same', audioIssue: 'missing' },
      key: 'known'
    },
    {
      entry: {
        url: p,
        index: 2,
        videoId: 'next',
        formats: [{ kind: 'video', isDrm: true }]
      },
      key: 'locked'
    },
    { entry: { url: p, index: 3, videoId: 'new' }, key: 'new' }
  ]);
  assert.deepEqual(changes.missing, []);
  assert.deepEqual(changes.added, ['new']);
  assert.deepEqual(changes.unavailable, ['known', 'locked']);
});
test('a partial collection reports unknown sizes, fallback, missing audio and assembly', () => {
  const entries = [
    { formats: [{ kind: 'progressive', height: 360, filesize: 500 }] },
    { formats: [] },
    { formats: [{ kind: 'video', height: 1080, filesize: 930 }] },
    {
      formats: [
        { kind: 'video', height: 720, filesize: 900 },
        { kind: 'audio', abr: 128, filesize: 100 }
      ]
    }
  ];
  const summary = summarizeCollection(entries, 'video', 'medium');
  assert.equal(summary.target, 720);
  assert.equal(summary.bytes, 2430);
  assert.equal(summary.unknown, 1);
  assert.equal(summary.lower, 1);
  assert.equal(summary.higher, 1);
  assert.equal(summary.silent, 1);
  assert.ok(summary.merging);
});
