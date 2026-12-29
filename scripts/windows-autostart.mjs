// Exercise cold startup, including a pre-0.5.4 registry, with a real pinned
// loopback client. Never open a LAN port, modify a profile or log credentials.
import assert from 'node:assert/strict';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { request } from 'node:https';
import { once } from 'node:events';
import { connect } from 'node:tls';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startLab, until } from './windows-lab.mjs';

process.env.KAVA_NEARBY_EMULATOR = '1';
process.env.KAVA_KEEP_LAB = '0';
const lab = await startLab();
const loopback = '127.0.0.1';
let page;
const call = (cmd, args = {}) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [cmd, args]
  );
const status = () => call('nearby_status', { network: true });
const control = (type, extra = {}) =>
  call('nearby_control', { action: { type, ...extra } });
const launch = async () => {
  await lab.stop();
  page = await lab.start();
  const { interfaces } = await status();
  assert.ok(interfaces.length === 1 && interfaces[0].address === loopback);
};
const devices = async () => {
  await page
    .locator('aside nav')
    .first()
    .getByLabel('Réglages', { exact: true })
    .click();
  await page
    .locator('main')
    .getByRole('button', { name: 'Mes appareils', exact: true })
    .click();
  const panel = page.locator('.nearby-panel').first();
  await panel.locator('.nearby-devices').waitFor();
  return {
    panel,
    toggle: panel.getByRole('checkbox', {
      name: /Activer le partage à l’ouverture de Kava/
    })
  };
};
const registry = (edit) => {
  const db = new DatabaseSync(join(lab.dir, 'kava.db'));
  try {
    const { data } = db
      .prepare('SELECT data FROM nearby_registry WHERE slot=1')
      .get();
    const record = JSON.parse(data);
    edit(record);
    db.prepare('UPDATE nearby_registry SET data=? WHERE slot=1').run(
      JSON.stringify(record)
    );
  } finally {
    db.close();
  }
};
const port = (live) => {
  assert.ok(
    live.address === loopback && /^10\.0\.2\.2:\d+$/.test(live.endpoint)
  );
  return Number(live.endpoint.split(':')[1]);
};
let ca;
async function pair(remember) {
  const { live } = await control('invite');
  if (!ca) {
    const tls = connect({
      host: loopback,
      port: port(live),
      rejectUnauthorized: false
    });
    try {
      await once(tls, 'secureConnect');
      const cert = new X509Certificate(tls.getPeerCertificate().raw);
      assert.ok(
        cert.fingerprint256.replaceAll(':', '').startsWith(live.invitation.pin)
      );
      ca = cert.toString();
    } finally {
      tls.destroy();
    }
  }
  const secret = randomBytes(32).toString('hex');
  const proof = createHash('sha256').update(secret).digest('hex');
  const { id } = await api(live, 'pair', null, {
    token: live.invitation.manual,
    remember,
    proof,
    name: remember ? 'Téléphone de test' : 'Temporaire'
  });
  await control('confirm', { id, accept: true });
  const response = await api(live, 'confirm', secret, {});
  assert.equal(response.remember, remember);
  return { id, secret };
}
function api(live, endpoint, credential, body, expected = 200) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: loopback,
        port: port(live),
        agent: false,
        ca,
        servername: 'kava.local',
        path: '/v1/' + endpoint,
        method: body ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          'X-Kava-Web-Streaming': '1',
          ...(credential && { Authorization: 'Bearer ' + credential })
        }
      },
      (response) => {
        let raw = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          raw += chunk;
        });
        response.on('error', reject);
        response.on('end', () => {
          try {
            assert.equal(response.statusCode, expected, endpoint);
            resolve(expected === 200 ? JSON.parse(raw) : null);
          } catch (error) {
            reject(error);
          }
        });
      }
    );
    req.setTimeout(6000, () =>
      req.destroy(new Error('Timed out: ' + endpoint))
    );
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}
const resumed = () =>
  until(
    async () => {
      const state = await status();
      return state.live && state;
    },
    'Missing listener after opening Kava',
    12000
  );
