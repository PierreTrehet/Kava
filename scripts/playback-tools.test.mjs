import test from 'node:test';
import assert from 'node:assert/strict';
import {
  categoryOf,
  speechSeek,
  nextChapter,
  loopAt,
  timeCode,
  clipRange,
  langKey,
  preferStream,
  mixPolicy,
  levelAdjustment,
  remaining,
  estimateClip
} from '../src/lib/playbackTools.ts';

const voice = {
  id: 'voice',
  kind: 'audio',
  source: 'rss',
  path: 'T:/Cours.mp3',
  durationSec: 1800
};
const music = {
  id: 'song',
  kind: 'audio',
  source: 'unknown',
  path: 'T:/Mix.mp3',
  durationSec: 195
};
const clip = { ...voice, id: 'movie', kind: 'video' };
test('spoken settings follow the selected category and constrain seeks to media bounds', () => {
  assert.equal(categoryOf(voice), 'speech');
  assert.equal(categoryOf(music), 'music');
  assert.equal(categoryOf({ ...music, durationSec: 601 }), 'speech');
  assert.equal(categoryOf(clip), 'video');
  assert.equal(categoryOf(clip, 'speech'), 'speech');
  assert.equal(speechSeek(6, -10, 600), 0);
  assert.equal(speechSeek(590, 20, 600), 600);
  assert.equal(speechSeek(590, 20, 0), 610);
});
test('chapter ends and timers never carry over to another track', () => {
  const chapters = [
    { start: 0, end: 59, title: 'A' },
    { start: 59, end: 90, title: 'B' }
  ];
  assert.equal(nextChapter(chapters, 1).end, 59);
  assert.equal(nextChapter(chapters, 59).title, 'B');
  assert.equal(nextChapter(chapters, 95), undefined);
  assert.equal(remaining({ kind: 'clock', at: 11000 }, 5000, 'v', 3, 10, 1), 6);
  assert.equal(
    remaining({ kind: 'chapter', id: 'v', at: 59 }, 0, 'v', 9, 100, 2),
    25
  );
  assert.equal(remaining({ kind: 'title', id: 'v' }, 0, 'other', 9, 100, 1), 0);
});
test('passages preserve exact boundaries and never seek the next title', () => {
  const loop = { id: 'a', start: 2.26, end: 8.15 };
  assert.equal(loopAt(loop, 'b', 9), undefined);
  assert.equal(loopAt(loop, 'a', 7), undefined);
  assert.equal(loopAt(loop, 'a', 8.18), 2.26);
  assert.equal(loopAt(loop, 'a', 1), 2.26);
  assert.equal(timeCode('1:02:03,7'), 3723.7);
  assert.equal(timeCode('13.005'), 13.005);
  assert.equal(timeCode('02:70'), undefined);
  assert.equal(timeCode('-1'), undefined);
  assert.deepEqual(clipRange('0:09', '0:12.5', 17), { start: 9, end: 12.5 });
  assert.equal(clipRange('00:14', '00:15', 14), undefined);
  assert.equal(clipRange('5', '4', 17), undefined);
  assert.ok(estimateClip(10, 1e6, 30) > 0);
});
test('language selection survives reordered streams and reports unavailable preferences', () => {
  assert.equal(langKey('fra'), 'fr');
  assert.equal(langKey('fr-CA'), 'fr');
  assert.equal(langKey('spa'), 'es');
  const streams = [{ language: 'eng' }, { language: 'fra' }];
  assert.deepEqual(preferStream(streams, 'fr'), { index: 1, missing: false });
  assert.deepEqual(preferStream(streams.slice().reverse(), 'fr'), {
    index: 0,
    missing: false
  });
  assert.deepEqual(preferStream(streams, 'ja'), { index: 0, missing: true });
  assert.deepEqual(preferStream([], 'fr', -1), { index: -1, missing: true });
});
test('only local music can use continuous playback and album boundaries override the fade', () => {
  const other = { ...music, id: 'other' };
  const opts = { enabled: true, fade: 5 };
  assert.equal(mixPolicy(music, other, 'music', 'music', opts, true), 0);
  assert.equal(mixPolicy(music, other, 'music', 'music', opts, false), 5);
  for (const next of [clip, voice, null, { ...other, path: '' }, music])
    assert.equal(
      mixPolicy(
        music,
        next,
        'music',
        next === voice ? 'speech' : 'music',
        opts,
        false
      ),
      undefined
    );
  assert.equal(
    mixPolicy(
      music,
      other,
      'music',
      'music',
      { ...opts, enabled: false },
      false
    ),
    undefined
  );
});
test('gain mode uses tags first, optional local analysis second and respects peaks', () => {
  const tags = { track: 6, trackPeak: 0.97, album: -4, albumPeak: 0.75 };
  assert.equal(levelAdjustment('off', tags), 0);
  assert.equal(levelAdjustment('album', tags), -4);
  assert.ok(levelAdjustment('track', tags) < 1);
  assert.equal(levelAdjustment('track', {}, { gain: 3, peak: 0.4 }), 3);
  assert.equal(
    levelAdjustment('track', { track: -2 }, { gain: -6, peak: 1 }),
    -2
  );
  assert.equal(levelAdjustment('track', { track: 40 }), 12);
  assert.equal(levelAdjustment('album', {}), 0);
});
