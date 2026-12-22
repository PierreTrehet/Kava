import assert from 'node:assert/strict';
import test from 'node:test';
import { createJobFeed } from '../src/store/jobFeed.ts';
import { linkKey, splitLinks } from '../src/pages/Downloads/links.ts';
import { detectSourceLabelFromUrl } from '../src/lib/sourceLabels.ts';

function feed() {
  let state = { jobs: [], completed: null, loading: false };
  const set = (next) => {
    state = { ...state, ...(typeof next === 'function' ? next(state) : next) };
  };
  return { ...createJobFeed(set, (job) => job.status === 'done'), state: () => state };
}

test('initial history has one baseline and progress preserves completed entries', async () => {
  const store = feed();
  const snapshot = Array.from({ length: 5000 }, (_, i) => ({ id: String(i), status: 'done' }));
  const first = store.refresh(async () => snapshot);
  assert.equal(store.state().completed, null);
  assert.equal(
    store.refresh(() => Promise.reject(new Error('duplicate'))),
    first
  );
  await first;
  const history = store.state().completed;
  assert.equal(history.length, 5000);
  for (let pct = 0; pct < 100; pct++) {
    store.apply({ job: { id: 'new', status: 'running', pct }, removed: false });
    assert.equal(store.state().completed, history);
  }
  store.apply({ job: { id: 'new', status: 'done' }, removed: false });
  assert.equal(store.state().completed.length, 5001);
  store.apply({ jobs: snapshot.slice(1), removed: true });
  assert.deepEqual(
    store.state().jobs.map((job) => job.id),
    ['0', 'new']
  );
});

test('later updates win over stale snapshots including batch removals', async () => {
  const store = feed();
  const snapshot = ['a', 'b', 'c'].map((id) => ({ id, status: 'running' }));
  await store.refresh(async () => snapshot);
  const refresh = store.refresh(async () => snapshot);
  store.apply({ jobs: snapshot.slice(0, 2), removed: true });
  store.apply({
    jobs: [
      { id: 'c', status: 'done' },
      { id: 'a', status: 'paused' }
    ],
    removed: false
  });
  await refresh;
  assert.deepEqual(
    store
      .state()
      .jobs.map((job) => job.id)
      .sort(),
    ['a', 'c']
  );
  assert.deepEqual(store.state().completed, [{ id: 'c', status: 'done' }]);
  const update = store.refresh(async () => {
    throw new Error('unavailable');
  });
  await update;
  assert.equal(store.state().error, 'unavailable');
  assert.equal(store.state().loading, false);
  await store.refresh(async () => []);
  assert.deepEqual(store.state().jobs, []);
  assert.equal(store.state().error, undefined);
});

test('single title radio links deduplicate across watch, youtu.be and shorts', () => {
  const watch = 'https://www.youtube.com/watch?v=mMnFLnrNdpo&list=RDmMnFLnrNdpo&start_radio=1';
  const short = 'https://youtu.be/mMnFLnrNdpo?t=90';
  const shorts = 'https://youtube.com/shorts/mMnFLnrNdpo';
  assert.deepEqual(splitLinks([watch, short, shorts].join('\n'), []), {
    links: [watch],
    skipped: [short, shorts]
  });
  assert.equal(linkKey('https://youtube.com/playlist?list=PLabc'), null);
  assert.equal(linkKey('https://user:pw@example.org'), null);
  assert.equal(linkKey('file:///C:/media/song.mp3'), null);
  assert.equal(detectSourceLabelFromUrl('https://www.instagram.com/reel/abc'), 'Instagram');
  assert.equal(detectSourceLabelFromUrl('https://x.com/post/1'), 'X');
  assert.equal(detectSourceLabelFromUrl('https://example.org/?v=youtube.com'), 'example.org');
});
