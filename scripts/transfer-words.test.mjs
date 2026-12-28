import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const transfers = {
  fr: 'Transferts',
  en: 'Transfers',
  es: 'Transferencias',
  de: 'Übertragungen',
  it: 'Trasferimenti',
  ar: 'عمليات النقل',
  id: 'Transfer',
  tr: 'Aktarımlar',
  'pt-BR': 'Transferências',
  'zh-Hans': '传输'
};
test('transfers and playback queue have one distinct name each across desktop panels', () => {
  for (const [lang, label] of Object.entries(transfers)) {
    const ui = JSON.parse(
      readFileSync(
        new URL('../src/locales/' + lang + '.json', import.meta.url),
        'utf8'
      )
    );
    for (const text of [
      ui.downloads.page.title,
      ui.appShell.nav.downloads.label,
      ui.settings.sections.downloads,
      ui.downloads.queue.title,
      ui.settings.downloads.title
    ])
      assert.equal(text, label, lang);
    assert.equal(ui.library.panel.upNextTitle, ui.manager.playQueue, lang);
    assert.notEqual(ui.manager.playQueue, ui.downloads.queue.heading, lang);
  }
});
test('French Android and desktop agree on the objects each action affects', () => {
  const base = '../android/app/src/main/java/com/kava/mobile/';
  const code = (file) =>
    readFileSync(new URL(base + file + '.kt', import.meta.url), 'utf8');
  assert.match(code('MediaMenu'), /Ajouter à la file de lecture/);
  assert.match(code('Player'), /Retirer de la file de lecture/);
  assert.match(code('Downloads'), /Rechercher dans les transferts/);
  const panel = readFileSync(
    new URL('../chrome/panel.html', import.meta.url),
    'utf8'
  );
  assert.match(panel, /Envoyer dans Kava/);
});
