import test from 'node:test';
import assert from 'node:assert/strict';
import {
  selectionSummary,
  handoff,
  matchesBookmark,
  manualCode,
  enoughSpace,
  tvAccess,
  networkChoice
} from '../src/components/nearby/model.ts';

test('a TV grant requires a selected stream and consent specific to the current PC endpoint', () => {
  const peer = {
    id: 'a',
    selection: { ids: ['x'], playlistIds: [] },
    policy: { stream: false }
  };
  const first = { castEpoch: 'first', cast: {} };
  const granted = { castEpoch: 'first', cast: { a: null } };
  const playing = { castEpoch: 'first', cast: { a: '192.168.1.23' } };
  assert.equal(tvAccess(first, peer), null);
  peer.policy.stream = true;
  assert.equal(tvAccess(null, peer), null);
  assert.equal(
    tvAccess(first, { ...peer, selection: { ids: [], playlistIds: [] } }),
    null
  );
  assert.deepEqual(tvAccess(first, peer), {
    type: 'cast',
    peer: 'a',
    epoch: 'first',
    allow: true
  });
  assert.deepEqual(tvAccess(granted, peer), {
    type: 'cast',
    peer: 'a',
    epoch: 'first',
    allow: false
  });
  assert.deepEqual(tvAccess(playing, peer), tvAccess(granted, peer));
  assert.equal(tvAccess(playing, { ...peer, id: 'b' }).allow, true);
  assert.deepEqual(tvAccess({ castEpoch: 'second', cast: {} }, peer), {
    type: 'cast',
    peer: 'a',
    epoch: 'second',
    allow: true
  });
});

test('a changed network never silently moves the active listener', () => {
  const old = '192.168.0.10';
  const next = '192.168.0.12';
  assert.deepEqual(networkChoice([next, old], old, old), {
    missing: false,
    choices: [next],
    address: next
  });
  assert.deepEqual(networkChoice([next], old, old), {
    missing: true,
    choices: [next],
    address: next
  });
  assert.deepEqual(networkChoice([], old, old), {
    missing: true,
    choices: [],
    address: ''
  });
  assert.deepEqual(networkChoice([old, next], undefined, next), {
    missing: false,
    choices: [old, next],
    address: next
  });
});

test('one copy for multiple memberships and preserve original ordering', () => {
  const lists = [
    { id: 'list1', itemIds: ['a', 'b'] },
    { id: 'list2', itemIds: ['c', 'a'] }
  ];
  const items = [
    { id: 'a', sizeBytes: 40, path: 'x' },
    { id: 'b', sizeBytes: 10, path: 'y' },
    {
      id: 'c',
      sizeBytes: 20,
      missing: true,
      webpageUrl: 'https://www.youtube.com/watch?v=123456789ab'
    }
  ];
  const result = selectionSummary(
    { ids: ['b'], playlistIds: ['list2', 'list1'] },
    items,
    lists
  );
  assert.deepEqual(result.ids, ['b', 'c', 'a']);
  assert.equal(result.bytes, 50);
  assert.equal(result.pages, 1);
  assert.equal(result.invalid, 0);
  assert.equal(
    selectionSummary(
      { ids: ['deleted'], playlistIds: ['deleted'] },
      items,
      lists
    ).invalid,
    2
  );
});

test('handoff contains active item, exact position, then upcoming items only', () => {
  assert.deepEqual(
    handoff({
      currentId: 'b',
      queue: ['a', 'b', 'c', 'c'],
      progressSec: 4.237
    }),
    { ids: ['b', 'c'], playlistIds: [], queuePosition: 4237 }
  );
  assert.equal(handoff({ currentId: null, queue: [], progressSec: 4 }), null);
  assert.deepEqual(
    handoff({ currentId: 'a', queue: ['a', 'b'], progressSec: 0 }),
    { ids: ['a', 'b'], playlistIds: [], queuePosition: 0 }
  );
  assert.equal(
    handoff({ currentId: 'a', queue: ['a'], progressSec: Number.NaN }),
    null
  );
});

test('only apply a matching inactive bookmark from the PC listener', () => {
  const update = { id: 'a', millis: 3000, duration: 900000, expected: 42000 };
  const state = [{ id: 'a', position: 42, duration: 900 }];
  assert.equal(matchesBookmark(update, state, 'a'), false);
  assert.equal(matchesBookmark(update, state, 'b'), true);
  assert.equal(matchesBookmark({ ...update, millis: 0 }, state, 'b'), true);
  assert.equal(matchesBookmark({ ...update, millis: 0 }, state, 'a'), false);
  assert.equal(
    matchesBookmark(update, [{ ...state[0], position: 1 }], 'b'),
    false
  );
  assert.equal(
    matchesBookmark({ ...update, millis: 990000 }, state, 'b'),
    false
  );
  assert.equal(
    matchesBookmark({ ...update, millis: update.duration }, state, 'b'),
    false
  );
});

test('accepted Android positions survive reload without changing the local thresholds', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const saved = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value)
    }
  });
  try {
    const { usePlaybackPositions: store } =
      await import('../src/store/playbackPositions.ts?nearby');
    store.getState().save('ordinary', 2, 900);
    assert.deepEqual(store.getState().records, []);
    store.getState().save('episode', 44, 900);
    store.getState().saveSynced('episode', 2001, 900000, 12345);
    store.getState().saveSynced('film', 598100, 600000, 67890);
    const { usePlaybackPositions: after } =
      await import('../src/store/playbackPositions.ts?nearby-reload');
    assert.deepEqual(after.getState().records, [
      { id: 'film', position: 598.1, duration: 600, updatedAt: 67890 },
      { id: 'episode', position: 2.001, duration: 900, updatedAt: 12345 }
    ]);
    after.getState().saveSynced('episode', 900000, 900000, 76543);
    assert.equal(after.getState().records[1].position, 2.001);
    after.getState().saveSynced('episode', 0, 900000, 99999);
    assert.deepEqual(
      after.getState().records.map((r) => r.id),
      ['film']
    );
    after.getState().save('film', 598.2, 600);
    assert.deepEqual(after.getState().records, []);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});

test('manual codes retain leading zeroes and disk checks include temporary copies', () => {
  assert.equal(manualCode('00000123'), '0000 0123');
  assert.equal(
    manualCode('ab12af004ea0546def620ea0'),
    'AB12 AF00 4EA0 546D EF62 0EA0'
  );
  assert.equal(enoughSpace({ peak: 1024, free: 1024 }), false);
  assert.equal(
    enoughSpace({ peak: 1024, free: 1024 + 32 * 1024 * 1024 }),
    true
  );
  assert.equal(enoughSpace({ peak: 0, free: 0 }), true);
});
