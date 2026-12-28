import test from 'node:test';
import assert from 'node:assert/strict';
import {
  planRuleTags,
  updateRuleTags,
  parseLabels,
  renameTag,
  editDetails,
  orderedTracks,
  compareVersion,
  composeForTime,
  mergeLists,
  matchRule,
  offlinePlan,
  indexCreators,
  reorder,
  m3uEntries,
  exportM3u
} from '../src/lib/curation.ts';

test('tag undo restores affected filters only, including deletions and merged labels', () => {
  const views = [
    { id: 'a', name: 'Fond', rule: { tags: ['A', 'B'], favorite: true } },
    { id: 'b', name: 'Projet', rule: { tags: ['B'] } }
  ];
  for (const target of ['B', '', 'Nouveau']) {
    const plan = planRuleTags(views, 'a', target);
    assert.equal(plan.length, 1);
    const renamed = updateRuleTags(views, plan);
    assert.deepEqual(
      renamed[0].rule.tags,
      target === 'Nouveau' ? ['Nouveau', 'B'] : ['B']
    );
    assert.equal(renamed[1], views[1]);
    const edited = renamed.map((view) => ({
      ...view,
      name: 'Autre',
      rule: { ...view.rule, artist: 'X' }
    }));
    const undone = updateRuleTags(edited, plan, true);
    assert.deepEqual(undone[0].rule, {
      tags: ['A', 'B'],
      favorite: true,
      artist: 'X'
    });
    assert.equal(undone[0].name, 'Autre');
    assert.equal(undone[1], edited[1]);
    const revised = { ...renamed[0], rule: { tags: ['Autre'] } };
    assert.equal(updateRuleTags([revised], plan, true)[0], revised);
    assert.deepEqual(updateRuleTags([], plan, true), []);
  }
});

const song = {
  id: 's',
  title: 'Évasion',
  uploader: 'Live',
  path: 'D:/Vacances/Évasion.mp3',
  durationSec: 120,
  kind: 'audio',
  sizeBytes: 110,
  webpageUrl: 'https://example.org/s'
};
const b = {
  ...song,
  id: 'b',
  path: 'D:/Album/2.mp3',
  durationSec: 95,
  webpageUrl: 'https://example.org/b'
};
const c = { ...song, id: 'c', path: 'D:/Album/1.mp3', durationSec: 180 };
const d = { ...song, id: 'd', path: '', savedLink: true };
const details = {
  s: {
    tags: ['Cours', 'À revoir'],
    artist: 'Original',
    album: 'Escales',
    disc: 2,
    track: 1,
    contributors: ['Lilou']
  },
  b: { artist: 'Original', album: 'Escales', disc: 1, track: 9 },
  c: { artist: 'Original', album: 'Escales', disc: 1, track: 2 }
};

test('edits only changed fields, preserves extra labels, reset retains private choices', () => {
  assert.deepEqual(parseLabels('Vacances, Cours, vacances,  '), [
    'Vacances',
    'Cours'
  ]);
  const update = editDetails(
    details.s,
    { tags: 'Voyage, Cours', notes: 'Étape 1' },
    true
  );
  assert.deepEqual(update.tags, ['Cours', 'À revoir', 'Voyage']);
  assert.equal(update.album, 'Escales');
  const reset = editDetails({ ...update, hideSource: true }, {}, false, true);
  assert.ok(reset.hideSource && !reset.artist && !reset.album && !reset.track);
  assert.equal(reset.notes, 'Étape 1');
  assert.deepEqual(renameTag(update.tags, 'cours', 'Voyage'), [
    'Voyage',
    'À revoir'
  ]);
  assert.deepEqual(renameTag(update.tags, 'À revoir', ''), ['Cours', 'Voyage']);
});

