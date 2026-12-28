import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { makeVtt } from '../src/lib/captions.ts';

test('the Android sidecar fixture is an actual Windows VTT export', () => {
  const file = readFileSync(
    'android/app/src/androidTest/assets/windows-transcript.fr.vtt',
    'utf8'
  ).replaceAll('\r\n', '\n');
  const exportText = makeVtt([
    { start: 1.2, end: 5.7, text: 'Première leçon <édition> & "aide"' },
    { start: 5.9, end: 9.3, text: 'Épisode deux\nIndice et prénom.' }
  ]);
  assert.equal(file, exportText);
});
