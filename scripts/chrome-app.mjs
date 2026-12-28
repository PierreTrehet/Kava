// Chromium's --app window has no toolbar action in headless mode. Deliver a
// genuine click from a witness window to the app tab, with a loopback-only
// grant replacing the activeTab grant the witness receives. Other cases use
// the unmodified permissions and a real activeTab action.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { chromium } from 'playwright';
import { fakeDesktop } from './chrome-workflows.mjs';

const source = resolve(process.env.KAVA_TEST_CHROME_PACKAGE || '.', 'chrome');
const output = resolve(
  process.env.KAVA_CHROME_TEST_OUTPUT || 'target/chrome-tests',
  'app'
);
mkdirSync(output, { recursive: true });
const post = (n, media = false) =>
  '<article><a href="https://x.com/guide/status/' +
  n +
  '"><time>Jour ' +
  n +
  '</time></a>' +
  (media
    ? '<video preload="none" src="blob:https://x.com/test-' + n + '"></video>'
    : '<div data-testid="videoPlayer"></div>') +
  '</article>';
const feed = '<title>Fil de test</title>' + post(1000) + post(1001);
const server = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(feed);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const local = 'http://127.0.0.1:' + server.address().port + '/fil';
async function until(read, reason, timeout = 5000) {
  const end = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await wait(50);
  } while (Date.now() < end);
  assert.fail(reason);
}

