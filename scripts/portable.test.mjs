import test from 'node:test';
import assert from 'node:assert/strict';
import {
  portableMode,
  partSizes,
  canPublishArchive,
  portableCounts,
  selectedLists,
  listPage
} from '../src/pages/Library/portable.ts';

test('split export is explicit and importing its directory uses ordinary folder discovery', () => {
  assert.equal(portableMode('export', 'parts'), 'exportParts');
  assert.equal(portableMode('export', 'zip'), 'exportZip');
  assert.equal(portableMode('export', 'folder'), 'exportFolder');
  assert.equal(portableMode('import', 'parts'), 'importFolder');
  assert.equal(portableMode('import', 'zip'), 'importZip');
  assert.equal(portableMode('import', 'folder'), 'importFolder');
});

test('the volume preview counts the last part exactly, including even and tiny archives', () => {
  const gib = 2 ** 30;
  assert.deepEqual(partSizes({ bytes: 5, size: 5 }), {
    full: 0,
    last: 5,
    count: 1
  });
  assert.deepEqual(partSizes({ bytes: 2 * gib, size: gib }), {
    full: 1,
    last: gib,
    count: 2
  });
  assert.deepEqual(partSizes({ bytes: 2 * gib + 7, size: gib }), {
    full: 2,
    last: 7,
    count: 3
  });
  assert.deepEqual(partSizes({ bytes: 4096 * gib, size: gib }), {
    full: 4095,
    last: gib,
    count: 4096
  });
});

test('a deliberately empty playlist can be transported, a failed selection cannot', () => {
  const empty = { groups: [{ name: 'Vide', count: 0 }], entries: [] };
  const missing = { ...empty, entries: [{ status: 'missing', bytes: 0 }] };
  assert.equal(canPublishArchive(empty, true), true);
  assert.equal(canPublishArchive(empty, false), true);
  assert.equal(canPublishArchive(missing, true), false);
  assert.equal(canPublishArchive({ groups: [], entries: [] }, true), false);
});

test('portable preview distinguishes known, unsupported and absent files from new bytes', () => {
  const rows = [
    { title: 'Leçon', status: 'ready', bytes: 1234 },
    { title: 'Already', status: 'present', bytes: 1234 },
    { title: 'Absent', status: 'missing', bytes: 777 },
    { title: 'Unknown', status: 'unsupported', bytes: 321 }
  ];
  assert.deepEqual(portableCounts(rows), {
    ready: 1,
    present: 1,
    missing: 1,
    unsupported: 1,
    bytes: 1234
  });
  assert.deepEqual(listPage(rows, 'lecon', 0, 50).items, [rows[0]]);
});

test('portable selections survive a search and are never broadened to new items', () => {
  const lists = Array.from({ length: 5020 }, (_, i) => ({
    id: String(i),
    name: 'Série ' + i
  }));
  const chosen = ['5002', '9', 'deleted'];
  assert.deepEqual(selectedLists(chosen, lists), ['5002', '9']);
  const page = listPage(lists, 'serie 500', 5500, 50);
  assert.equal(page.total, 11);
  assert.equal(page.start, 0);
  assert.equal(page.items.length, 11);
  assert.equal(listPage(lists, '', 5000, 50).items.length, 20);
});
