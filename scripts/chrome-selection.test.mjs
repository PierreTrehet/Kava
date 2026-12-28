import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chooseQuality,
  estimate,
  matchFilter,
  summarize,
  splitInput,
  diagnosis
} from '../chrome/selection.js';

test('Chrome · distinguer la préférence, la source et le fichier', () => {
  assert.deepEqual(chooseQuality([1080, 360], 720, 'lower'), {
    source: 360,
    reason: 'lower'
  });
  assert.deepEqual(chooseQuality([1080], 720, 'lower'), {
    source: 1080,
    reason: 'higher'
  });
  assert.deepEqual(chooseQuality([1080, 480], 1000, 'nearest'), {
    source: 1080,
    reason: 'higher'
  });
  assert.deepEqual(chooseQuality([1080, 480], 720, 'strict'), {
    source: null,
    reason: 'strict'
  });
  assert.deepEqual(chooseQuality([], 720, 'lower'), {
    source: null,
    reason: 'unknown'
  });
  assert.deepEqual(chooseQuality([360, 1080, 720, 720], 720, 'strict'), {
    source: 720,
    reason: 'exact'
  });
  assert.deepEqual(chooseQuality([360], null, 'nearest'), {
    source: null,
    reason: 'auto'
  });
});

test('Chrome · poids du lot partiellement connu, y compris le MP3', () => {
  const clips = {
    sizes: { 360: 100000, 720: 500000 },
    sourceBytes: 500000,
    duration: 20
  };
  assert.equal(estimate(clips, 'video', 360), 100000);
  assert.equal(estimate(clips, 'video', 0), 500000);
  assert.equal(estimate(clips, 'audio', 128), 320000);
  assert.equal(estimate({}, 'audio', 192), null);
  const result = summarize([
    {
      bytes: 100000,
      reason: 'lower',
      hidden: true,
      target: 'video',
      source: 360
    },
    {
      bytes: null,
      reason: 'strict',
      hidden: false,
      target: 'audio',
      source: null
    },
    {
      bytes: 400000,
      reason: 'exact',
      hidden: false,
      target: 'video',
      source: 720
    }
  ]);
  assert.deepEqual(result, {
    count: 3,
    hidden: 1,
    unknown: 1,
    bytes: 500000,
    exceptions: 2,
    mixed: true,
    blocked: 1
  });
});

test('Chrome · provenance X, auteur incertain, recherche et filtres', () => {
  const filters = {
    scope: 'author',
    currentAuthor: 'carnet',
    currentPost: '5'
  };
  const track = {
    title: 'Une île',
    artist: 'André',
    duration: 21,
    video: true,
    audio: false,
    checked: true
  };
  assert.ok(matchFilter({ author: 'carnet', post: '6' }, track, filters));
  assert.ok(!matchFilter({ author: '', post: '5' }, track, filters));
  assert.ok(
    !matchFilter({ author: 'carnet', post: '6', suggestion: true }, track, {
      ...filters,
      scope: 'thread'
    })
  );
  assert.ok(
    !matchFilter({ author: 'carnet', post: '6' }, track, {
      ...filters,
      scope: 'post'
    })
  );
  assert.ok(
    matchFilter({ post: '5' }, track, {
      ...filters,
      scope: 'post',
      text: 'ile andre',
      filter: 'checked'
    })
  );
  assert.ok(matchFilter({}, track, { filter: 'short' }));
  assert.ok(!matchFilter({}, track, { filter: 'sound' }));
  assert.ok(
    matchFilter({ state: 'instagram' }, null, { filter: 'unavailable' })
  );
  assert.ok(
    !matchFilter({ state: 'pending' }, null, { filter: 'unavailable' })
  );
});

test('Chrome · les groupes de 50 gardent les autres liens, doublons et erreurs', () => {
  const urls = Array.from(
    { length: 54 },
    (_, i) => 'https://example.org/' + i + '.mp4'
  );
  const input = [
    ...urls,
    urls[0] + '#t=5',
    'pas un lien',
    'https://example.org/secret.mp4?token=secret',
    'https://user:pw@example.org/media.mp4',
    'file:///C:/private.mp3'
  ].join('\n');
  const batch = splitInput(input);
  assert.deepEqual(
    batch.groups.map((g) => g.length),
    [50, 4]
  );
  assert.equal(batch.groups[1][3].url, urls[53]);
  assert.deepEqual(
    batch.issues.map(({ line, reason }) => [line, reason]),
    [
      [55, 'duplicate'],
      [56, 'invalid'],
      [57, 'temporary'],
      [58, 'invalid'],
      [59, 'invalid']
    ]
  );
  assert.doesNotMatch(
    JSON.stringify(batch),
    /secret|user:pw|private|pas un lien/
  );
  assert.equal(
    splitInput(
      'https://youtu.be/abcdefghijk\nhttps://www.youtube.com/watch?v=abcdefghijk&list=RDxy'
    ).issues[0].reason,
    'duplicate'
  );
  const privateLinks = splitInput(
    [
      '/%74oken/session-secret/clip.mp4',
      '/user?AWSAccessKeyId=secret',
      '/track.mp3?apiKey=secret',
      '/clip.mp4?hdntl=secret',
      '/clip.mp4?access-token=secret'
    ]
      .map((p) => 'https://studio.example' + p)
      .join('\n')
  );
  assert.equal(privateLinks.issues.length, 5);
  assert.doesNotMatch(JSON.stringify(privateLinks), /secret/);
  const denied = splitInput(
    [
      'http://127.0.0.1/audio.mp3',
      'https://192.168.1.2/clip.mp4',
      'https://studio.local/clip.mp4',
      'https://salle.lan/clip.mp4',
      'https://private.home.arpa/clip.mp4',
      'https://public.example:8080/podcast.mp3',
      'https://[::1]/movie.m4v'
    ].join('\n')
  );
  assert.equal(denied.groups.length, 0);
  assert.equal(denied.issues.length, 7);
  assert.doesNotMatch(
    JSON.stringify(denied),
    /192\.168|\.local|\.lan|home\.arpa|::1|https?:/
  );
});

test('Chrome · le rapport volontaire ne contient aucune donnée confidentielle', () => {
  const report = diagnosis({
    version: '1.2.0',
    desktop: '0.5.0',
    engine: '2026.12.01',
    step: 'analyze',
    error: 'unknown',
    title: 'Confidentiel',
    url: 'https://site.example/secret',
    path: 'C:/personnel',
    user: 'abc123'
  });
  assert.match(report, /1\.2\.0/);
  assert.match(report, /0\.5\.0/);
  assert.match(report, /2026\.12\.01/);
  assert.match(report, /Analyse/i);
  assert.doesNotMatch(report, /secret|personnel|Confidentiel|abc123|supprim/i);
  assert.doesNotMatch(
    diagnosis({
      version: 'https://secret',
      desktop: 'C:/personnel',
      step: 'abc123',
      error: 'abc123'
    }),
    /secret|personnel|abc123/
  );
});
