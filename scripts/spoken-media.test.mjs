import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  archiveName,
  speechBudget,
  estimateExcerpt,
  speechLanguage
} from '../src/lib/spokenMedia.ts';

test('recording name for a new copy is always a plain name', () => {
  assert.equal(
    archiveName('Plan / chapitre 2', 'mp4'),
    'Plan chapitre 2 - extrait.mp4'
  );
  assert.equal(archiveName('C:\\privé\\nom', 'm4a'), 'nom - extrait.m4a');
  assert.equal(archiveName('..', 'wav'), 'Kava - extrait.wav');
});
test('local work estimates show temporary PCM disk cost and model cost separately', () => {
  const ready = speechBudget(600, true);
  const absent = speechBudget(600, false);
  assert.equal(ready.download, 0);
  assert.equal(absent.download, 147951465 + 9168428);
  assert.ok(absent.total >= absent.download + 600 * 32000);
  assert.ok(ready.total < absent.total);
  assert.ok(ready.slow > ready.fast && ready.fast >= 1);
  assert.ok(speechBudget(0, false).undetermined);
  assert.equal(speechLanguage('fr-FR'), 'fr');
  assert.equal(speechLanguage('inconnu'), 'auto');
});
test('clip export cannot target a remote link or the original filename', () => {
  const entry = {
    kind: 'video',
    path: 'C:/movie.AVI',
    durationSec: 40,
    sizeBytes: 48000,
    title: 'Movie'
  };
  assert.deepEqual(estimateExcerpt(entry, { start: 1, end: 11 }, true), {
    ext: 'mp4',
    name: 'Movie - extrait.mp4',
    size: 0
  });
  assert.deepEqual(estimateExcerpt(entry, { start: 1, end: 11 }, false), {
    ext: 'avi',
    name: 'Movie - extrait.avi',
    size: 12000
  });
  assert.equal(
    estimateExcerpt(
      { ...entry, path: '', savedLink: true },
      { start: 1, end: 11 },
      false
    ),
    undefined
  );
  assert.equal(
    estimateExcerpt(
      { ...entry, path: 'C:/test.cmd' },
      { start: 1, end: 11 },
      false
    ),
    undefined
  );
  assert.equal(estimateExcerpt(entry, { start: 11, end: 1 }, false), undefined);
});
