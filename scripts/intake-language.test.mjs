import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SUPPORTED_LANGUAGE_CODES } from '../src/data/languages.ts';
import {
  localReport,
  transferCause,
  qualitySummary
} from '../src/lib/transferReport.ts';
import { batchReview, errorReport } from '../src/pages/Downloads/links.ts';

test('diagnostics use the selected UI language and never interpolate input paths, titles or addresses', () => {
  const marked = (key, params = {}) =>
    key + '=' + Object.values(params).join(' ');
  const report = localReport(
    {
      kind: 'video',
      state: 'error',
      url: 'https://private.test',
      errorReason: 'NETWORK_ERROR',
      title: 'Private'
    },
    { app_version: '7.2.0', ffmpeg: 'private' },
    marked
  );
  assert.match(report, /networkCause/);
  assert.match(report, /7\.2\.0/);
  assert.doesNotMatch(report, /private|réseau/i);
  const cause = transferCause('SOURCE_REFUSED', marked);
  assert.match(cause.title, /accessCause/);
  assert.match(cause.advice, /accessAdvice/);
  const result = qualitySummary(
    'video',
    { target: 720, source: 480, silent: false },
    { height: 360, audio: false },
    marked
  );
  assert.match(result, /target=720p.+source=480p.+file=360p.+silent=/);
  assert.doesNotMatch(
    qualitySummary('audio', { target: 128 }, undefined, marked, false),
    /file/i
  );
  const { problems } = batchReview(
    'https://example.test/a?token=private\ninvalid',
    [],
    new Map([['https://example.test/a?token=private', 'failed']])
  );
  const shown = errorReport(problems, (line, reason) => line + ' ' + reason);
  assert.equal(shown, '1 failed\r\n2 invalid');
});

test('all transfer reports, source checks and quality settings have localized text', () => {
  for (const language of SUPPORTED_LANGUAGE_CODES) {
    const messages = JSON.parse(
      readFileSync(
        new URL('../src/locales/intake/' + language + '.json', import.meta.url),
        'utf8'
      )
    );
    const text = (key, data = {}) => {
      assert.equal(typeof messages[key], 'string', language + ' ' + key);
      return messages[key].replace(/{{(\w+)}}/g, (_, k) =>
        String(data[k] ?? '')
      );
    };
    for (const k of [
      'schedule',
      'subscriptions',
      'profile',
      'fallback',
      'toLibrary',
      'selectNew',
      'retryQuality',
      'checkLinks'
    ])
      assert.ok(text(k).length);
    for (const reason of [
      'AUTH_REQUIRED',
      'NETWORK_ERROR',
      'SOURCE_REFUSED',
      'AUDIO_UNAVAILABLE',
      'DISK_FULL',
      'FFPROBE_MISSING',
      'INTERRUPTED',
      'unknown'
    ]) {
      const cause = transferCause(reason, text);
      assert.ok(cause.title && cause.advice);
      assert.doesNotMatch(
        localReport(
          { kind: 'audio', state: 'error', errorReason: reason },
          {},
          text
        ),
        /undefined|{{|AUTH_REQUIRED/
      );
    }
    const msg = qualitySummary(
      'video',
      { target: 720, source: 1080 },
      { height: 480 },
      text
    );
    assert.match(msg, /720p.*1080p.*480p/);
    for (const [key, value] of Object.entries(messages))
      assert.ok(
        typeof value === 'string' && value.trim(),
        language + '.' + key
      );
  }
});