try {
  await launch();
  assert.equal((await control('resume')).live, null);
  await control('start', { address: loopback });
  const transient = await pair(false);
  await launch();
  assert.equal((await control('resume')).live, null);
  assert.equal((await status()).peers.length, 0);
  await control('start', { address: loopback });
  const phone = await pair(true);
  const { live } = await status();
  await api(live, 'hello', transient.secret, null, 401);
  assert.deepEqual((await api(live, 'catalog', phone.secret)).items, []);
  await control('streaming', {
    peer: phone.id,
    selection: { all: true, ids: [], playlistIds: [], excludedIds: [] }
  });
  await call('online_save', {
    link: {
      url: 'https://example.org/demo.mp4',
      title: 'Lien du PC',
      uploader: 'Kava',
      kind: 'video'
    }
  });
  await lab.stop();
  registry((record) => {
    delete record.network;
    delete record.last_port;
    delete record.auto_start_disabled;
  });
  await launch();
  const first = await resumed();
  assert.ok(first.autoStart && !first.live.invitation && !first.manualNetwork);
  assert.ok((await api(first.live, 'hello', phone.secret)).id === phone.id);
  const { items } = await api(first.live, 'catalog', phone.secret);
  assert.equal(items.length, 1);
  assert.ok(
    items[0].webStream &&
      items[0].streaming &&
      !items[0].stream &&
      !items[0].size
  );
  await api(first.live, 'catalog', null, null, 401);
  const { panel, toggle } = await devices();
  assert.ok(await toggle.isChecked());
  if (process.env.KAVA_PHONE_TEST_OUTPUT)
    await panel.screenshot({
      path: join(process.env.KAVA_PHONE_TEST_OUTPUT, 'startup.png'),
      animations: 'disabled'
    });
  await toggle.click();
  await until(async () => !(await toggle.isChecked()), 'Toggle still checked');
  await until(async () => !(await status()).autoStart, 'Toggle was not saved');
  assert.ok((await status()).live);
  await launch();
  const saved = await devices();
  assert.equal(await saved.toggle.isChecked(), false);
  assert.equal((await control('resume')).live, null);
  await saved.toggle.click();
  await until(() => saved.toggle.isChecked(), 'Toggle still unchecked');
  await until(async () => (await status()).autoStart, 'Could not opt in again');
  await lab.stop();
  // The first network visible at startup is not the saved one.
  let known;
  registry((record) => {
    known = record.network.network;
    assert.ok(known);
    record.network.network = 'another';
  });
  await launch();
  const blocked = await devices();
  assert.ok(await blocked.toggle.isChecked());
  assert.equal((await control('resume')).live, null);
  registry((record) => {
    record.network.network = known;
  });
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const ready = await resumed();
  assert.equal(ready.live.invitation, null);
  await api(ready.live, 'hello', phone.secret);
  await blocked.panel
    .getByRole('button', { name: 'Arrêter', exact: true })
    .click();
  await until(async () => !(await status()).live, 'Stop failed');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await launch();
  const stopped = await control('resume');
  assert.ok(
    !stopped.live && !stopped.autoStart && stopped.peers[0].streaming.all
  );
  await control('autoStart', { enabled: true });
  await launch();
  const final = await resumed();
  assert.ok(!final.live.invitation);
  // On the same LAN Android should be able to use the previous endpoint
  // without needing multicast discovery, even after a dynamic port fallback.
  assert.ok(
    port(final.live) === port(ready.live),
    'Listener changed port on restart'
  );
  await control('forget', { peer: phone.id });
  await api(final.live, 'hello', phone.secret, null, 401);
  await launch();
  assert.equal((await control('resume')).live, null);
  assert.equal((await status()).peers.length, 0);
  console.log(
    'OK · No unsolicited QR or sharing for new, temporary or forgotten phones. Authenticated cold restart with the previous registry, stored link, unchanged rights, opt-out, late Wi-Fi, explicit Stop and opt-in.'
  );
} finally {
  await lab.dispose();
}