async function exercise(mode) {
  const app = mode === 'app' || mode === 'popup';
  const ext = join(output, mode);
  cpSync(source, ext, { recursive: true });
  const read = (file) => readFileSync(join(ext, file), 'utf8');
  const write = (file, value) => writeFileSync(join(ext, file), value);
  const manifest = JSON.parse(read('manifest.json'));
  assert.ok(!manifest.host_permissions?.length);
  if (app) {
    manifest.host_permissions = ['http://127.0.0.1/*'];
    write('manifest.json', JSON.stringify(manifest));
  }
  let workerSource = read('worker.js').replace(
    /chrome\.runtime\.sendNativeMessage\(\s*['"]com\.kava\.desktop['"]\s*,\s*request\s*\)/,
    "chrome.runtime.sendMessage({kind:'kava-test-transport',request})"
  );
  if (app) {
    const action =
      'chrome.action.onClicked.addListener((tab) => activate(tab));';
    assert.ok(workerSource.includes(action));
    workerSource = workerSource.replace(
      action,
      'chrome.action.onClicked.addListener(() => activate(self.appTab));'
    );
  }
  assert.doesNotMatch(workerSource, /com\.kava\.desktop/);
  write(
    'worker.js',
    workerSource +
      '\nself.errors=[]; self.addEventListener("unhandledrejection", e=>errors.push(String(e.reason)));'
  );
  write(
    'panel.js',
    '(' +
      fakeDesktop +
      ')();\n' +
      `chrome.runtime.onMessage.addListener((m,s,reply)=>{
      if (m?.kind!=='kava-test-transport') return;
      chrome.runtime.sendNativeMessage(null,m.request).then(reply);
      return true;
    });\n` +
      read('panel.js').replaceAll('com.kava.desktop', 'invalid.test_host')
  );
  const ctx = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: null,
    args: [
      '--disable-extensions-except=' + ext,
      '--load-extension=' + ext,
      '--enable-unsafe-extension-debugging',
      '--disable-background-networking',
      '--disable-features=MediaRouter,DialMediaRouteProvider,CastMediaRouteProvider',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ...(mode === 'app' ? ['--app=' + local] : [])
    ]
  });
  try {
    const root = await ctx.browser().newBrowserCDPSession();
    const worker =
      ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
    const id = new URL(worker.url()).hostname;
    assert.equal(id, 'lggmppheocpgaofkknaoaaioiegmpgcn');
    const panel = 'chrome-extension://' + id + '/panel.html';
    const panels = () => ctx.pages().filter((p) => p.url().startsWith(panel));
    const driver = app ? local + '/witness' : 'https://x.com/home';
    const body = app ? feed : post(1000, true) + post(1001, true);
    await ctx.route(/^https?:/, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: route.request().url() === driver && app ? post(1009) : body
      })
    );
    if (mode === 'popup')
      await worker.evaluate(
        (url) => chrome.windows.create({ type: 'popup', url }),
        local
      );
    if (app) {
      await until(
        () => ctx.pages().find((p) => p.url() === local),
        'missing app'
      );
      const checks = await worker.evaluate(
        async ({ driver, mode }) => {
          const app = (await chrome.windows.getAll({ populate: true })).find(
            (w) => w.type === mode
          );
          self.appTab = app.tabs[0];
          const result = {
            type: await chrome.windows.get(app.id).then((w) => w.type, String),
            tab: await chrome.tabs.get(appTab.id).then((t) => t.active, String),
            query: (await chrome.tabs.query({ windowId: app.id, active: true }))
              .length
          };
          await chrome.windows.create({ type: 'normal', url: driver });
          return result;
        },
        { driver, mode }
      );
      assert.deepEqual(checks, { type: mode, tab: true, query: 1 });
    } else {
      await ctx.pages()[0].goto(driver);
      if (mode !== 'normal')
        await worker.evaluate((mode) => {
          self.originalOpen = chrome.sidePanel.open;
          chrome.sidePanel.open =
            mode === 'reject'
              ? async () => {
                  throw Error('unavailable');
                }
              : mode === 'pending'
                ? () => new Promise(() => {})
                : async () => {};
        }, mode);
    }
    const tab = await until(
      async () =>
        (
          await root.send('Target.getTargets', { filter: [{ type: 'tab' }] })
        ).targetInfos.find((t) => t.url === driver),
      'missing action target'
    );
    const click = () =>
      root.send('Extensions.triggerAction', { id, targetId: tab.targetId });
    const original = ctx
      .pages()
      .find((page) => page.url() === (app ? local : driver));
    const source = await worker.evaluate(
      async () =>
        self.appTab ||
        (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
    );
    const session = () =>
      worker.evaluate(() => chrome.storage.session.get(null));
    const receipts = 'receipts-' + source.windowId;
    await until(
      () => ctx.pages().find((p) => p.url() === driver),
      'missing witness'
    );
    await wait(300);
    const initialPages = ctx.pages().length;
    await click();
    if (mode === 'normal') {
      const open = () =>
        worker.evaluate(
          async () =>
            (await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] }))
              .length
        );
      await until(open, 'Panneau latéral absent');
      await click();
      await wait(1800);
      assert.equal(await open(), 1);
      assert.equal(ctx.pages().length, initialPages);
      assert.deepEqual(await session(), {});
      await worker.evaluate(() => {
        chrome.sidePanel.open = async () => {
          throw Error('already visible');
        };
      });
      await click();
      await wait(550);
      assert.equal(
        ctx.pages().length,
        initialPages,
        'Un panneau actif ne doit jamais être doublé.'
      );
      console.log('PASS panneau natif unique');
      return;
    }
    const popup = await until(
      () => panels()[0],
      mode + ' · aucun panneau après le clic'
    );
    popup.setDefaultTimeout(3500);
    const rows = (p, n) =>
      until(
        async () => (await p.locator('.row .format').count()) === n,
        mode + ' · pistes du fil d’origine manquantes'
      );
    await rows(popup, 3);
    assert.equal(await popup.locator('.post').count(), 2);
    assert.deepEqual(
      await popup.evaluate(() =>
        window.requests
          .filter((r) => r.action === 'analyze')
          .map((r) => r.url)
          .sort()
      ),
      ['https://x.com/guide/status/1000', 'https://x.com/guide/status/1001']
    );
    assert.equal(ctx.pages().length, initialPages + 1);
    assert.equal(await popup.locator('.row input:checked').count(), 0);
    if (mode === 'app') {
      assert.equal(
        await popup.evaluate(
          () => document.documentElement.scrollWidth > innerWidth
        ),
        false
      );
      await popup.screenshot({ path: join(output, 'app.png') });
    }
    if (mode === 'pending') {
      assert.deepEqual(await worker.evaluate(() => self.errors), []);
      console.log('PASS appel sans réponse');
      return;
    }
    await popup.locator('.row input[type=checkbox]').nth(1).check();
    await popup.locator('#download').click();
    await until(
      async () => (await session())[receipts]?.length === 1,
      'Reçu PC absent'
    );
    assert.deepEqual(
      await popup.evaluate(() =>
        window.requests
          .find((r) => r.action === 'queue')
          .items.map((i) => i.ticket)
      ),
      ['media1000-2']
    );
    await popup.locator('#intent').selectOption('mobile');
    await popup.locator('.row input[type=checkbox]').first().check();
    await popup.locator('#download').click();
    await until(
      async () => (await session())[receipts]?.length === 2,
      'Reçu mobile absent'
    );
    const saved = {
      [receipts]: [
        { id: 'mobile1', kind: 'mobile', count: 1 },
        { id: 'batch1', kind: 'queue', count: 1 }
      ]
    };
    assert.deepEqual(await session(), saved);
    if (mode === 'app') {
      await popup.evaluate(async () =>
        chrome.windows.update((await chrome.windows.getCurrent()).id, {
          state: 'minimized'
        })
      );
    }
    await original.bringToFront();
    await click();
    await until(
      async () =>
        popup.evaluate(
          () =>
            window.requests.filter((r) => r.action === 'analyze').length === 4
        ),
      mode + ' · réutilisation'
    );
    assert.equal(ctx.pages().length, initialPages + 1);
    assert.equal(
      await popup.evaluate(
        async () => (await chrome.windows.getCurrent()).focused
      ),
      true
    );
    assert.notEqual(
      await popup.evaluate(
        async () => (await chrome.windows.getCurrent()).state
      ),
      'minimized'
    );
    assert.equal(await popup.locator('.row input:checked').count(), 0);
    if (mode === 'app') {
      await rows(popup, 3);
      const sends = () =>
        popup.evaluate(() =>
          window.requests
            .filter((r) => ['save', 'queue', 'mobile'].includes(r.action))
            .map((r) => [r.action, r.items.map((item) => item.ticket)])
        );
      const before = await sends();
      await popup.locator('#intent').selectOption('save');
      const second = popup.locator('.row').nth(1);
      await second.locator('input[type=checkbox]').check();
      await popup.locator('#download').click();
      await until(
        async () =>
          (await second.textContent()).includes('Lien dans la bibliothèque'),
        'La vidéo choisie dans la fenêtre détachée doit être enregistrée comme lien.'
      );
      assert.deepEqual(await sends(), [...before, ['save', ['media1000-2']]]);
      assert.deepEqual(await session(), saved);
      console.log(
        'PASS X · lien seul pour la deuxième vidéo, aucun transfert ajouté'
      );
    }
    if (mode === 'reject') {
      const invokeMenu = (info) =>
        worker.evaluate(
          async ({ id, info }) => {
            const tab = await chrome.tabs.get(id);
            await activate(tab, { ...info, pageUrl: tab.url });
          },
          { id: source.id, info }
        );
      for (const point of [
        { linkUrl: 'https://x.com/guide/status/1001' },
        { mediaType: 'video', srcUrl: 'blob:https://x.com/test-1001' }
      ]) {
        await invokeMenu(point);
        await until(
          async () =>
            popup
              .locator('.post')
              .first()
              .textContent()
              .then(
                (text) =>
                  text.includes('Publication 1001') &&
                  text.includes('Clic droit')
              ),
          'Le menu doit cibler la publication X choisie.'
        );
        await rows(popup, 3);
        assert.equal(await popup.locator('.post').count(), 2);
        assert.equal(await popup.locator('.row input:checked').count(), 0);
      }
    }
    await original.evaluate((post) => {
      history.pushState({}, '', '/nouveau');
      document.body.innerHTML = post;
    }, post(1010));
    await until(
      async () =>
        (await popup.locator('#info').textContent()).includes('page a changé'),
      mode + ' · observation après navigation'
    );
    assert.equal(await popup.locator('#download').isDisabled(), true);
    assert.equal(
      await popup.evaluate(() =>
        window.requests.some((r) => r.url?.endsWith('/1010'))
      ),
      false
    );
    if (app)
      await worker.evaluate(async () => {
        self.appTab = await chrome.tabs.get(self.appTab.id);
      });
    await click();
    await rows(popup, 1);
    assert.match(await popup.locator('.post').first().textContent(), /1010/);
    await popup.close();
    assert.deepEqual(await session(), saved);
    await click();
    const reopened = await until(() => panels()[0], mode + ' · réouverture');
    await rows(reopened, 1);
    assert.equal(await reopened.locator('#history option').count(), 2);
    assert.deepEqual(await session(), saved);
    if (mode === 'reject') {
      await worker.evaluate(() => {
        chrome.sidePanel.open = self.originalOpen;
      });
      await original.bringToFront();
      await click();
      await until(
        () => reopened.isClosed(),
        'Le panneau natif doit remplacer la fenêtre détachée.'
      );
      await until(
        async () =>
          (
            await worker.evaluate(() =>
              chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] })
            )
          ).length === 1,
        'Panneau natif absent après le repli'
      );
    }
    if (mode === 'silent') {
      await worker.evaluate(
        (windowId) => chrome.tabs.create({ windowId, url: 'about:blank' }),
        source.windowId
      );
      await until(
        async () =>
          (await reopened.locator('#info').textContent()).includes(
            'page a changé'
          ),
        'Changement d’onglet ignoré.'
      );
    }
    await original.close();
    await until(
      () => reopened.isClosed(),
      mode + ' · panneau conservé après fermeture de la source'
    );
    if (mode === 'silent') {
      assert.deepEqual(await session(), saved);
      await worker.evaluate(
        (windowId) => chrome.windows.remove(windowId),
        source.windowId
      );
    }
    await until(
      async () => Object.keys(await session()).length === 0,
      mode + ' · reçus non effacés'
    );
    assert.deepEqual(await worker.evaluate(() => self.errors), []);
    console.log('PASS', mode);
  } finally {
    await ctx.close();
  }
}

try {
  const failures = [];
  for (const mode of [
    'app',
    'reject',
    'silent',
    'popup',
    'normal',
    'pending'
  ]) {
    try {
      await exercise(mode);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures);
} finally {
  server.close();
}
