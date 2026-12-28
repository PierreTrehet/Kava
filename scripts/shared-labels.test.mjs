import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { noteSheet } from '../src/lib/captions.ts';
import { exportM3u } from '../src/lib/curation.ts';
import { makeBackup } from '../src/lib/desktopBackup.ts';
import { containsPrivateText } from '../src/lib/shareableText.ts';

const labels = JSON.parse(
  readFileSync(new URL('../shared/kava-labels.fixture.json', import.meta.url))
);

function exportsFor(title) {
  const item = { id: 'a', title, path: 'D:/Lab/a.mp3', durationSec: 30 };
  const backup = makeBackup({
    items: [item],
    lists: [],
    favorites: [],
    hidden: [],
    done: [],
    pins: [],
    positions: [],
    views: [],
    marks: [],
    universes: [],
    details: { a: { title } }
  });
  return {
    backup: backup.details.a.title,
    notes: noteSheet({ title, marks: [] }, 'txt', false).trim(),
    playlist: exportM3u([item], 'D:/Lab/List.m3u8').split('\r\n')[1]
  };
}

test('exports hide all private labels in the shared PC and Android examples', () => {
  for (const [i, title] of labels.private.entries()) {
    assert.deepEqual(
      exportsFor(title),
      {
        backup: 'Contenu masqué',
        notes: 'Notes de lecture',
        playlist: '#EXTINF:30,'
      },
      'Shared private label ' + i
    );
  }
});

test('notes, library backups and M3U preserve literal public labels', () => {
  for (const title of labels.public) {
    assert.deepEqual(exportsFor(title), {
      backup: title,
      notes: title,
      playlist: '#EXTINF:30,' + title
    });
  }
});

test('inspection cannot be stopped by a stray percent or deep encoding', () => {
  for (const text of [
    '100% live – https%25253A%25252F%25252Fexample.invalid',
    'access-key%2525253DDEMO',
    'kava1|DEMO',
    'Titre Bearer%09DEMO',
    'Titre %09/storage/DEMO',
    'Repère ../DEMO',
    'Titre authorization = DEMO',
    'access%20key%EF%BC%9ADEMO'
  ])
    assert.equal(containsPrivateText(text), true, text);
});