test('dynamic filters include unfiled items and use the same source and format as the library', () => {
  assert.ok(matchRule(song, details.s, { folderId: '__none', format: 'mp3' }));
  assert.equal(
    matchRule({ ...song, folderId: 'folder-1' }, details.s, {
      folderId: '__none'
    }),
    false
  );
  assert.ok(
    matchRule({ ...song, source: 'youtube', folderId: 'folder-1' }, details.s, {
      source: 'youtube',
      folderId: 'folder-1'
    })
  );
});

test('versions never merge on title, size or original page alone', () => {
  assert.equal(compareVersion(song, b), 'title');
  assert.equal(compareVersion(song, c), 'source');
  assert.equal(compareVersion(song, { ...c, part: 3 }), 'title');
  assert.equal(compareVersion(song, c, 'aaaa', 'bbbb'), 'source');
  assert.equal(compareVersion(song, c, 'aaaa', 'aaaa'), 'identical');
  assert.equal(compareVersion(song, { ...b, title: 'Inconnu' }), null);
});

test('performer, publisher and contributors are distinct, albums honor disc then track', () => {
  const all = [song, b, c];
  const index = indexCreators(all, details);
  assert.equal(
    index.find((i) => i.name === 'Live').roles.includes('Compte'),
    true
  );
  assert.deepEqual(index.find((i) => i.name === 'Lilou').ids, ['s']);
  assert.deepEqual(
    orderedTracks(all, details).map((x) => x.id),
    ['c', 'b', 's']
  );
  assert.deepEqual(
    all.map((x) => x.id),
    ['s', 'b', 'c']
  );
});

test('a dynamic view matches all tags, search, time, membership and listening state', () => {
  const rule = {
    q: 'evasion original',
    tags: ['cours', 'À revoir'],
    minutes: 1,
    kind: 'audio',
    status: 'started',
    unlisted: true
  };
  const matches = (item, flags = {}) =>
    matchRule(item, details.s, rule, { started: true, ...flags });
  assert.ok(matches(song));
  assert.ok(!matches(song, { done: true }));
  assert.ok(!matches(song, { listed: true }));
  assert.ok(!matches({ ...song, durationSec: 59 }));
  assert.ok(!matchRule(song, { tags: ['Cours'] }, rule, { started: true }));
});

test('playlists interleave and reorder by stable IDs, leaving originals alone', () => {
  const a = Array.from({ length: 10 }, (_, i) => i + ''),
    other = Array.from({ length: 10 }, (_, i) => i + 7 + '');
  const diff = mergeLists(a, other, true);
  assert.equal(diff.union.length, 17);
  assert.deepEqual(diff.common, ['7', '8', '9']);
  assert.deepEqual(diff.union.slice(0, 6), ['0', '7', '1', '8', '2', '9']);
  assert.deepEqual(reorder(a, 9, 0), ['9', ...a.slice(0, 9)]);
  assert.equal(mergeLists(a, other, false).second.length, 7);
  assert.equal(a[0], '0');
});

test('timed queues prefer unseen whole local songs without duplicates or unknown durations', () => {
  const result = composeForTime(
    [song, d, b, c, c, { ...c, id: 'u', durationSec: undefined }],
    280,
    new Set(['s'])
  );
  assert.deepEqual(
    result.items.map((x) => x.id),
    ['b', 'c']
  );
  assert.equal(result.remaining, 5);
  assert.equal(result.unknown, 1);
  const report = offlinePlan(
    [song, song, c, d, { ...b, missing: true }, undefined],
    200,
    290
  );
  assert.deepEqual(
    [
      report.bytes,
      report.seconds,
      report.absent,
      report.links,
      report.overBudget
    ],
    [220, 300, 2, 1, true]
  );
});

