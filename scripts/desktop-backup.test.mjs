import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makeBackup,
  parseBackup,
  importPlan,
  combineBackup
} from '../src/lib/desktopBackup.ts';

test('restore retains newer group members and follows explicit moves only once', () => {
  const archived = makeBackup(snapshot);
  const latest = makeBackup({
    ...snapshot,
    lists: [...lists, { id: 'latest', name: 'Nouvelle liste', itemIds: [] }],
    universes: [{ ...snapshot.universes[0], playlists: ['latest', 'b', 'a'] }]
  });
  const incoming = {
    ...archived,
    universes: [
      { ...archived.universes[0], playlists: ['a'] },
      { ...archived.universes[0], id: 'moved', playlists: ['b'] }
    ]
  };
  const merged = combineBackup(latest, incoming);
  assert.deepEqual(
    merged.universes.map((g) => g.playlists),
    [['a', 'latest'], ['b']]
  );
  assert.deepEqual(combineBackup(merged, incoming), merged);
});
test('an export placeholder never overwrites the private original on the same device', () => {
  const raw = 'notes locales https://example.org/memo\nà lire';
  const unsanitized = {
    ...snapshot,
    marks: [{ ...snapshot.marks[0], text: raw }],
    views: [{ ...snapshot.views[0], rule: { q: 'C:/archive' } }]
  };
  const archived = makeBackup(unsanitized);
  assert(!JSON.stringify(archived).includes('archive'));
  assert(!JSON.stringify(archived).includes('memo'));
  const local = {
    ...archived,
    marks: unsanitized.marks,
    views: unsanitized.views
  };
  const merged = combineBackup(local, archived);
  assert.equal(merged.marks[0].text, raw);
  assert.equal(merged.views[0].rule.q, 'C:/archive');
  const restored = combineBackup(local, {
    ...archived,
    marks: [{ ...archived.marks[0], text: 'Un vrai changement' }]
  });
  assert.equal(restored.marks[0].text, 'Un vrai changement');
});

