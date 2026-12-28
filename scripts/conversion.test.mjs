import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initialOptions,
  changeFormat,
  outputHeights,
  frameRates,
  conversionPlan,
  previewName,
  defaultTemplate,
  outputDirectory,
  outputPath,
  pathsMatch
} from '../src/lib/conversion.ts';
import {
  clearFacets,
  filterMedia,
  indexMedia,
  NO_COLLECTION,
  pickerGroups
} from '../src/lib/conversionPicker.ts';
import { sourceOf } from '../src/lib/sourceLabels.ts';

const meta = {
  kind: 'video',
  container: 'mp4',
  title: 'Le lagon',
  artist: 'Kava',
  streams: [
    { kind: 'video', index: 0, width: 540, height: 960, fps: 24 },
    { kind: 'audio', index: 1, codec: 'aac', label: 'EN' },
    { kind: 'subtitle', index: 2, codec: 'mov_text' },
    { kind: 'audio', index: 3, codec: 'aac', label: 'FR', is_default: true }
  ]
};
const mp4 = {
  kind: 'video',
  mode: 'encode',
  container: 'mp4',
  video_codec: 'libx264',
  audio_codec: 'aac',
  supports_subtitles: true,
  supports_chapters: true
};
const mp3 = {
  kind: 'audio',
  mode: 'encode',
  container: 'mp3',
  audio_codec: 'libmp3lame'
};
const fast = {
  kind: 'video',
  mode: 'remux',
  container: 'mkv',
  supports_subtitles: true
};
const path = 'C:\\Videos\\Lagon.mp4';
const out = { dir: 'C:\\Kava', template: '', overwrite: false };

test('output options adapt to the real picture, frame rate and encoder', () => {
  assert.deepEqual(outputHeights(960), [720, 540, 480, 360, 240]);
  assert.deepEqual(outputHeights(180), []);
  assert.deepEqual(frameRates(24), [20, 15]);
  assert.equal(frameRates(59.94)[0], 50);
  const webm = {
    ...mp4,
    container: 'webm',
    video_codec: 'libvpx-vp9',
    audio_codec: 'libopus'
  };
  const settings = changeFormat(mp4, webm, meta, {
    ...initialOptions(mp4, meta),
    crf: '18',
    maxHeight: '540',
    fps: '20',
    preset: 'slow'
  });
  const plan = conversionPlan(path, meta, webm, settings, out);
  assert.deepEqual(plan.target.params, {
    videoCrf: 24,
    maxHeight: 540,
    fps: 20
  });
  assert.equal(plan.options.copySubs, true);
  assert.equal(plan.options.copyChapters, true);
  assert.equal(
    plan.options.audioStream,
    undefined,
    'all tracks by default for video'
  );
});

test('audio extraction selects the default track by stream index and drops stale video options', () => {
  const video = initialOptions(mp4, meta);
  const audio = changeFormat(mp4, mp3, meta, {
    ...video,
    maxHeight: '480',
    fps: '20',
    preset: 'slow'
  });
  const plan = conversionPlan(path, meta, mp3, audio, out);
  assert.deepEqual(plan.target, {
    container: 'mp3',
    acodec: 'libmp3lame',
    params: { audioBitrate: 320 }
  });
  assert.deepEqual(plan.options, {
    remux: false,
    loudnorm: false,
    audioStream: 3,
    copySubs: false,
    copyChapters: false
  });
  const flac = { ...mp3, container: 'flac', audio_codec: 'flac' };
  const modified = changeFormat(mp3, flac, meta, {
    ...audio,
    audioStream: '1',
    normalize: true
  });
  const lossless = conversionPlan(path, meta, flac, modified, out);
  assert.deepEqual(lossless.target.params, {});
  assert.equal(lossless.options.audioStream, 1);
  assert.equal(lossless.options.loudnorm, true);
  assert.equal(
    outputDirectory({ kind: 'video', folderPath: 'C:\\Videos' }, mp3, {
      audio: 'C:\\Music'
    }),
    'C:\\Music'
  );
  assert.equal(
    outputDirectory({ kind: 'video', folderPath: 'C:\\Videos' }, mp4, {
      video: 'C:\\Kava'
    }),
    'C:\\Videos'
  );
});

test('quick copy never enables encoders or normalization, even with stale settings', () => {
  const changed = {
    ...initialOptions(mp4, meta),
    maxHeight: '720',
    fps: '24',
    normalize: true,
    copyChapters: true
  };
  const plan = conversionPlan(path, meta, fast, changed, out);
  assert.deepEqual(plan.target, { container: 'mkv', params: {} });
  assert.deepEqual(plan.options, {
    remux: true,
    loudnorm: false,
    copySubs: true,
    copyChapters: false
  });
  assert.equal(
    conversionPlan(
      path,
      { streams: [meta.streams[0]] },
      { ...mp4, audio_codec: undefined },
      changed,
      out
    ).options.loudnorm,
    false
  );
});