test('M3U keeps explicit media paths, not private labels or injected controls', () => {
  const risky = [
    'https://site.test/song?user=hidden',
    'private token = hidden',
    'C:\\Users\\hidden\\note',
    'bearer hidden',
    'sessionid=hidden',
    '/sdcard/hidden.mp4',
    'token%3Dhidden'
  ];
  const media = risky.map((title, i) => ({
    ...song,
    path: 'C:/Music/' + i + '.mp3',
    title
  }));
  const text = exportM3u(
    [...media, { ...song, title: 'Écouter\n#EXT-X-KEY: bad' }],
    'C:/Music/best.m3u8'
  );
  assert.equal(text.includes('hidden'), false);
  assert.ok(text.includes('0.mp3') && text.includes('Écouter'));
  assert.equal(
    text.split(/\r?\n/).filter((line) => line.startsWith('#EXT-X')).length,
    0
  );
});

test('M3U8 keeps useful local paths but never writes credential fields or unavailable files', () => {
  const names = [
    'D:/Musique/Été 100 %/05 - Nuit.mp3',
    'D:/Musique/#1.mp3',
    'D:/Musique/token=DEMO/Intro.wav',
    'D:/Musique/ART/api-key%3A%20DEMO.wav',
    'D:/Musique/Session%255FID%253DDEMO/Intro.wav',
    'D:/Musique/Bearer%09DEMO.mp3',
    'D:/Musique/Jeton\u0000DEMO.mp3',
    'https://example.invalid/Intro.wav',
    String.raw`\\external\drop\DEMO.wav`,
    'D:/Musique/missing.mp3'
  ];
  const rows = names.map((path, i) => ({
    id: String(i),
    path,
    title: 'Album',
    missing: i === names.length - 1
  }));
  const payload = exportM3u(rows, 'D:/Musique/Mix.m3u8');
  assert.doesNotMatch(payload, /DEMO|missing|external|invalid|Bearer|token/i);
  assert.match(payload, /Été 100 %\/05 - Nuit.mp3/);
  assert.match(payload, /\.\/#1.mp3/);
  assert.deepEqual(
    m3uEntries(payload, 'D:/Musique/Mix.m3u8', rows).map((row) => row.id),
    ['0', '1']
  );
});

test('M3U8 refuses to choose between homonyms, even if one is temporarily absent', () => {
  const first = { id: 'one', path: 'D:/Albums/A/Titre.wav', missing: true };
  const second = { id: 'two', path: 'D:/Albums/B/Titre.wav' };
  const rows = [first, second];
  assert.equal(m3uEntries('Titre.wav', '', rows)[0].reason, 'ambiguous');
  assert.equal(
    m3uEntries('Titre.wav', 'D:/Albums/A/Mix.m3u8', rows)[0].id,
    undefined
  );
  const samePath = [second, { id: 'copy', path: 'd:/albums/b/titre.wav' }];
  assert.equal(
    m3uEntries('Titre.wav', 'D:/Albums/B/Mix.m3u8', samePath)[0].reason,
    'ambiguous'
  );
});

test('M3U8 is offline, accent preserving, scoped by full path and never mistaken for HLS', () => {
  const text = exportM3u([song, b, song, d], 'D:\\Vacances\\Liste.m3u8');
  assert.ok(text.includes('Évasion.mp3') && !text.includes('https:'));
  const scan = m3uEntries(
    '\ufeff' + text + '\nhttps://test.invalid/show?token=secure\nmissing.mp3',
    'D:\\Vacances\\Liste.m3u8',
    [b, song]
  );
  assert.deepEqual(
    scan.map((i) => i.id),
    ['s', 'b', 's', undefined, undefined]
  );
  assert.equal(scan[3].reason, 'network');
  assert.ok(!JSON.stringify(scan).includes('secure'));
  assert.throws(
    () => m3uEntries('#EXTM3U\n#EXT-X-TARGETDURATION:20\ntrack.ts', '', []),
    /HLS/
  );
  assert.equal(
    m3uEntries('1.mp3', '', [c, { ...c, id: '4', path: 'D:/Other/1.mp3' }])[0]
      .reason,
    'ambiguous'
  );
});
