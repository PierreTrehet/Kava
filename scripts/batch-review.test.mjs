import test from 'node:test';
import assert from 'node:assert/strict';
import {
  batchReview,
  nextBatch,
  errorReport
} from '../src/pages/Downloads/links.ts';

test('a bulk paste has two distinct confirmations, errors and skipped lines stay editable', () => {
  const urls = Array.from(
    { length: 54 },
    (_, i) => 'https://example.org/file-' + i
  );
  const raw = [
    'not valid',
    urls[0],
    ...urls,
    'https://restricted.invalid/post?token=password'
  ].join('\r\n');
  const checks = new Map([
    [urls[1], 'ok'],
    ['https://restricted.invalid/post?token=password', 'failed']
  ]);
  const report = batchReview(raw, [], checks);
  assert.deepEqual(
    report.problems.map((x) => x.reason),
    ['invalid', 'duplicate', 'failed']
  );
  assert.equal(report.recognized, 1);
  assert.equal(report.links.length, 54);
  assert.deepEqual(report.group, urls.slice(0, 50));
  const left = nextBatch(raw, report.group);
  const second = batchReview(left, urls.slice(0, 50), checks);
  assert.deepEqual(second.links, urls.slice(50));
  assert.deepEqual(
    second.problems.map((x) => x.reason),
    ['invalid', 'queued', 'failed']
  );
  const exported = errorReport(report.problems);
  assert.doesNotMatch(
    exported,
    /password|invalid\/|https|not valid|restricted/
  );
  assert.match(exported, /Ligne 57/);
  assert.ok(nextBatch(left, second.group).includes('not valid'));
});
