import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCaptions,
  makeVtt,
  noteSheet,
  captionTitle,
  trackHits,
  safeShare
} from '../src/lib/captions.ts';

const raw =
  '\ufeff1\r\n00:00:01,150 --> 00:00:02,720\r\n<i>À bientôt</i>\r\n& merci\r\n\r\n2\r\n00:02:00,025 --> 00:02:01,005\r\nbonjour';
test('SRT and WebVTT round trip with fractional time, tags, speaker and notes', () => {
  const list = parseCaptions(raw);
  assert.deepEqual(list, [
    { start: 1.15, end: 2.72, text: 'À bientôt\n& merci' },
    { start: 120.025, end: 121.005, text: 'bonjour' }
  ]);
  assert.deepEqual(parseCaptions(makeVtt(list)), list);
  const vtt =
    'WEBVTT test\n\nNOTE imported\nanother line\n\none\n00:02.000 --> 00:05.010 align:start\n<v Anna>Éclair &amp; ciel</v>\n\nSTYLE\n::cue{color:red}';
  assert.deepEqual(parseCaptions(vtt), [
    { start: 2, end: 5.01, text: 'Éclair & ciel' }
  ]);
  assert.equal(
    captionTitle('C:\\Mes données\\parent\\Film.en-US.SRT'),
    'Film.en-US'
  );
});
test('malformed tracks do not silently replace a valid selection', () => {
  for (const s of [
    'invalid',
    '1\n00:00:59,100 --> 00:00:30,000\nbad',
    '00:00:00.000 --> 00:60:01.000\nbad',
    raw + '\x00',
    '00:06.100 --> 00:07.000\n '
  ])
    assert.throws(() => parseCaptions(s));
  const safe = parseCaptions(
    'WEBVTT\n\n00:01.000 --> 00:02.000\n<c.red>Hi</c><img src=x>&lt; &amp; &gt;'
  );
  assert.equal(safe[0].text, 'Hi< & >');
  assert.doesNotMatch(makeVtt(safe), /<img|<c\.red/);
});
test('subtitles and bookmarks are searchable by text and return the exact title and time', () => {
  const cues = parseCaptions(raw);
  assert.deepEqual(
    trackHits('merc bientot', [
      { mediaId: 'a', key: '1', label: 'FR', cues, indexed: true },
      { mediaId: 'b', key: '2', label: 'FR 2', cues, indexed: true },
      { mediaId: 'c', key: '3', label: 'FR', cues, indexed: false }
    ]).map((h) => [h.mediaId, h.at, h.label]),
    [
      ['a', 1.15, 'FR'],
      ['b', 1.15, 'FR 2']
    ]
  );
  assert.equal(trackHits('', []).length, 0);
});
test('frequent words do not push other episodes beyond the result limit', () => {
  const cue = { start: 2, end: 3, text: 'Deuxième passage' };
  const track = { key: 'srt', label: 'Cours', language: 'fr', indexed: true };
  const hits = trackHits('deuxieme', [
    {
      ...track,
      mediaId: 'long',
      cues: Array.from({ length: 400 }, (_, i) => ({
        ...cue,
        start: i,
        end: i + 1
      }))
    },
    { ...track, mediaId: 'short', cues: [cue] }
  ]);
  assert.equal(hits.length, 250);
  assert.equal(hits[1].mediaId, 'short');
});
test('note files contain the selected title, marks, ranges and personal notes only', () => {
  const options = {
    title: 'Découverte',
    notes:
      'essai\nCookie: test\nC:\\Users\\local\\data\n[photo](file:///secret)\n![image](https://example.org/1)\n/home/atelier/secret\n<script>foo</script>',
    source: 'https://www.example.org/fiche?v=1&utm_campaign=pub',
    marks: [
      { time: 32.5, text: 'Vidéo', end: 35.4 },
      { time: 2, text: 'Passage préféré' }
    ]
  };
  const text = noteSheet(options, 'md', false);
  assert.match(text, /^# Découverte/);
  assert.match(text, /00:02.*Passage préféré[\s\S]*00:32\.5.*00:35\.4.*Vidéo/);
  assert.doesNotMatch(text, /cookie|file:|c:\\|\/home\/|https?|<script>/i);
  const opted = noteSheet(options, 'txt', true);
  assert.match(opted, /https:\/\/www\.example\.org\/fiche\?v=1/);
  assert.doesNotMatch(opted, /utm_|^#/);
  for (const url of [
    'https://u:p@example.org/',
    'https://private.test/?token=abc',
    'http://192.168.1.1/private',
    'https://localhost:1234',
    'https://[::1]/f',
    'file:///C:/secret',
    'https://pc.local/wifi',
    'https://10.1.2.4/media'
  ])
    assert.equal(safeShare(url), null);
});
