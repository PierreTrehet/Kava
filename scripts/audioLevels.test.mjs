import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseLevelPreferences,
  syncSamples,
  albumKey,
  albumLevel,
  levelInfo,
  revisionOf,
  nextMusic,
  fadeEnvelope,
  effectiveVolume,
  handoff
} from '../src/lib/audioLevels.ts';

const first = {
  id: '1',
  path: 'D:/Mix/1.wav',
  sizeBytes: 200,
  createdAt: 'now',
  kind: 'audio',
  durationSec: 6
};
const second = { ...first, id: '2', path: 'D:/Mix/2.wav', durationSec: 18 };
const config = { mode: 'album', enabled: true, fade: 3 };
const ordered = { currentId: '1', queue: ['1', '2'], repeat: 'off' };
const opts = {
  queue: ordered,
  current: first,
  next: second,
  here: 'music',
  there: 'music',
  prefs: config
};
const close = (a, b) => assert.ok(Math.abs(a - b) < 0.001, a + ' ≠ ' + b);

test('malformed local preferences never enable amplification and fade time is bounded', () => {
  assert.deepEqual(
    parseLevelPreferences({
      mode: 'megaphone',
      enabled: 'true',
      fade: Infinity
    }),
    { mode: 'off', enabled: false, fade: 0 }
  );
  assert.deepEqual(parseLevelPreferences({ ...config, fade: 25 }), {
    ...config,
    fade: 12
  });
  assert.deepEqual(parseLevelPreferences(), {
    mode: 'off',
    enabled: false,
    fade: 0
  });
  assert.notEqual(
    revisionOf(first),
    revisionOf({ ...first, path: 'D:/Mix/other.wav' })
  );
  assert.notEqual(revisionOf(first), revisionOf({ ...first, sizeBytes: 222 }));
});

test('album correction combines energy, duration and maximum peak without flattening dynamics', () => {
  const name = albumKey({ album: '  été  ', artist: 'Alice' });
  assert.equal(name, albumKey({ album: 'ÉTÉ', artist: 'ALICE' }));
  assert.notEqual(name, albumKey({ album: 'Été', artist: 'Bob' }));
  assert.equal(albumKey({ artist: 'Alice' }), undefined);
  const album = albumLevel([
    { gain: 0, peak: 0.4, duration: 6 },
    { gain: 10, peak: 0.85, duration: 18 }
  ]);
  close(album.gain, -10 * Math.log10(0.325));
  assert.equal(album.peak, 0.85);
  assert.equal(albumLevel([]), undefined);
  close(
    levelInfo('album', {}, undefined, album).db,
    20 * Math.log10(0.98 / 0.85)
  );
  assert.equal(
    levelInfo('track', { track: -6 }, { gain: 10, peak: 0.4 }, album).db,
    -6
  );
  assert.equal(
    levelInfo('album', { album: -4, track: -6 }, { gain: 10, peak: 0.4 }, album)
      .db,
    -4
  );
  assert.equal(levelInfo('album', { track: -6 }).db, -6);
  assert.equal(levelInfo('off', { track: 12 }).db, 0);
});

test('relinking, removing or retagging a file never leaks its old gain into an album', () => {
  const samples = new Map([
    [
      first.id,
      {
        revision: revisionOf(first),
        album: 'LP',
        gain: 2,
        peak: 0.3,
        duration: 6
      }
    ]
  ]);
  const library = (entry) => new Map([[entry.id, entry]]);
  assert.equal(
    syncSamples(samples, library(first), () => 'LP'),
    samples
  );
  const updated = syncSamples(samples, library(first), () => 'Live');
  assert.equal(updated.get(first.id).album, 'Live');
  assert.equal(samples.get(first.id).album, 'LP');
  assert.equal(syncSamples(updated, library(second), () => 'Live').size, 0);
  assert.equal(
    syncSamples(updated, library({ ...first, missing: true }), () => 'Live')
      .size,
    0
  );
  assert.equal(
    syncSamples(updated, library({ ...first, path: second.path }), () => 'Live')
      .size,
    0
  );
});

test('the next local music item always follows visible queue order, with album continuity', () => {
  assert.equal(nextMusic(opts), 2); // capped at one third of each title
  assert.equal(nextMusic({ ...opts, albumA: 'a', albumB: 'a' }), 0);
  assert.equal(nextMusic({ ...opts, queue: { ...ordered, shuffle: true } }), 2);
  assert.equal(
    nextMusic({
      ...opts,
      queue: { ...ordered, repeat: 'all', queue: ['2', '1'] }
    }),
    2
  );
  for (const overrides of [
    { queue: { ...ordered, repeat: 'one' } },
    { queue: { ...ordered, queue: ['1', '3', '2'] } },
    { queue: { ...ordered, queue: ['1'] } },
    { queue: { ...ordered, currentId: '2' } },
    { loop: { id: '1', start: 2, end: 3 } },
    { timer: { kind: 'chapter' } },
    { timer: { kind: 'title' } },
    { discreet: true },
    { here: 'speech' },
    { there: 'speech' },
    { next: { ...second, kind: 'video' } },
    { next: { ...second, missing: true } },
    { next: { ...second, path: '' } },
    { next: { ...second, preview: true } }
  ])
    assert.equal(nextMusic({ ...opts, ...overrides }), undefined);
  assert.equal(nextMusic({ ...opts, timer: { kind: 'clock' } }), 2);
});

test('one output at a time with symmetric fades and independent user volume', () => {
  assert.equal(fadeEnvelope(9, 10, 0, 2), 0.5);
  assert.equal(fadeEnvelope(1, 10, 2, 0), 0.5);
  assert.equal(fadeEnvelope(9, 10, 0, 0), 1);
  assert.equal(fadeEnvelope(3, NaN, 0, 2), 1);
  close(effectiveVolume(0.9, -6), 0.9 * 10 ** (-6 / 20));
  close(effectiveVolume(0.4, 6), 0.4 * 10 ** (6 / 20));
  assert.equal(effectiveVolume(0.99, 6), 1);
  assert.equal(effectiveVolume(0, 6), 0);
});
test('a native handoff can only claim its exact successor once', () => {
  const snapshot = { path: 'd:\\mix\\2.wav', joined: { from: '1', id: '2' } };
  assert.equal(handoff(opts, snapshot), 'accept');
  assert.equal(
    handoff({ ...opts, queue: { ...ordered, currentId: '2' } }, snapshot),
    'ignore'
  );
  assert.equal(handoff(opts, { path: 'D:/Mix/1.wav' }), 'ignore');
  assert.equal(handoff(opts, { ...snapshot, path: 'D:/Other.wav' }), 'discard');
  assert.equal(
    handoff({ ...opts, queue: { ...ordered, queue: ['1'] } }, snapshot),
    'discard'
  );
  assert.equal(
    handoff({ ...opts, timer: { kind: 'title', id: '1' } }, snapshot),
    'discard'
  );
});
