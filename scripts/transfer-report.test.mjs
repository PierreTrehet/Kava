import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rememberQuality,
  recordedQuality,
  transferCause,
  localReport,
  qualitySummary,
  totalSelection,
  minuteLabel,
  readMinute
} from '../src/lib/transferReport.ts';
test('local report only includes allowlisted steps and tool versions, uncertain access stays uncertain', () => {
  const debug = localReport(
    {
      kind: 'video',
      state: 'error',
      url: 'https://site.test?id=private',
      errorReason: 'oops: private',
      outPath: 'C:/secret'
    },
    {
      app_version: '0.5.0',
      yt_dlp: '2026.10.02',
      ffmpeg: 'ffmpeg version 9.1.1',
      mpv: '123.4.5?access=SECRET',
      ffprobe: 'C:/private/123.4.5'
    }
  );
  assert.match(debug, /0\.5\.0/);
  assert.match(debug, /9\.1\.1/);
  assert.doesNotMatch(debug, /secret|private|site|123\.4\.5|oops/i);
  assert.match(transferCause('SOURCE_REFUSED').title, /Accès/);
  assert.doesNotMatch(transferCause('SERVICE_UNAVAILABLE').advice, /supprim/);
  assert.match(transferCause('NETWORK_ERROR').title, /Réseau/);
  assert.match(transferCause('FORMAT_UNAVAILABLE').title, /Piste/);
  assert.match(transferCause('SOURCE_CHANGED').title, /identifier|reconnaître/);
  assert.match(transferCause('SOURCE_CHANGED').advice, /[Rr]éparer le lien/);
});
test('scheduled times wrap and malformed local time never becomes midnight', () => {
  assert.equal(minuteLabel(65), '01:05');
  assert.equal(readMinute('23:59'), 1439);
  assert.equal(readMinute('25:00'), undefined);
  assert.equal(readMinute(''), undefined);
});
test('track and file are shown independently, unknowns do not become zero', () => {
  const file = { height: 360, audio: false };
  const summary = qualitySummary('video', { target: 720, source: 480 }, file);
  assert.match(summary, /720p.*480p.*360p.*[Ss]ans son/);
  assert.match(
    qualitySummary('video', { target: 720, source: 1080 }),
    /dépasse/
  );
  assert.match(qualitySummary('audio', {}, undefined), /vérifier/);
  assert.deepEqual(
    totalSelection([{ size: 1 }, { size: 100, approximate: true }, {}]),
    { bytes: 101, unknown: 1, approximate: true }
  );
});

test('quality history stores only plain format ids, not pieces of signed selectors', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const data = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key) => data.get(key),
      setItem: (key, value) => data.set(key, value)
    },
    configurable: true
  });
  try {
    rememberQuality('plain', { selector: '137+140', target: 720 });
    rememberQuality('url', {
      selector: 'https://test.example/track?token=private',
      source: 360
    });
    rememberQuality('credential', { selector: 'Cookie:private' });
    assert.equal(recordedQuality('plain').selector, '137+140');
    assert.equal(recordedQuality('url').source, 360);
    assert.doesNotMatch(
      Array.from(data.values()).join(''),
      /token|https|private|cookie/i
    );
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  }
});
