import test from 'node:test';
import assert from 'node:assert/strict';
import * as model from '../src/components/nearby/model.ts';
import { canPlay, isRemote } from '../src/lib/hybrid.ts';
import { snapshotOf } from '../src/lib/listening.ts';
import { usePlayerStore } from '../src/store/playerStore.ts';

const first = 'preview-phone-101';
const second = 'preview-phone-102';
const audio = {
  id: first,
  title: 'Matin',
  creator: 'Alice',
  format: 'mp3',
  kind: 'audio',
  size: 12436,
  seconds: 72
};
const video = { ...audio, id: second, kind: 'video', format: 'mp4' };
const phones = [{ peer: 'phone-a', name: 'Studio', items: [audio, video] }];
const local = {
  id: 'here',
  kind: 'audio',
  title: 'Matin',
  path: 'file.mp3',
  durationSec: 72,
  sizeBytes: 12436
};
const link = {
  ...local,
  id: 'link',
  path: '',
  savedLink: true,
  webpageUrl: 'https://example.org/'
};
const missing = { ...local, id: 'missing', missing: true };
const rows = [local, link, missing];
const ids = (entries) => entries.map((e) => e.id);

const pcFiles = ['here', 'more', 'third', 'outside'].map((id) => ({
  ...local,
  id
}));
const playlists = [
  { id: 'early', itemIds: ['here', 'more'] },
  { id: 'late', itemIds: ['more', 'third'] }
];
const selectedLists = { ids: ['here'], playlistIds: ['early', 'late'] };
const summary = (selection) =>
  model.selectionSummary(selection, pcFiles, playlists);
const change = (selection, field, ids, enable) =>
  model.changeStreaming(
    selection,
    summary(selection).inherited,
    field,
    ids,
    enable
  );

const empty = { ids: [], playlistIds: [] };
const whole = { ...empty, all: true };

test('only a fresh Streaming view defaults to the whole library, without granting access', () => {
  for (const initial of [undefined, empty, { ...empty, all: false }]) {
    assert.equal(model.streamingActive(initial), false);
    assert.deepEqual(model.streamingDraft(initial), {
      all: true,
      library: whole,
      manual: empty
    });
  }
  for (const saved of [
    selectedLists,
    { ids: ['missing'], playlistIds: [] },
    { ids: [], playlistIds: ['empty'] }
  ]) {
    assert.equal(model.streamingActive(saved), true);
    assert.equal(model.streamingDraft(saved).all, false);
    assert.deepEqual(model.streamingDraft(saved).manual, saved);
  }
  assert.equal(model.streamingActive(whole), true);
  assert.equal(model.streamingDraft(whole).all, true);
  assert.equal(model.streamingDraft(undefined, empty).all, false);
  assert.deepEqual(model.streamingDraft(whole, selectedLists), {
    all: false,
    library: whole,
    manual: selectedLists
  });
  const legacy = { ...selectedLists, excludedIds: ['more'] };
  const fromSend = model.streamingDraft(legacy, {
    ids: ['more'],
    playlistIds: []
  });
  assert.equal(fromSend.all, false);
  assert.deepEqual(fromSend.manual, {
    ids: ['here', 'more'],
    playlistIds: ['early', 'late']
  });
  assert.deepEqual(fromSend.library, { ...whole, excludedIds: ['more'] });
  const listFromSend = { ids: [], playlistIds: ['early'] };
  const scoped = model.streamingDraft(fromSend.library, listFromSend);
  assert.equal(scoped.all, false);
  assert.deepEqual(
    summary(scoped.manual).ids,
    ['here'],
    'a playlist shortcut must respect exclusions from a whole-library grant'
  );
  const named = model.streamingDraft(fromSend.library, selectedLists);
  assert.deepEqual(summary(named.manual).ids, ['here', 'third']);
});