test('the filename preview protects the original and supports plain names and templates', () => {
  assert.equal(
    previewName(path, meta, 'mp3', ''),
    'Kava - Le lagon [conv-mp3].mp3'
  );
  const bare = { ...meta, artist: ' ', title: undefined };
  assert.equal(
    previewName(path, bare, 'mkv', defaultTemplate(bare)),
    'Lagon [conv-mkv].mkv'
  );
  assert.equal(
    previewName(path, meta, 'mp3', 'Nouvel audio.MP3'),
    'Nouvel audio.MP3'
  );
  assert.equal(
    previewName(path, meta, 'webm', '%(id)s · %(title)s.%(ext)s', 'test'),
    'test · Le lagon.webm'
  );
  assert.equal(
    previewName(path, meta, 'flac', '../Archive: %(title)s?'),
    'Archive Le lagon.flac'
  );
  assert.equal(outputPath('C:\\Audio\\', 'Demo.wav'), 'C:\\Audio\\Demo.wav');
  assert(pathsMatch('c:/videos/LAGON.mp4', path));
  assert(!pathsMatch('C:/Audio/Lagon.mp4', path));
});

const media = [
  { id: '1', kind: 'audio', source: 'youtube', playlistId: 'p', folderId: 'a' },
  { id: '2', kind: 'video', source: 'youtube', playlistId: 'p', folderId: 'v' },
  {
    id: '3',
    kind: 'video',
    source: 'instagram',
    playlistId: 'p',
    folderId: 'v'
  },
  { id: '4', kind: 'video', source: 'youtube', playlistId: 't', folderId: 'v' },
  { id: '5', kind: 'video', source: 'unknown', sourceLabel: 'Local' },
  {
    id: '6',
    kind: 'audio',
    source: 'unknown',
    webpageUrl: 'https://x.com/example/status/1',
    sourceLabel: 'Inconnue'
  }
];
const rows = indexMedia(media, sourceOf);

test('picker indexes every membership and counts one file once across filters', () => {
  const all = indexMedia(media, sourceOf, [
    { id: 'p', itemIds: ['1', '2', '3'] },
    { id: 't', itemIds: ['4', '2'] },
    { id: 'second', itemIds: ['2', '2', '5'] }
  ]);
  const groups = pickerGroups(all, 'playlist', (row) => row.playlist, 'fr');
  assert.deepEqual(
    groups.map(([key]) => key),
    [NO_COLLECTION, 'p', 'second', 't']
  );
  const select = (playlist) =>
    filterMedia(all, 'all', { ...clearFacets, playlist }, () => true);
  const subset = select('second');
  assert.deepEqual(
    subset.results.map((row) => row.item.id),
    ['2', '5']
  );
  assert.deepEqual(subset.counts.kind, { all: 2, audio: 0, video: 2 });
  assert.deepEqual(
    [...select(NO_COLLECTION).results.map((row) => row.item.id)],
    ['6']
  );
  assert.equal(select('').counts.kind.all, media.length);
  const narrowed = filterMedia(
    all,
    'video',
    { playlist: 't', folder: 'v', source: 'youtube' },
    () => true
  );
  assert.deepEqual(
    narrowed.results.map((row) => row.item.id),
    ['2', '4']
  );
  assert.deepEqual(Object.fromEntries(narrowed.counts.playlist), {
    p: 1,
    t: 2,
    second: 1
  });
  assert.deepEqual(Object.fromEntries(narrowed.counts.source), { youtube: 2 });
});

test('picker shows only the intersection but keeps the other choices discoverable', () => {
  const { results, counts } = filterMedia(
    rows,
    'video',
    { playlist: 'p', folder: 'v', source: 'youtube' },
    () => true
  );
  assert.deepEqual(
    results.map((r) => r.item.id),
    ['2']
  );
  assert.deepEqual(Object.fromEntries(counts.source), {
    youtube: 1,
    instagram: 1
  });
  assert.deepEqual(Object.fromEntries(counts.playlist), { p: 1, t: 1 });
  assert.deepEqual(counts.kind, { all: 1, audio: 0, video: 1 });
  const narrowed = filterMedia(
    rows,
    'video',
    { ...clearFacets, playlist: 'p' },
    (item) => item.id !== '3'
  );
  assert.deepEqual(narrowed.counts.kind, { all: 2, audio: 1, video: 1 });
  assert.deepEqual(
    narrowed.results.map((r) => r.item.id),
    ['2']
  );
  assert(!narrowed.counts.source.has('instagram'));
});

test('picker retains unassigned files, local items and sources deduced from older links', () => {
  const unassigned = filterMedia(
    rows,
    'all',
    { ...clearFacets, playlist: NO_COLLECTION, folder: NO_COLLECTION },
    () => true
  );
  assert.deepEqual(
    unassigned.results.map((i) => i.source),
    ['Local', 'X']
  );
  const groups = pickerGroups(rows, 'playlist', (r) => r.playlist, 'fr');
  assert.deepEqual(
    groups.map(([key]) => key),
    [NO_COLLECTION, 'p', 't']
  );
  assert.deepEqual(
    filterMedia(rows, 'all', clearFacets, () => true).results.map(
      (r) => r.item
    ),
    media
  );
  assert.equal(
    filterMedia(
      rows,
      'audio',
      { ...clearFacets, source: 'instagram' },
      () => true
    ).results.length,
    0
  );
});
