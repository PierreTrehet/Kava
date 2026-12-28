import test from 'node:test';
import assert from 'node:assert/strict';
import {
  builtInProfiles,
  conversionRows,
  enqueueRows,
  parseProfiles,
  resultFor,
  targetBytes
} from '../src/lib/conversionBatch.ts';

const phone = builtInProfiles.phone;
const audio = builtInProfiles.audio;
const paths = { audio: 'C:\\Music', video: 'C:\\Movies' };
const id = '1fbe2c2a-00cb-4815-a055-929a42f8d8b8';
const video = {
  kind: 'video',
  mode: 'encode',
  container: 'mp4',
  video_codec: 'libx264',
  audio_codec: 'aac',
  supports_subtitles: true
};
const mp3 = {
  kind: 'audio',
  mode: 'encode',
  container: 'mp3',
  audio_codec: 'libmp3lame'
};
const m4a = { ...mp3, container: 'm4a', audio_codec: 'aac' };
const meta = {
  kind: 'video',
  duration_sec: 600,
  title: 'Test < vidéo >',
  streams: [
    { kind: 'video', index: 0, width: 1920, height: 1080, fps: 60 },
    { kind: 'audio', index: 1, channels: 2 },
    { kind: 'audio', index: 2, channels: 6, is_default: true },
    { kind: 'subtitle', index: 3 }
  ]
};
const source = (n, fields = {}, suggestions = [video, mp3, m4a]) => ({
  id: 'id-' + n,
  title: 'Title ' + n,
  path: 'D:\\' + n + '\\Film.mov',
  preparation: { meta: { ...meta, ...fields }, suggestions }
});
const planFor = (item, profile, reserved = []) =>
  conversionRows([item], paths, profile, id, reserved)[0];

test('ten independent sources keep their own choice, safe names and failures; retry excludes successes', async () => {
  const items = Array.from({ length: 9 }, (_, n) => source(n));
  items.splice(
    3,
    0,
    source(50, { streams: meta.streams.slice(0, 1) }, [
      { ...video, audio_codec: null }
    ])
  );
  const rows = conversionRows(items, paths, audio, id, [
    'C:\\Music\\Film [Kava].mp3'
  ]);
  assert.equal(rows.length, 10);
  assert.equal(rows.filter((r) => r.plan).length, 9);
  assert.equal(rows[3].issue, 'noAudio');
  const ready = rows.filter((r) => r.plan);
  assert.equal(new Set(ready.map((r) => r.plan.out.template)).size, 9);
  assert.equal(ready[0].plan.out.template, 'Film [Kava] (1).mp3');
  for (const { plan } of ready) {
    assert.equal(plan.out.overwrite, false);
    assert.equal(plan.out.dir, paths.audio);
    assert.equal(plan.options.audioStream, 2);
    assert.equal(plan.target.vcodec, undefined);
    assert.equal(plan.target.params.audioBitrate, 192);
    assert.equal(plan.batch.id, id);
    assert.ok(plan.batch.estimatedBytes > 14_000_000);
  }
  const sent = [];
  const failed = await enqueueRows(rows, async (plan) => {
    if (plan.sourcePath === items[1].path) throw new Error('changed');
    sent.push(plan.sourcePath);
  });
  assert.equal(sent.length, 8);
  assert.deepEqual(
    failed.map((i) => i.id),
    [items[1].id]
  );
  await enqueueRows(conversionRows(failed, paths, audio, id), async (plan) => {
    sent.push(plan.sourcePath);
  });
  assert.equal(new Set(sent).size, 9);
  assert.equal(sent.length, 9);
});

