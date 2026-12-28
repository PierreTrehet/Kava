// Model permission delivery independently of Chrome's native consent dialog.
// No installed extension, browser permission, network or profile is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const worker = readFileSync(
  new URL('../chrome/worker.js', import.meta.url),
  'utf8'
);
const origin = 'https://player.example/*';
function event() {
  const listeners = [];
  return {
    addListener(listener) {
      listeners.push(listener);
    },
    async fire(...args) {
      await Promise.all(listeners.map((fn) => fn(...args)));
    }
  };
}
function host(sendNativeMessage = async () => ({ error: 'host' })) {
  const stored = {};
  const grants = new Set();
  let onAdded, onConnect, onMessage, onRemoved;
  const panel = 'chrome-extension://kava-unit/panel.html';
  function restart() {
    onAdded = event();
    onConnect = event();
    onRemoved = event();
    onMessage = event();
    runInNewContext(worker, {
      chrome: {
        action: { onClicked: event() },
        windows: { onRemoved, get: async (id) => ({ id }) },
        contextMenus: { onClicked: event() },
        runtime: {
          id: 'kava-unit',
          getURL: (file) => 'chrome-extension://kava-unit/' + file,
          getContexts: async () => [],
          onInstalled: event(),
          onConnect,
          onMessage,
          sendNativeMessage
        },
        storage: {
          session: {
            async get(key) {
              return { [key]: stored[key] };
            },
            async set(values) {
              Object.assign(stored, values);
            },
            async remove(key) {
              for (const name of [key].flat()) delete stored[name];
            }
          }
        },
        permissions: {
          onAdded,
          async remove({ origins: [host] }) {
            return grants.delete(host);
          }
        }
      },
      crypto: globalThis.crypto,
      TextEncoder,
      URL
    });
  }
  restart();
  return {
    grants,
    stored,
    restart,
    closeWindow: (id) => onRemoved.fire(id),
    async submit(request, reply = () => {}, url = panel) {
      await onMessage.fire(
        { kind: 'kava-transfer', windowId: 7, request },
        { id: 'kava-unit', url },
        reply
      );
    },
    async grant(host = origin) {
      grants.add(host);
      await onAdded.fire({ origins: [host] });
    },
    async connect(requested = true) {
      const port = {
        name: 'kava-frame',
        onDisconnect: event(),
        onMessage: event()
      };
      await onConnect.fire(port);
      await port.onMessage.fire({ origin, requested });
      return {
        reply: (granted) => port.onMessage.fire({ granted }),
        close: () => port.onDisconnect.fire()
      };
    }
  };
}

test('closing the panel mid-flight preserves only the receipt in its window until it closes', async () => {
  let calls = 0,
    release;
  const gate = new Promise((resolve) => (release = resolve));
  const worker = host(async (host, request) => {
    calls++;
    assert.equal(host, 'com.kava.desktop');
    await gate;
    return { ok: true, mobile: 'opaque-a', session: request.url };
  });
  const request = {
    action: 'savepage',
    url: 'https://example.org/personal',
    mobile: true
  };
  await worker.submit(request, () => {}, 'https://example.org/');
  await worker.submit({ action: 'show' });
  assert.equal(calls, 0);
  await worker.submit(request);
  assert.equal(calls, 1);
  assert.deepEqual(worker.stored, {});
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(worker.stored)), {
    'receipts-7': [{ id: 'opaque-a', kind: 'mobile', count: 1 }]
  });
  worker.restart();
  await worker.closeWindow(7);
  assert.deepEqual(worker.stored, {});
});
test('detached receipts require the exact Kava view and original window', async () => {
  let sent = 0;
  const worker = host(async () => {
    sent++;
    return { results: ['queued'], receipt: 'selected' };
  });
  const request = { action: 'queue', items: [{ ticket: 'one' }] };
  const view = 'chrome-extension://kava-unit/panel.html?source=';
  await worker.submit(request, undefined, view + '8');
  await worker.submit(request, undefined, view + '7&tab=2');
  await worker.submit(request, undefined, view + '7#other');
  assert.equal(sent, 0);
  await new Promise((resolve) => worker.submit(request, resolve, view + '7'));
  assert.equal(sent, 1);
  assert.equal(worker.stored['receipts-7']?.[0].id, 'selected');
  await worker.closeWindow(8);
  assert.equal(worker.stored['receipts-7']?.length, 1);
  await worker.closeWindow(7);
  assert.deepEqual(worker.stored, {});
});
test('concurrent replies retain each queue in order, exclude duplicates and never store title or URL', async () => {
  const worker = host(async (_, req) => ({
    results: ['queued', 'duplicate'],
    receipt: req.items[0].ticket
  }));
  const send = (ticket) =>
    new Promise((resolve) =>
      worker.submit(
        { action: 'queue', items: [{ ticket }, { ticket: 'dup' }] },
        resolve
      )
    );
  await worker.submit({
    action: 'queue',
    items: [{ ticket: 'batch-0' }, { ticket: 'dup' }]
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(worker.stored['receipts-7']?.length, 1);
  await Promise.all(['batch-1', 'batch-2', 'batch-3'].map(send));
  assert.deepEqual(
    JSON.parse(JSON.stringify(worker.stored['receipts-7'])).map((r) => [
      r.id,
      r.count
    ]),
    [
      ['batch-3', 1],
      ['batch-2', 1],
      ['batch-1', 1],
      ['batch-0', 1]
    ]
  );
  await worker.closeWindow(7);
  assert.deepEqual(worker.stored, {});
});

test('a host grant arriving after panel closure is revoked, also after worker suspension', async () => {
  for (const suspend of [false, true]) {
    const chrome = host();
    const panel = await chrome.connect();
    await panel.close();
    assert.doesNotMatch(JSON.stringify(chrome.stored), /player|example|https/);
    if (suspend) chrome.restart();
    await chrome.grant('https://unrelated.example/*');
    await chrome.grant();
    assert.deepEqual([...chrome.grants], ['https://unrelated.example/*']);
    assert.equal(Object.keys(chrome.stored).length, 0);
  }
});
test('two panels release their temporary permission after the last reader', async () => {
  const chrome = host();
  const panel = await chrome.connect();
  await chrome.grant();
  await panel.reply(true);
  const other = await chrome.connect(false);
  await panel.close();
  assert.ok(chrome.grants.has(origin));
  await other.close();
  assert.ok(!chrome.grants.has(origin));
  assert.equal(Object.keys(chrome.stored).length, 0);
});
test('existing access survives, denial does not affect future manual grants', async () => {
  const chrome = host();
  const denied = await chrome.connect();
  await denied.reply(false);
  await denied.close();
  await chrome.grant();
  const existing = await chrome.connect(false);
  await existing.close();
  assert.ok(chrome.grants.has(origin));
  assert.equal(Object.keys(chrome.stored).length, 0);
});