test('whole-library grants follow compatible files without storing an expanded selection', () => {
  assert.deepEqual(model.selectionSummary(whole, [], []).ids, []);
  const excluded = change(whole, 'ids', ['here', 'third'], false);
  assert.deepEqual(excluded, { ...whole, excludedIds: ['here', 'third'] });
  assert.deepEqual(summary(excluded).ids, ['more', 'outside']);
  const changedIndex = [
    pcFiles[1],
    { ...local, id: 'new' },
    { ...local, id: 'unsupported', path: 'song.aiff' },
    link,
    missing,
    { ...local, id: first, preview: true }
  ];
  const current = model.selectionSummary(excluded, changedIndex, []);
  assert.deepEqual(current.ids, ['more', 'new']);
  assert.equal(current.invalid, 0);
  assert.equal(current.files, 2);
  const source = model.streamingSources(changedIndex, playlists);
  assert.deepEqual(model.availableStreaming(excluded, source), excluded);
  const restored = model.streamingDraft(excluded);
  assert.equal(restored.all, true);
  assert.deepEqual(restored.library, excluded);
  assert.deepEqual(restored.manual, empty);
  const updated = change(restored.library, 'ids', ['more'], false);
  assert.deepEqual(updated, {
    ...whole,
    excludedIds: ['here', 'third', 'more']
  });
  assert.deepEqual(summary(updated).ids, ['outside']);
  assert.deepEqual(
    change(updated, 'ids', ['here', 'third', 'more'], true),
    whole
  );
  assert.deepEqual(change(whole, 'playlistIds', ['early'], true), whole);
  assert.deepEqual(change(empty, 'ids', ids(pcFiles), true), {
    ids: ids(pcFiles),
    playlistIds: []
  });
});

test('streaming exclusions apply across overlapping lists without overriding explicit grants', () => {
  const grant = { ...selectedLists, excludedIds: ['here', 'more'] };
  assert.deepEqual(summary(grant).ids, ['here', 'third']);
  assert.equal(summary(grant).files, 2);
  assert.deepEqual(summary(selectedLists).ids, ['here', 'more', 'third']);
  const restored = model.mergeStreaming(grant, {
    ids: ['more'],
    playlistIds: []
  });
  assert.deepEqual(restored, {
    ids: ['here', 'more'],
    playlistIds: ['early', 'late']
  });
});

test('unchecking an inherited stream removes an explicit grant, checking it restores inheritance', () => {
  const removed = change(selectedLists, 'ids', ['here', 'more'], false);
  assert.deepEqual(removed, {
    ids: [],
    playlistIds: ['early', 'late'],
    excludedIds: ['here', 'more']
  });
  assert.deepEqual(summary(removed).ids, ['third']);
  const restored = change(removed, 'ids', ['more', 'outside'], true);
  assert.deepEqual(restored, {
    ids: ['outside'],
    playlistIds: ['early', 'late'],
    excludedIds: ['here']
  });
  assert.deepEqual(summary(restored).ids, ['outside', 'more', 'third']);
  assert.deepEqual(selectedLists, {
    ids: ['here'],
    playlistIds: ['early', 'late']
  });
});

test('streaming exclusions survive changing one list and are forgotten after removing the last list', () => {
  const grant = { ...selectedLists, excludedIds: ['more'] };
  const remaining = change(grant, 'playlistIds', ['early'], false);
  assert.deepEqual(remaining, {
    ids: ['here'],
    playlistIds: ['late'],
    excludedIds: ['more']
  });
  assert.deepEqual(summary(remaining).ids, ['here', 'third']);
  const none = change(remaining, 'playlistIds', ['late'], false);
  assert.deepEqual(none, { ids: ['here'], playlistIds: [] });
  assert.deepEqual(summary(change(none, 'playlistIds', ['early'], true)).ids, [
    'here',
    'more'
  ]);
  assert.deepEqual(
    change(grant, 'ids', ['here', 'more', 'third', 'outside'], true),
    { ids: ['here', 'outside'], playlistIds: ['early', 'late'] }
  );
});

