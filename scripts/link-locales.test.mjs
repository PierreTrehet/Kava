import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createInstance } from 'i18next';
import { SUPPORTED_LANGUAGE_CODES } from '../src/data/languages.ts';

const read = (path) =>
  readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const dictionary = (language) =>
  JSON.parse(read('src/locales/link/' + language + '.json'));
const components = [
  ...readdirSync(new URL('../src/components/nearby/', import.meta.url))
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => 'src/components/nearby/' + file),
  'src/pages/Library/IndexDesk.tsx',
  'src/pages/Library/PortableDesk.tsx'
];

test('desktop sharing, archives and index labels resolve in every language, including counts', async () => {
  const samples = [0, 1, 2, 3, 9, 11, 37, 100, 25000];
  const expect = [
    'invite',
    'authorize',
    'openDevices',
    'revoke',
    'shareAccess',
    'streaming',
    'location',
    'everywhere',
    'locationPc',
    'phoneOnly',
    'phoneEmpty',
    'noLocal',
    'streamEnded',
    'streamReadOnly',
    'phoneStreamUnavailable',
    'tvGrant',
    'tvHint',
    'tvRevoke',
    'tvActive',
    'tvReady',
    'tvNeedsStream',
    'localFile',
    'archiveName',
    'indexTitle',
    'receive',
    'archiveError',
    'pcIdentity',
    'savedOrder',
    'stopSharing'
  ];
  for (const lng of SUPPORTED_LANGUAGE_CODES) {
    const link = dictionary(lng);
    const i18n = createInstance();
    await i18n.init({
      resources: { [lng]: { translation: { link } } },
      lng,
      fallbackLng: false
    });
    for (const key of expect) assert.ok(link[key]?.trim(), lng + ' ' + key);
    for (const key of ['titles', 'playlists', 'files', 'folders']) {
      for (const count of samples) {
        const amount = count.toLocaleString(lng);
        const label = i18n.t('link.' + key, { count, amount });
        assert.ok(label.includes(amount), lng + ' ' + key + ' ' + label);
        assert.doesNotMatch(label, /\{\{|\(s\)|link\./);
      }
    }
    for (const file of components) {
      for (const [, key] of read(file).matchAll(
        /['"]link\.([a-zA-Z]\w+)['"]/g
      )) {
        assert.ok(
          link[key] || link[key + '_other'],
          file + ' ' + lng + ' ' + key
        );
      }
    }
  }
});

test('selection counts are announced while per-chunk archive counts stay outside live regions', () => {
  const nearby = read('src/components/nearby/NearbyCollection.tsx');
  const portable = read('src/pages/Library/PortableDesk.tsx');
  assert.match(nearby, /aria-live="polite"/);
  assert.match(portable, /aria-live="polite"/);
  assert.doesNotMatch(
    portable,
    /<p role="status">[^<]*<LoaderCircle[^>]*\/>[^<]*progress\.done/
  );
  for (const file of components.filter((p) => p.endsWith('.tsx'))) {
    const source = read(file);
    assert.doesNotMatch(
      source,
      /(formatBytes|toLocaleString|NumberFormat|DateTimeFormat)\([^)]*['"]fr(?:-FR)?['"]/
    );
    assert.doesNotMatch(source, /(aria-label|title|placeholder)="[A-Za-zÀ-ÿ]/);
  }
});

test('native messages are localized using bounded known codes, without rendering arbitrary paths', async () => {
  const { messageKey, journalLine } =
    await import('../src/components/nearby/messages.ts');
  assert.equal(messageKey('link.pcIdentity'), 'link.pcIdentity');
  assert.equal(messageKey('link.title.WithMore'), undefined);
  assert.equal(messageKey('link.__proto__'), undefined);
  assert.equal(messageKey('C:\\private\\favorite.mp3'), undefined);
  assert.equal(messageKey('https://example.org/?token=sample'), undefined);
  assert.deepEqual(journalLine({ message: 'link.receiptDone', count: 12 }), {
    key: 'link.receiptDone',
    count: 12
  });
  assert.deepEqual(
    journalLine({ message: 'link.unpaired', name: 'Téléphone · Salon' }),
    { key: 'link.unpaired', name: 'Téléphone · Salon' }
  );
  assert.equal(
    journalLine({ message: 'link.paired', name: 'C:\\private\\favorite.mp3' }),
    undefined
  );
  assert.equal(
    journalLine({
      message: 'link.paired',
      name: 'https://example.org/?token=sample'
    }),
    undefined
  );
  assert.equal(
    journalLine({ message: 'link.pendingPhone', count: -2 }),
    undefined
  );
});

test('all desktop status codes have localized messages', () => {
  const code = new URL('../src-tauri/src/', import.meta.url);
  const catalog = dictionary('fr');
  for (const path of [
    'nearby.rs',
    'portable.rs',
    'commands/index.rs',
    ...['nearby', 'portable'].flatMap((dir) =>
      readdirSync(new URL(dir + '/', code)).map((p) => dir + '/' + p)
    )
  ]) {
    if (!path.endsWith('.rs')) continue;
    for (const [, key] of readFileSync(new URL(path, code), 'utf8').matchAll(
      /"link\.([a-zA-Z]\w+)"/g
    )) {
      assert.ok(catalog[key], path + ' ' + key);
    }
  }
});
