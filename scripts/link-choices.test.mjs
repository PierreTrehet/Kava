import test from 'node:test';
import assert from 'node:assert/strict';
import { repairChoices, supportsLinkType } from '../src/lib/linkChoices.ts';

const parent = 'https://example.org/thread';
const child = 'https://example.org/page';
const part = (index, url, kind, extra = {}) => ({
  index,
  url,
  title: 'Même titre',
  videoId: 'item' + index,
  duration: 13,
  formats: kind ? [{ kind }] : undefined,
  ...extra
});

test('repair keeps an unfiltered part number for a repeated subpage, rejects protected and incompatible tracks', () => {
  const data = {
    kind: 'playlist',
    uploader: 'Exemple',
    playlist: {
      entries: [
        part(1, child, 'audio'),
        part(7, child, 'video'),
        part(8, parent, 'progressive', { audioIssue: 'missing' }),
        part(10, parent, 'video', {
          formats: [{ kind: 'video', isDrm: true }]
        }),
        part(11, 'https://example.org/unique', 'progressive'),
        part(12, 'https://example.org/movie?token=private', null),
        part(undefined, parent, 'progressive')
      ]
    }
  };
  const keys = (kind) =>
    repairChoices(parent, data, kind).map((r) => [r.url, r.part, r.videoId]);
  assert.deepEqual(keys('video'), [
    [parent, 7, 'item7'],
    ['https://example.org/unique', undefined, 'item11'],
    [parent, 12, 'item12']
  ]);
  assert.deepEqual(keys('audio'), [
    [parent, 1, 'item1'],
    ['https://example.org/unique', undefined, 'item11'],
    [parent, 12, 'item12']
  ]);
});
test('a subtitle, silent video, DRM or audio-only file cannot repair an incompatible selection', () => {
  assert.equal(supportsLinkType([{ kind: 'subtitle' }], 'video'), false);
  assert.equal(supportsLinkType([{ kind: 'video' }], 'audio'), false);
  assert.equal(
    supportsLinkType([{ kind: 'progressive', isDrm: true }], 'audio'),
    false
  );
  assert.equal(supportsLinkType([{ kind: 'audio' }], 'video'), false);
  assert.equal(supportsLinkType([{ kind: 'progressive' }], 'audio'), true);
});