test('phone profile adapts to audio, silent video and dimensions; unknown media stays blocked', () => {
  const small = planFor(
    source(
      0,
      {
        streams: [{ kind: 'video', index: 0, height: 179, width: 321, fps: 12 }]
      },
      [{ ...video, audio_codec: null }]
    ),
    phone
  );
  assert.equal(small.plan.target.params.maxHeight, 178);
  assert.equal(small.plan.target.params.fps, undefined);
  assert.equal(small.plan.target.params.audioBitrate, undefined);
  assert.equal(small.plan.target.acodec, undefined);
  const sound = source(1, { kind: 'audio', streams: [meta.streams[1]] }, [
    m4a,
    mp3
  ]);
  assert.equal(planFor(sound, phone).plan.target.container, 'm4a');
  assert.equal(planFor(sound, { ...phone, format: 'mp4' }).issue, 'noVideo');
  assert.equal(planFor({ ...sound, path: '' }, phone).issue, 'missing');
  assert.equal(planFor({ ...sound, missing: true }, phone).issue, 'missing');
  assert.equal(
    planFor({ ...sound, preparation: undefined, failed: true }, phone).issue,
    'unreadable'
  );
  const normal = planFor(source(3), phone).plan;
  assert.equal(normal.target.params.maxHeight, 720);
  assert.equal(normal.target.params.fps, 30);
  assert.equal(normal.target.params.channels, 2);
  assert.equal(normal.target.params.videoBitrate, undefined);
  assert.ok(normal.target.params.videoCrf);
});

test('a decimal 100 MB budget leaves muxing and timing headroom, adjusts resolution and never fakes a guarantee', () => {
  const target = { ...phone, maxBytes: 100_000_000 };
  const result = planFor(source(1), target);
  const params = result.plan.target.params;
  assert.equal(params.videoCrf, undefined);
  assert.ok(params.maxHeight < phone.height);
  assert.ok(params.videoBitrate >= 180);
  assert.ok(
    (params.videoBitrate + params.audioBitrate) * 125 * 600 < 94_000_000
  );
  assert.ok(result.plan.batch.estimatedBytes < 100_000_000);
  assert.equal(result.plan.batch.profile.maxBytes, 100_000_000);
  assert.equal(result.plan.options.copySubs, true);
  assert.equal(result.plan.options.audioStream, 2);
  assert.equal(
    planFor(source(3, { duration_sec: 0 }), target).issue,
    'duration'
  );
  assert.equal(
    planFor(source(4, { duration_sec: 3600 }), {
      ...target,
      maxBytes: 1_000_000
    }).issue,
    'tooSmall'
  );
  const compact = planFor(source(5), { ...audio, maxBytes: 8_000_000 });
  assert.equal(compact.plan.target.params.audioBitrate, 96);
  assert.equal(compact.plan.batch.profile.audioBitrate, 192);
  assert.equal(targetBytes('100,5'), 100_500_000);
  for (const value of [
    '0',
    '-1',
    'Infinity',
    'NaN',
    '1a',
    '1e9',
    '100001',
    '0.01'
  ])
    assert.equal(targetBytes(value), null);
});

test('size status uses the measured result in the journal, including after restart', () => {
  const plan = planFor(source(3), { ...phone, maxBytes: 100_000_000 }).plan;
  const job = {
    params_json: JSON.stringify(plan),
    status: 'done',
    size_bytes: 100_000_001
  };
  assert.equal(resultFor(job).exceeded, true);
  assert.equal(resultFor({ ...job, size_bytes: 100_000_000 }).exceeded, false);
  assert.equal(resultFor({ ...job, status: 'error' }).exceeded, false);
  assert.deepEqual(resultFor(job).batch.profile, plan.batch.profile);
  assert.equal(resultFor({ ...job, params_json: 'invalid' }).batch, undefined);
  assert.equal(resultFor({ ...job, params_json: '{}' }).exceeded, false);
});

test('profiles only retain approved settings; filenames cannot inject variables and duplicates resolve once', () => {
  const custom = { ...audio, name: 'Voix', maxBytes: 5_000_000 };
  const values = parseProfiles(
    JSON.stringify([
      { ...custom, secret: 'private' },
      { ...custom, format: 'file.exe' },
      { ...custom, audioBitrate: 5000 },
      { ...custom, maxBytes: 5 },
      custom
    ])
  );
  assert.deepEqual(values, [custom]);
  assert.deepEqual(parseProfiles('null'), []);
  assert.deepEqual(parseProfiles('broken'), []);
  const item = { ...source(0), path: 'D:\\%(title)s - Film.mov' };
  const rows = conversionRows(
    [
      item,
      {
        ...item,
        id: 'again',
        path: item.path.toLowerCase().replaceAll('\\', '/')
      }
    ],
    paths,
    audio,
    id
  );
  assert.equal(rows.filter((r) => r.plan).length, 1);
  assert.ok(!rows[0].plan.out.template.includes('%'));
  assert.equal(rows[1].issue, 'duplicate');
});
