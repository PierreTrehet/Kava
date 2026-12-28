import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dropCost,
  acceptsFiles,
  presentItems
} from '../src/lib/conversionDrop.ts';

const audio = {
  id: 'one',
  name: 'Essai.wav',
  kind: 'audio',
  bytes: 10_000_000,
  known: false
};
const video = {
  ...audio,
  id: 'two',
  name: 'Vidéo.mp4',
  kind: 'video',
  bytes: 12_000_000
};
const known = { ...audio, id: 'old', known: true };
const folders = {
  audio: { path: 'C:\\Music', available: 29_000_000 },
  video: { path: 'c:\\Movies', available: 29_000_000 }
};

test('Windows drops leave queue text drags, external links and untrusted events alone', () => {
  const drag = (types, isTrusted = true) => ({
    dataTransfer: { types },
    isTrusted
  });
  assert.equal(acceptsFiles(drag(['text/plain'])), false);
  assert.equal(acceptsFiles(drag(['text/uri-list'])), false);
  assert.equal(acceptsFiles(drag(['Files'], false)), false);
  assert.equal(acceptsFiles(drag(['Files', 'text/uri-list'])), true);
  assert.equal(acceptsFiles({}), false);
});

test('the copy estimate omits known items and groups destinations sharing one volume', () => {
  const cost = dropCost([audio, video, known], folders);
  assert.equal(cost.bytes, 22_000_000);
  assert.equal(cost.count, 2);
  assert.equal(cost.insufficient, true);
  assert.equal(cost.unknown, false);
  assert.equal(cost.destinations.length, 2);
  const split = dropCost([audio, video], {
    ...folders,
    video: { ...folders.video, path: 'E:\\Movies' }
  });
  assert.equal(split.insufficient, false);
  assert.equal(dropCost([known], folders).count, 0);
  assert.equal(
    dropCost([video], {
      ...folders,
      video: { ...folders.video, available: null }
    }).unknown,
    true
  );
});

test('only selected entries enter the action, in drop order, without paths from JavaScript', () => {
  const items = [audio, video, known];
  assert.deepEqual(
    presentItems(items, new Set(['old', 'one', 'forged'])).map((i) => i.id),
    ['one', 'old']
  );
  assert.deepEqual(presentItems(items, new Set()), []);
});