test('Windows streams only audio and video formats accepted by the private protocol', () => {
  const audio = 'mp3 m4a m4b wav flac aac ogg opus oga'.split(' ');
  const video = 'mp4 m4v mov webm mkv avi 3gp ts'.split(' ');
  for (const kind of ['audio', 'video']) {
    for (const ext of [
      ...audio,
      ...video,
      'wma',
      'aiff',
      'wmv',
      'mpeg',
      'alac'
    ]) {
      const path = 'C:\\Kava\\Song.' + ext.toUpperCase();
      assert.equal(
        model.streamableFile({ ...local, path, kind }),
        (kind === 'audio' ? audio : video).includes(ext),
        kind + ' ' + ext
      );
    }
  }
  for (const path of [
    'no-extension',
    'C:\\Kava.mp3\\title',
    '.mp3',
    'file.',
    ''
  ]) {
    assert.equal(model.streamableFile({ ...local, path }), false, path);
  }
  const max = 128 * 1024 ** 3;
  assert.equal(model.streamableFile({ ...local, sizeBytes: max }), true);
  for (const sizeBytes of [0, -1, NaN, max + 1])
    assert.equal(model.streamableFile({ ...local, sizeBytes }), false);
  for (const entry of [missing, link, { ...local, preview: true }])
    assert.equal(model.streamableFile(entry), false);
  assert.ok(
    model.localFile({ ...local, path: 'song.wma' }),
    'local availability is independent of streaming compatibility'
  );
});

test('a streaming draft can drop just unavailable tracks and playlists, keeping its remaining exclusions', () => {
  const unsupported = { ...local, id: 'old', path: 'song.wma' };
  const source = model.streamingSources(
    [...pcFiles, unsupported, missing, link],
    [
      ...playlists,
      { id: 'empty', itemIds: [] },
      { id: 'oldList', itemIds: ['old', 'missing', 'link'] },
      { id: 'mixed', itemIds: ['old', 'more', 'link'] }
    ]
  );
  assert.deepEqual(ids(source.items), ['here', 'more', 'third', 'outside']);
  assert.deepEqual(ids(source.lists), ['early', 'late', 'mixed']);
  assert.deepEqual(source.lists.at(-1).itemIds, ['more']);
  const stale = {
    ids: ['old', 'missing', 'here', 'deleted'],
    playlistIds: ['mixed', 'oldList', 'empty', 'removed'],
    excludedIds: ['more']
  };
  assert.deepEqual(model.availableStreaming(stale, source), {
    ids: ['here'],
    playlistIds: ['mixed'],
    excludedIds: ['more']
  });
  assert.deepEqual(
    model.availableStreaming({ ...stale, playlistIds: ['empty'] }, source),
    { ids: ['here'], playlistIds: [] }
  );
  assert.equal(stale.ids.length, 4);
});

test('a scoped phone stream is playable with no path, account or link', () => {
  const item = {
    id: first,
    phoneStream: { peer: 'phone-a', format: 'mp3' },
    path: '',
    preview: true
  };
  assert.equal(isRemote(item), true);
  assert.equal(canPlay(item), true);
  assert.equal(canPlay({ ...item, phoneStream: undefined }), false);
});

test('a queue handoff can never re-share a temporary phone item', () => {
  assert.deepEqual(
    model.handoff({
      currentId: 'here',
      queue: ['here', first, 'next', second],
      progressSec: 3
    }),
    { ids: ['here', 'next'], playlistIds: [], queuePosition: 3000 }
  );
  assert.equal(
    model.handoff({ currentId: first, queue: [first, 'next'], progressSec: 2 }),
    null
  );
});

