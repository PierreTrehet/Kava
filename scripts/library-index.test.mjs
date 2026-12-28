import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldRefreshIndex,
  indexTotals
} from '../src/pages/Library/directoryIndex.ts';

test('disk notifications schedule one pass only while the local view is idle', () => {
  const rows = [{ state: 'ready' }, { state: 'changed' }];
  assert.equal(shouldRefreshIndex(rows), true);
  for (const state of ['pending', 'offline', 'partial', 'failed', 'ready']) {
    assert.equal(shouldRefreshIndex([{ state }]), false, state);
  }
  assert.equal(shouldRefreshIndex([...rows, { state: 'scanning' }]), false);
  assert.equal(shouldRefreshIndex([]), false);
});
test('disconnected and partial folders keep separate counts from pending work', () => {
  const rows = [
    { state: 'ready', available: 15000, missing: 200 },
    { state: 'partial', available: 2800, missing: 700 },
    { state: 'offline', available: 0, missing: 6000 },
    { state: 'changed', available: 300, missing: 0 }
  ];
  assert.deepEqual(indexTotals(rows), {
    available: 18100,
    missing: 6900,
    issues: 2,
    changed: 1
  });
});
