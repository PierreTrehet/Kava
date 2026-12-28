import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const locales = [
  'fr',
  'en',
  'es',
  'de',
  'it',
  'ar',
  'id',
  'tr',
  'pt-BR',
  'zh-Hans'
];
const variables = (text) =>
  [...text.matchAll(/{{\s*(\w+)\s*}}/g)].map((match) => match[1]).sort();
const translations = (language) =>
  JSON.parse(
    readFileSync('src/locales/listening/' + language + '.json', 'utf8')
  );

test('reader labels cover all ten languages with the same interpolation fields', () => {
  const fr = translations('fr');
  const keys = Object.keys(fr).sort();
  for (const key of [
    'reader',
    'marks',
    'playback',
    'timer',
    'abClip',
    'captions',
    'transcription',
    'notes',
    'nextLanguage',
    'trackMode',
    'albumMode',
    'fade',
    'keepOffline',
    'addMarker',
    'savePlaylist',
    'install',
    'removeTools',
    'transcribe'
  ]) {
    assert.ok(fr[key]?.trim(), key);
  }
  for (const code of locales) {
    const messages = translations(code);
    assert.deepEqual(Object.keys(messages).sort(), keys, code);
    for (const [key, text] of Object.entries(messages)) {
      assert.equal(typeof text, 'string', code + '.' + key);
      assert.ok(text.trim().length > 0, code + '.' + key);
      assert.deepEqual(variables(text), variables(fr[key]), code + '.' + key);
      assert.doesNotMatch(text, /<script|{{[^{}]+$|^listening\./i);
    }
  }
});

test('each static player translation key resolves in the reader dictionary', () => {
  const fr = translations('fr');
  const player = 'src/components/player/';
  const files = [
    ...readdirSync(player)
      .filter((f) => /\.tsx?$/.test(f))
      .map((f) => player + f),
    'src/hooks/useDesktopCommands.ts',
    'src/store/listeningStore.ts',
    'src/store/levelStore.ts',
    'src/lib/audioPlayback.ts',
    'src/lib/networkPlayback.ts'
  ];
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    for (const [, key] of content.matchAll(
      /['"]listening\.([a-zA-Z0-9_]+)['"]/g
    )) {
      assert.ok(Object.hasOwn(fr, key), file + ' uses an unknown key ' + key);
    }
  }
});

test('plain and Markdown note exports use the selected heading language', async () => {
  const { noteSheet } = await import('../src/lib/captions.ts');
  const source = {
    title: '',
    notes: 'Text',
    marks: [{ id: 'm', mediaId: 'e', time: 11, text: 'Hello' }]
  };
  for (const format of ['md', 'txt']) {
    const exported = noteSheet(source, format, false, {
      title: 'Playback notes',
      marks: 'Bookmarks'
    });
    assert.match(exported, /Playback notes/);
    assert.match(exported, /Bookmarks/);
    assert.doesNotMatch(exported, /Notes de lecture|Repères/);
  }
});
