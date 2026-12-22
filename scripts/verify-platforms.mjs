// The complete dry run never opens a sample URL. Live media detection only
// runs for the three fixed public examples, outside of --offline mode.
import assert from 'node:assert/strict';
import {
  SERVICES,
  serviceForUrl,
  extractorForUrl
} from '../src/data/platformIndex.ts';
import {
  readCatalogue,
  directoryReport,
  serviceSignal
} from '../src/lib/platformHealth.ts';
import catalogue from '../src/data/platforms.json' with { type: 'json' };
import examples from '../src-tauri/src/runtime/platform-cases.json' with { type: 'json' };
import { inspectDirectory, inspectSamples } from './platform-engine.mjs';
import { media } from './public-samples.mjs';

const offline = process.argv.includes('--offline');
const { installed, incidents, recognition } = await inspectDirectory(!offline);
assert.ok(
  installed && recognition,
  'Moteur yt-dlp indisponible ou sortie incomplète'
);
if (!offline) assert.ok(incidents, 'État public de yt-dlp inaccessible');
const local = readCatalogue(installed);
const packaged = readCatalogue(catalogue.entries);
assert.deepEqual(
  local.supported,
  packaged.supported,
  'Catalogue différent du moteur préparé'
);
assert.deepEqual(
  local.broken,
  packaged.broken,
  'État du catalogue différent du moteur préparé'
);
assert.deepEqual(recognition.unmatched, []);
const ids = SERVICES.flatMap((s) => s.extractors).sort();
assert.deepEqual(Object.keys(examples).sort(), ids);
assert.equal(recognition.matched + recognition.embedded, ids.length);
const now = Date.now();
const data = {
  ...local,
  localTime: now,
  publisherTime: offline ? undefined : now,
  publisher: new Set(incidents ?? []),
  observed: Object.create(null)
};
const before = directoryReport(SERVICES, data, now).counts;
assert.equal(before.all, before.supported + before.watch + before.down);
assert.equal(before.tested, 0);
console.log(
  'yt-dlp',
  catalogue.version,
  recognition,
  'services',
  before.all,
  'supported',
  before.supported,
  'watch',
  before.watch,
  'down',
  before.down
);
if (!offline) {
  const samples = await inspectSamples();
  for (const id of samples) data.observed[id] = { probe: now };
  const urls = [...new Set(media.map((m) => m.url))];
  for (const url of urls) {
    const service = serviceForUrl(url);
    const check = serviceSignal(
      service,
      data,
      now,
      extractorForUrl(service, url)
    );
    console.log(service.name, check.reason);
    assert.equal(
      check.reason,
      'probe',
      service.name +
        ' · le lien de référence ne fournit aucun format exploitable.'
    );
  }
  const { counts } = directoryReport(SERVICES, data, now);
  assert.equal(counts.tested, urls.length);
  assert.deepEqual({ ...counts, tested: 0 }, before);
  console.log('OK', counts.tested, 'video samples, stable catalogue counts');
}
