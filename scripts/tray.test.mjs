import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
test('desktop tray is localized for every installed language, without dynamic media fields', () => {
  const labels = JSON.parse(
    readFileSync('src-tauri/src/desktop/labels.json', 'utf8')
  );
  const languages = readdirSync('src/locales/desk')
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -5));
  assert.deepEqual(Object.keys(labels).sort(), languages.sort());
  const keys = Object.keys(labels.fr).sort();
  for (const locale of languages) {
    assert.deepEqual(Object.keys(labels[locale]).sort(), keys);
    for (const value of Object.values(labels[locale]))
      assert.ok(
        value.trim() && value.length <= 140 && !/[{}&\p{Cc}]/u.test(value)
      );
    assert.notEqual(
      labels[locale].pause_playback,
      labels[locale].pause_transfers
    );
  }
  assert.ok(
    keys.includes('quit_question') && keys.includes('resume_transfers')
  );
});