const item = {
  id: 'fs-aaa',
  path: 'C:/private/one.mp3',
  webpageUrl: 'https://my.site/protected?token=x',
  durationSec: 4500,
  title: 'Song'
};
const lists = [
  { id: 'a', name: 'Sport', itemIds: ['fs-aaa', 'remote'] },
  { id: 'b', name: 'École', itemIds: ['fs-aaa'] }
];
const sha = 'a'.repeat(64);
const snapshot = {
  items: [
    item,
    {
      id: 'remote',
      path: '',
      webpageUrl: 'https://secret.invalid',
      savedLink: true
    }
  ],
  lists,
  favorites: ['fs-aaa', 'remote'],
  pins: ['b'],
  hidden: ['remote'],
  done: ['remote'],
  positions: [
    { id: 'fs-aaa', position: 813.25, duration: 4500, updatedAt: 112 }
  ],
  views: [
    {
      id: 'rule',
      name: 'À revoir',
      rule: {
        q: 'Cours',
        kind: 'audio',
        minutes: 20,
        tags: ['À revoir'],
        favorite: true,
        playlistId: 'b',
        unknown: 'private'
      }
    }
  ],
  marks: [{ id: 'cue', mediaId: 'fs-aaa', time: 92, text: 'Exercice' }],
  universes: [
    {
      id: 'g',
      title: 'Voiture',
      description: 'Famille',
      playlists: ['a', 'b'],
      cover: 'fs-aaa',
      color: '#112233'
    }
  ],
  details: {
    'fs-aaa': {
      artist: 'Ella',
      tags: ['À revoir'],
      artwork: 'C:/private/a.jpg',
      notes: 'https://secret.invalid',
      contributors: ['Jazz']
    }
  },
  hashes: { 'fs-aaa': sha },
  history: ['private'],
  session: ['private']
};
test('backup whitelists durable organization fields, without paths, session, credentials or sensitive addresses', () => {
  const backup = makeBackup(snapshot);
  const data = JSON.stringify(backup);
  for (const forbidden of [
    'protected',
    'private',
    'http',
    'token',
    'webpageUrl',
    'session',
    'history',
    'artwork',
    'notes'
  ])
    assert.equal(data.includes(forbidden), false, forbidden);
  const read = parseBackup(data);
  assert.deepEqual(
    read.playlists.map((l) => l.itemIds),
    [['fs-aaa', 'remote'], ['fs-aaa']]
  );
  assert.deepEqual(read.positions, snapshot.positions);
  assert.deepEqual(read.favorites, snapshot.favorites);
  assert.equal(read.views[0].rule.minutes, 20);
  assert.equal(read.details['fs-aaa'].artist, 'Ella');
  assert.equal(read.details['fs-aaa'].artwork, undefined);
  assert.equal(read.marks[0].text, 'Exercice');
});
test('a missing path cannot outrank a verified file when restoring an archive', () => {
  const archive = makeBackup(snapshot);
  const old = { id: 'fs-aaa', missing: true };
  const moved = { id: 'fs-new' };
  const page = { id: 'remote', savedLink: true };
  const unique = importPlan(archive, [old, moved, page], { 'fs-new': sha });
  assert.equal(unique.matched, 2);
  assert.deepEqual(unique.backup.favorites, ['fs-new', 'remote']);
  assert.deepEqual(
    unique.backup.playlists.map((row) => row.itemIds),
    [['fs-new', 'remote'], ['fs-new']]
  );
  assert.equal(unique.backup.positions[0].id, 'fs-new');
  assert.equal(unique.backup.marks[0].mediaId, 'fs-new');
  assert.equal(unique.backup.universes[0].cover, 'fs-new');
  assert.equal(unique.backup.details['fs-new'].artist, 'Ella');
  for (const [candidates, hashes] of [
    [[old, page], {}],
    [[item, page], {}],
    [[old, page, moved, { id: 'other' }], { 'fs-new': sha, other: sha }]
  ]) {
    const plan = importPlan(archive, candidates, hashes);
    assert.deepEqual(plan.unresolved, ['fs-aaa']);
    assert.deepEqual(plan.backup.favorites, ['remote']);
    assert.deepEqual(plan.backup.positions, []);
  }
  const stale = importPlan(archive, [old, moved], {
    'fs-aaa': sha,
    'fs-new': sha
  });
  assert.deepEqual(stale.backup.favorites, ['fs-new']);
  const strong = importPlan(archive, [item, moved], {
    'fs-aaa': sha,
    'fs-new': sha
  });
  assert.deepEqual(strong.backup.favorites, ['fs-aaa']);
  const ordinary = importPlan(makeBackup({ ...snapshot, hashes: {} }), [
    old,
    page
  ]);
  assert.deepEqual(ordinary.backup.favorites, ['fs-aaa', 'remote']);
});
test('maps exact identities then unambiguous hashes and leaves missing media unresolved', () => {
  const archive = parseBackup(JSON.stringify(makeBackup(snapshot)));
  const plan = importPlan(archive, [{ id: 'reimported' }], { reimported: sha });
  assert.deepEqual(plan.unresolved, ['remote']);
  assert.deepEqual(
    plan.backup.playlists.map((l) => l.itemIds),
    [['reimported'], ['reimported']]
  );
  assert.equal(plan.backup.marks[0].mediaId, 'reimported');
  assert.equal(plan.backup.positions[0].id, 'reimported');
  assert.equal(plan.backup.details.reimported.tags[0], 'À revoir');
  assert.equal(plan.backup.universes[0].cover, 'reimported');
  assert.equal(
    importPlan(archive, [{ id: 'c' }, { id: 'd' }], { c: sha, d: sha })
      .unresolved.length,
    2
  );
  assert.equal(
    importPlan(archive, [{ id: 'fs-aaa' }], { 'fs-aaa': '0'.repeat(64) })
      .unresolved.length,
    2
  );
});
test('restoring twice never duplicates or discards new favorites, memberships or newer positions', () => {
  const archive = makeBackup(snapshot);
  const local = {
    ...archive,
    favorites: ['other'],
    positions: [{ ...archive.positions[0], updatedAt: 113, position: 45 }],
    playlists: [{ id: 'b', name: 'Renommée', itemIds: ['other', 'fs-aaa'] }]
  };
  const merged = combineBackup(local, archive);
  const twice = combineBackup(merged, archive);
  assert.deepEqual(twice, merged);
  assert.deepEqual(merged.playlists.find((l) => l.id === 'b').itemIds, [
    'fs-aaa',
    'other'
  ]);
  assert.equal(merged.playlists.find((l) => l.id === 'b').name, 'Renommée');
  assert.equal(merged.positions[0].position, 45);
  assert.equal(merged.favorites.length, 3);
});
test('rejects malformed imports and sanitizes URLs in free text', () => {
  const base = makeBackup(snapshot);
  for (const raw of [
    null,
    {},
    { ...base, version: 3 },
    { ...base, playlists: [...base.playlists, base.playlists[0]] },
    { ...base, positions: [{ id: 'fs-aaa', position: -20, duration: 50 }] },
    { ...base, marks: [{ id: 'x', mediaId: 'unknown', time: 0, text: 'Bad' }] },
    { ...base, media: [{ id: '__proto__' }] }
  ])
    assert.throws(() => parseBackup(JSON.stringify(raw)));
  const clean = makeBackup({
    ...snapshot,
    marks: [{ ...snapshot.marks[0], text: 'source https://secret.invalid/a' }],
    views: [
      { ...snapshot.views[0], rule: { q: 'Authorization: Bearer secret' } }
    ]
  });
  assert.ok(!JSON.stringify(clean).includes('secret'));
});
