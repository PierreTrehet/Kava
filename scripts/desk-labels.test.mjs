import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createInstance } from 'i18next';

const dir = 'src/locales/desk/';
const dictionary = (locale) =>
  JSON.parse(readFileSync(dir + locale + '.json', 'utf8'));
test('library actions cover the same fields and variables in every language', () => {
  const fields = (text) => (text.match(/{{[^}]+}}/g) ?? []).sort();
  const original = dictionary('fr');
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const entries = dictionary(name.slice(0, -5));
    assert.deepEqual(
      Object.keys(entries).sort(),
      Object.keys(original).sort(),
      name
    );
    for (const [key, value] of Object.entries(original)) {
      assert.ok(entries[key].trim(), name + ' ' + key);
      assert.deepEqual(fields(entries[key]), fields(value), name + ' ' + key);
    }
  }
});
test('item counts in search, restored sessions and offline checks use natural plural forms', async () => {
  for (const [locale, one, many] of [
    ['fr', 'résultat', 'résultats'],
    ['en', 'result', 'results'],
    ['es', 'resultado', 'resultados'],
    ['de', 'Ergebnis', 'Ergebnisse'],
    ['it', 'risultato', 'risultati'],
    ['pt-BR', 'resultado', 'resultados']
  ]) {
    const engine = createInstance();
    await engine.init({
      lng: locale,
      resources: { [locale]: { translation: dictionary(locale) } }
    });
    assert.equal(engine.t('matches', { count: 1 }), one);
    assert.equal(engine.t('matches', { count: 2 }), many);
    if (locale === 'fr') {
      assert.equal(
        engine.t('unavailableItems', { count: 1 }),
        'titre absent ·'
      );
      assert.equal(
        engine.t('keepLinks', { count: 1, n: 1 }),
        'Conserver 1 lien hors connexion'
      );
      assert.equal(
        engine.t('checked', { count: 57 }),
        'titres vérifiés et lisibles'
      );
      assert.ok(
        Object.values(dictionary(locale)).every((text) => !text.includes('(s)'))
      );
    }
  }
});
