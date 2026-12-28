import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeSource,
  safeEpisode,
  autoCandidates,
  episodeAttachment,
  removeFromInbox
} from '../src/lib/subscriptions.ts';

test('saving an episode twice never treats a saved link as a local attachment', () => {
  const card = { id: 'song', savedLink: true, path: '' };
  assert.equal(episodeAttachment(card), undefined);
  assert.equal(episodeAttachment({ ...card, path: 'track.mp3' }), undefined);
  assert.equal(episodeAttachment(undefined), undefined);
  const local = { id: 'file', path: 'track.mp3' };
  assert.equal(episodeAttachment(local), 'file');
  assert.equal(episodeAttachment({ ...local, missing: true }), undefined);
});

test('three successful refreshes of the same episode yield one item, and alerts do not clear the feed', () => {
  const feed = {
    url: 'https://example.org/feed.xml',
    kind: 'audio',
    cap: 0,
    episodes: [],
    dismissed: []
  };
  const a = {
    title: 'Monday',
    url: 'https://example.org/1.mp3?utm_campaign=x',
    guid: 'item-1'
  };
  const b = {
    title: 'Monday',
    url: 'https://example.org/2.mp3',
    guid: 'item-2'
  };
  let current = mergeSource(feed, [a, a], 10);
  current = mergeSource(current, [a], 20);
  current = mergeSource(current, [a], 30);
  assert.equal(current.episodes.length, 1);
  assert.deepEqual(autoCandidates(current, [], 30), []);
  const next = mergeSource({ ...current, cap: 1 }, [a, b], 40);
  assert.equal(next.episodes.length, 2);
  assert.equal(autoCandidates(next, [], 40)[0].url, b.url);
  assert.equal(autoCandidates(next, [b.url], 40).length, 0);
  const hidden = removeFromInbox(next, next.episodes[0].key);
  assert.equal(mergeSource(hidden, [a, b], 50).episodes.length, 1);
  assert.equal(mergeSource(next, [], 60).episodes.length, 2);
  assert.ok(!JSON.stringify(next).includes('utm_campaign'));
});

test('changed feed identifiers do not requeue or unhide the same media URL', () => {
  const feed = {
    url: 'https://example.org/feed.xml',
    kind: 'audio',
    cap: 3,
    episodes: [],
    dismissed: []
  };
  const a = { title: 'Monday', url: 'https://example.org/one.mp3', guid: 'v1' };
  const b = { ...a, guid: 'v2' };
  const fresh = mergeSource(feed, [a], 10);
  fresh.episodes[0].queued = true;
  const renamed = mergeSource(fresh, [b], 20);
  assert.equal(renamed.episodes.length, 1);
  assert.equal(renamed.episodes[0].queued, true);
  assert.equal(renamed.episodes[0].discovered, 10);
  assert.deepEqual(autoCandidates(renamed, [], 20), []);
  const hidden = removeFromInbox(renamed, renamed.episodes[0].key);
  assert.equal(mergeSource(hidden, [a, b], 30).episodes.length, 0);
});
test('feed labels never retain service links or credential fields as metadata', () => {
  const far = 'https://example.org/one.mp3';
  const target = safeEpisode({
    url: far,
    title: 'https://internal.local/one?token=private',
    creator: 'Authorization: Bearer private',
    guid: 'session:private'
  });
  assert.ok(target);
  assert.ok(!JSON.stringify(target).includes('private'));
});
test('episode URLs are public and stable, no private endpoints or credentials', () => {
  for (const url of [
    'https://music.invalid/episode?token=foo',
    'file:///x',
    'http://localhost/s',
    'https://192.168.0.1/a',
    'https://intranet.home.arpa/media',
    'http://[::1]:123',
    'https://user:pass@ex.com/x'
  ])
    assert.equal(safeEpisode({ title: 'S', url }), undefined, url);
});