test('location filters preserve unrelated namesakes and local links without importing phone entries', () => {
  assert.equal(typeof model.phoneEntries, 'function');
  const streams = model.phoneEntries(phones);
  const visible = (location) =>
    model.locationItems(rows, streams, location, true);
  assert.deepEqual(ids(visible('all')), [
    'here',
    'link',
    'missing',
    first,
    second
  ]);
  assert.deepEqual(ids(visible('pc')), ['here']);
  assert.deepEqual(ids(visible('phone')), [first, second]);
  assert.equal(streams[0].sourceLabel, 'Studio');
  assert.equal(streams[0].uploader, 'Alice');
  assert.equal(streams[0].path, '');
  assert.equal(streams[0].preview, true);
  assert.equal(streams[0].webpageUrl, undefined);
  assert.deepEqual(ids(rows), ['here', 'link', 'missing']);
  assert.equal(model.locationItems(rows, [], 'phone', false), rows);
});

test('only a currently playable, matching local file suppresses the phone copy', () => {
  assert.equal(typeof model.phoneEntries, 'function');
  const localMatch = (localId, kind = 'audio') =>
    model.phoneEntries([
      { ...phones[0], items: [{ ...audio, kind, localId }] }
    ]);
  assert.deepEqual(
    ids(model.locationItems(rows, localMatch('here'), 'phone', true)),
    []
  );
  assert.deepEqual(
    ids(model.locationItems(rows, localMatch('here', 'video'), 'phone', true)),
    [first]
  );
  for (const id of ['missing', 'link', 'elsewhere', null]) {
    assert.deepEqual(
      ids(model.locationItems(rows, localMatch(id), 'phone', true)),
      [first]
    );
  }
});

test('a stale file size cannot suppress a phone item after a local replacement', () => {
  const streams = model.phoneEntries([
    { ...phones[0], items: [{ ...audio, localId: 'here' }] }
  ]);
  assert.deepEqual(
    ids(
      model.locationItems(
        [{ ...local, sizeBytes: 12437 }],
        streams,
        'phone',
        true
      )
    ),
    [first]
  );
});

test('phone artwork stays an opaque capability, never an online URL or local path', () => {
  const token = 'phone-art-' + 'a'.repeat(32);
  const cover = (artwork) =>
    model.phoneEntries([{ ...phones[0], items: [{ ...audio, artwork }] }])[0];
  assert.equal(cover(token).phoneStream.artwork, token);
  assert.equal(cover(token).artworkPath, undefined);
  for (const invalid of [
    'https://example.org/avatar',
    'file:///C:/media',
    '../' + token,
    'phone-art-123',
    token + '/',
    undefined,
    null
  ]) {
    assert.equal(cover(invalid).phoneStream.artwork, undefined);
  }
});

test('disconnect removes withdrawn entries in both queue orders, preserving a local decoder', () => {
  const p = usePlayerStore.getState();
  p.load('here', ['here', first, second], 'mpv', 26);
  p.play();
  p.toggleShuffle();
  assert.equal(typeof model.withdrawPhoneItems, 'function');
  model.withdrawPhoneItems(usePlayerStore.getState(), new Set([first]));
  assert.equal(usePlayerStore.getState().currentId, 'here');
  assert.equal(usePlayerStore.getState().progressSec, 26);
  assert.equal(usePlayerStore.getState().status, 'playing');
  p.toggleShuffle();
  assert.deepEqual(usePlayerStore.getState().queue, ['here', second]);
  p.load(second, ['here', second], 'video', 34);
  p.play();
  model.withdrawPhoneItems(usePlayerStore.getState(), new Set([second]));
  assert.equal(usePlayerStore.getState().currentId, null);
  assert.equal(usePlayerStore.getState().status, 'idle');
  assert.deepEqual(usePlayerStore.getState().queue, ['here']);
});

test('temporary tracks stay out of restored playback, including shuffle order', () => {
  const entries = ['here', first, second];
  const player = {
    currentId: 'here',
    queue: entries,
    originalOrder: [second, first, 'here'],
    shuffle: true
  };
  const known = new Set(entries);
  assert.deepEqual(snapshotOf(player, known).queue, ['here']);
  assert.deepEqual(snapshotOf(player, known).originalOrder, ['here']);
  assert.equal(snapshotOf({ ...player, currentId: first }, known), undefined);
});
