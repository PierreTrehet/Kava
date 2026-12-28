// Chrome for Testing. The default run never submits a job or contacts a media service.
// --native requires an explicitly isolated debug-assertions Kava instance (docs/chrome.md).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createServer } from 'node:http';
import {
  cpSync,
  existsSync,
  readFileSync,
  mkdirSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { chromium } from 'playwright';
import { inspectPage } from '../chrome/detect.js';
import { testDetection } from './chrome-detection.mjs';
import { testTransitions } from './chrome-transitions.mjs';
import { testConsent } from './chrome-consent.mjs';
import { testWorkflows } from './chrome-workflows.mjs';
import { testAccessibility } from './chrome-accessibility.mjs';
import {
  attachBridge,
  isolatedDesktop,
  verifyLibrary,
  verifyResults
} from './chrome-native.mjs';

const native = process.argv.includes('--native');
const isolated = process.argv.includes('--native-isolated');
assert.ok(!(native && isolated));
const lab = process.argv.includes('--nearby')
  ? process.env.KAVA_NEARBY_LAB
  : undefined;
if (process.argv.includes('--nearby')) assert.ok(isolated && lab);
let desktop;
const cold = native && process.argv.includes('--cold');
const source = path.resolve(
  process.env.KAVA_TEST_CHROME_PACKAGE || '.',
  'chrome'
);
const output = process.env.KAVA_CHROME_TEST_OUTPUT || 'target/chrome-tests';
mkdirSync(output, { recursive: true });
const ext = native ? source : path.resolve(output, 'simulation');
if (!native) {
  // The first action can precede the mock. Never wake a personal Kava session.
  cpSync(source, ext, { recursive: true });
  // Chromium has no prompt UI in headless mode. Only the simulated profile
  // pre-grants one synthetic frame origin. Explicit selection is still required.
  const manifestPath = path.join(ext, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.ok(!manifest.host_permissions?.length);
  manifest.host_permissions = ['https://lecteur.example/*'];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const panel = path.join(ext, 'panel.js');
  const original = readFileSync(panel, 'utf8');
  const isolated = original.replace(
    /(['"])com\.kava\.desktop\1/g,
    "'com.kava.desktop.unregistered_test'"
  );
  assert.notEqual(
    isolated,
    original,
    'Le test doit isoler le pont de la session Windows.'
  );
  assert.doesNotMatch(isolated, /com\.kava\.desktop(?!\.unregistered_test)/);
  // The real service worker owns receipt persistence. Route only its native
  // transport back to this disposable panel's synthetic/stdio binding.
  const worker = path.join(ext, 'worker.js');
  const workerSource = readFileSync(worker, 'utf8');
  const workerTest = workerSource.replace(
    /chrome\.runtime\.sendNativeMessage\(\s*['"]com\.kava\.desktop['"]\s*,\s*request\s*\)/,
    "chrome.runtime.sendMessage({kind:'kava-test-transport',request})"
  );
  assert.notEqual(workerSource, workerTest);
  assert.doesNotMatch(workerTest, /com\.kava\.desktop/);
  writeFileSync(worker, workerTest);
  const testBridge = `chrome.runtime.onMessage.addListener((message,_sender,reply)=>{
    if(message?.kind!=='kava-test-transport')return;
    chrome.runtime.sendNativeMessage('com.kava.desktop.unregistered_test',message.request)
      .then(reply,()=>reply({error:'host'}));
    return true;
  });\n`;
  writeFileSync(panel, testBridge + isolated);
}
const ctx = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  args: [
    '--disable-extensions-except=' + ext,
    '--load-extension=' + ext,
    '--enable-unsafe-extension-debugging'
  ]
});
let server;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, timeout = 10000) {
  const end = Date.now() + timeout;
  do {
    if (lab && existsSync(path.join(lab, 'chrome.cancel')))
      throw Error('Le laboratoire a arrêté le test.');
    const result = await fn();
    if (result) return result;
    await sleep(100);
  } while (Date.now() < end);
  throw Error('Timeout: ' + fn);
}

async function openPanel(page, worker) {
  const id = new URL(worker.url()).hostname;
  const root = await ctx.browser().newBrowserCDPSession();
  const cdp = await ctx.newCDPSession(page);
  const tab = await until(async () =>
    (
      await root.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    ).targetInfos.find((t) => t.url === page.url())
  );
  assert.ok(
    await worker.evaluate(() => chrome.action.onClicked.hasListeners())
  );
  await sleep(350);
  const activateTab = () =>
    root.send('Extensions.triggerAction', { id, targetId: tab.targetId });
  await activateTab();
  const panel = await until(async () =>
    (await cdp.send('Target.getTargets')).targetInfos.find(
      (t) => t.url === 'chrome-extension://' + id + '/panel.html'
    )
  );
  const { sessionId } = await root.send('Target.attachToTarget', {
    targetId: panel.targetId,
    flatten: false
  });
  let counter = 0;
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      const id = ++counter;
      const timer = setTimeout(() => reject(Error('Timeout ' + method)), 10000);
      const listener = (ev) => {
        const msg = JSON.parse(ev.message);
        if (ev.sessionId !== sessionId || msg.id !== id) return;
        clearTimeout(timer);
        root.off('Target.receivedMessageFromTarget', listener);
        if (msg.error) reject(Error(msg.error.message));
        else resolve(msg.result);
      };
      root.on('Target.receivedMessageFromTarget', listener);
      root
        .send('Target.sendMessageToTarget', {
          sessionId,
          message: JSON.stringify({ method, params, id })
        })
        .catch(reject);
    });
  async function evaluate(expression) {
    const result = await call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (result.exceptionDetails)
      throw Error(result.exceptionDetails.exception.description);
    return result.result.value;
  }
  // The side panel is a separate Chrome target, not a tab routed by page.route.
  // Fulfil image requests locally and exercise the real browser image decoder.
  if (!native) {
    root.on('Target.receivedMessageFromTarget', (ev) => {
      if (ev.sessionId !== sessionId) return;
      const { method, params } = JSON.parse(ev.message);
      if (method !== 'Fetch.requestPaused') return;
      assert.ok(
        !params.request.headers.Referer && !params.request.headers.Cookie
      );
      if (params.request.url.endsWith('/3-0.jpg')) {
        void call('Fetch.failRequest', {
          requestId: params.requestId,
          errorReason: 'Failed'
        });
        return;
      }
      const second = params.request.url.endsWith('2-1.jpg');
      void call('Fetch.fulfillRequest', {
        requestId: params.requestId,
        responseCode: 200,
        responseHeaders: [
          { name: 'Content-Type', value: second ? 'image/png' : 'image/webp' },
          { name: 'Access-Control-Allow-Origin', value: '*' }
        ],
        body: readFileSync(
          second ? 'chrome/icon128.png' : 'src/assets/hibiscus.webp'
        ).toString('base64')
      });
    });
    await call('Fetch.enable', {
      patterns: ['https://pbs.twimg.com/*', 'https://i.ytimg.com/*'].map(
        (urlPattern) => ({ urlPattern, resourceType: 'Image' })
      )
    });
  }
  const resize = async (width, height) => {
    await call('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false
    });
    assert.deepEqual(await evaluate('[innerWidth,innerHeight]'), [
      width,
      height
    ]);
  };
  const shot = async (name) => {
    await evaluate(
      'document.fonts.ready.then(() => Promise.allSettled(document.getAnimations().map(a => a.finished))).then(() => true)'
    );
    writeFileSync(
      output + '/' + name + '.png',
      Buffer.from(
        (await call('Page.captureScreenshot', { format: 'png' })).data,
        'base64'
      )
    );
  };
  await until(
    () =>
      evaluate(
        'document.readyState==="complete" && ["online","offline"].includes(document.getElementById("connection")?.dataset.state)'
      ),
    20000
  );
  if (isolated) {
    assert.equal(id, 'lggmppheocpgaofkknaoaaioiegmpgcn');
    await attachBridge({ call, evaluate, root, sessionId, desktop });
    await until(
      () =>
        evaluate(
          'document.getElementById("connection").dataset.state==="online"'
        ),
      20000
    );
  }
  const press = async (key, code, keyCode, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) {
      await call('Input.dispatchKeyEvent', {
        type,
        key,
        code,
        modifiers,
        ...(key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}),
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode
      });
    }
  };
  return { evaluate, shot, resize, activateTab, press, call };
}

const changeSelect = (evaluate, selector, value) =>
  evaluate(
    '(' +
      function (selector, value) {
        const select = document.querySelector(selector);
        select.value = value;
        if (select.value !== value)
          throw Error('Missing choice ' + selector + ' ' + value);
        select.dispatchEvent(new Event('change', { bubbles: true }));
      } +
      ')(' +
      JSON.stringify(selector) +
      ',' +
      JSON.stringify(value) +
      ')'
  );

async function simulated(page, worker) {
  await page.route('**/*', (r) =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<title>Fil de démonstration</title><main></main>'
    })
  );
  await page.goto('https://www.instagram.com/');
  await page.setContent(
    '<article><video></video><a href="/p/AbC/?utm_source=test">Post</a></article><a href="/p/Photo/">Photo</a><a href="/reel/Clip/">Reel</a><a href="/stories/author/123/">Story</a><a href="/stories/author/">Profil</a><a href="/stories/highlights/456/">Autre collection</a>'
  );
  assert.deepEqual(
    (await page.evaluate(inspectPage)).items.map((i) => i.url),
    [
      'https://www.instagram.com/p/AbC/',
      'https://www.instagram.com/reel/Clip/',
      'https://www.instagram.com/stories/author/123/'
    ]
  );
  // Instagram's viewer may show a photo first. Adjacent highlights and the
  // profile behind the overlay are not the collection the user opened.
  const highlight =
    'https://www.instagram.com/stories/highlights/17912345678901237/';
  await page.goto(highlight + '?igsh=test#story');
  const featured = (await page.evaluate(inspectPage)).items;
  assert.deepEqual(
    featured.map((item) => item.url),
    [highlight]
  );
  assert.equal(featured[0].auto, true);
  assert.match(featured[0].label, /À la une/i);
  await page.goto('https://instagram.com/stories/highlights/17912345678901237');
  assert.equal((await page.evaluate(inspectPage)).items[0]?.url, highlight);
  await page.setContent(
    '<a href="/stories/highlights/456/">Autre</a><article><a href="/p/Other/">Autre vidéo</a><video></video></article>' +
      '<video src="blob:https://www.instagram.com/demo"></video><a href="/stories/author/123/">Voisin</a>'
  );
  assert.deepEqual(
    (await page.evaluate(inspectPage)).items.map((i) => i.url),
    [highlight]
  );
  for (const [path, expected] of [
    ['/stories/demo.name/', 'https://www.instagram.com/stories/demo.name/'],
    [
      '/stories/demo.name/12345?test',
      'https://www.instagram.com/stories/demo.name/12345/'
    ],
    ['/stories/highlights', null],
    ['/stories/highlights/not-a-number/', null],
    ['/stories/highlights/123/extra', null]
  ]) {
    await page.goto('https://www.instagram.com' + path);
    assert.deepEqual(
      (await page.evaluate(inspectPage)).items.map((i) => i.url),
      expected ? [expected] : []
    );
  }
  await page.goto('https://instagram.com.example.org/stories/highlights/123/');
  assert.deepEqual((await page.evaluate(inspectPage)).items, []);
  await page.goto('https://www.instagram.com/p/Carousel/');
  assert.equal((await page.evaluate(inspectPage)).items[0]?.url, page.url());
  await page.goto('https://example.org/');
  await page.setContent(
    '<a href="javascript:void(0)">Non</a><a href="https://user:pw@example.org/private.mp4">Non</a><a href="https://youtu.be/abcdefghijk?list=RDabc">Clip</a><a href="https://www.youtube.com/watch?v=abcdefghijk">Doublon</a><a href="/audio.mp3">Audio</a><a href="https://soundcloud.com/test/track">Musique</a>'
  );
  const generic = (await page.evaluate(inspectPage)).items;
  assert.deepEqual(
    generic.map((i) => i.url),
    [
      'https://www.youtube.com/watch?v=abcdefghijk',
      'https://example.org/audio.mp3',
      'https://soundcloud.com/test/track'
    ]
  );
  assert.equal(generic[1].auto, false);
  await page.setContent(
    '<a href="https://youtu.be/abcdefghijk">43:08</a><a href="https://www.youtube.com/watch?v=abcdefghijk" title="Le vrai titre">Voir</a>'
  );
  assert.equal(
    (await page.evaluate(inspectPage)).items[0].label,
    'Le vrai titre'
  );
  await page.setContent(
    '<video poster="https://pbs.twimg.com/media/trailer.jpg" src="/trailer.mp4"></video>' +
      '<video poster="https://user:pw@pbs.twimg.com/media/secret.jpg" src="/secret.mp4"></video>'
  );
  const clips = (await page.evaluate(inspectPage)).items;
  assert.deepEqual(clips[0].covers, [
    'https://pbs.twimg.com/media/trailer.jpg'
  ]);
  assert.ok(!clips[1].covers?.length);
  await page.goto('https://x.com/home');
  const panel = await openPanel(page, worker);
  const { evaluate, shot, resize, activateTab, press } = panel;
  // Stub only the native boundary, before any social URL is present.
  await evaluate(
    '(' +
      function () {
        window.batches = [];
        chrome.runtime.sendNativeMessage = async (_, msg) => {
          if (msg.action === 'ping')
            return { ok: true, mp3Bitrates: [96, 128, 160, 192, 256, 320] };
          if (msg.action === 'queue') {
            window.batches.push(msg.items);
            return {
              results: msg.items.map((_, i) =>
                i === 0 ? 'duplicate' : 'queued'
              )
            };
          }
          const number = Number(msg.url.split('/').at(-1));
          const names = [
            'Les coulisses du tournage',
            'La traversée du lac',
            'Le retour au village',
            'Dernière étape'
          ];
          return {
            items: Array.from({ length: number === 2 ? 2 : 1 }, (_, i) => ({
              title: names[number - 1] + (number === 2 ? ' · ' + (i + 1) : ''),
              artist: 'Carnet de voyage',
              duration: 15 + number * 7,
              part: number === 2 ? i + 1 : null,
              ticket: crypto.randomUUID(),
              heights: number === 3 ? [480, 360] : [1080, 720, 360],
              thumbnail:
                number <= 4
                  ? 'https://pbs.twimg.com/media/' + number + '-' + i + '.jpg'
                  : null,
              audio: true,
              video: true
            }))
          };
        };
      } +
      ')()'
  );
  await evaluate('document.getElementById("retry").click()');
  await page.evaluate(() => {
    history.replaceState(null, '', '/voyage/status/1');
    document.body.style.height = '2650px';
    const render = () => {
      const id = Math.min(4, 1 + Math.floor(scrollY / 550));
      document.querySelector('main').innerHTML =
        '<article><a href="/voyage/status/' +
        id +
        '"><time>Hier</time></a><div data-testid="videoPlayer"></div><a href="https://twitter.com/voyage/status/' +
        id +
        '/video/1">Voir</a></article><article><a href="/voyage/status/490">Photo</a></article>';
    };
    addEventListener('scroll', render);
    render();
  });
  const activate = () =>
    worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true
      });
      await chrome.storage.session.set({
        ['scan-' + tab.windowId]: {
          tabId: tab.id,
          activation: crypto.randomUUID()
        }
      });
    });
  await activate();
  await until(() =>
    evaluate(
      'document.querySelectorAll(".row").length===1 && !!document.querySelector(".row select")'
    )
  );
  assert.equal(
    await evaluate('document.querySelectorAll(".row .quality").length'),
    1,
    'La qualité doit être réglable dès la première analyse.'
  );
  const change = (selector, value) => changeSelect(evaluate, selector, value);
  await change('#quality', '720');
  await evaluate('document.getElementById("walk").click()');
  await until(
    () =>
      evaluate(
        'document.querySelectorAll(".row .format").length===5 && !document.getElementById("walk").classList.contains("active")'
      ),
    18000
  );
  assert.equal(await page.evaluate(() => scrollY), 0);
  await until(() =>
    evaluate('!document.querySelector(".post:nth-child(3) .cover img")')
  );
  assert.ok(
    await evaluate(
      '!!document.querySelector(".post:nth-child(3) .cover svg") && !!document.querySelector(".post:nth-child(3) select:enabled")'
    )
  );
  await until(() =>
    evaluate(
      '[...document.querySelectorAll(".post:nth-child(2) img")].filter(img=>img.naturalWidth>0).length===2'
    )
  );
  assert.deepEqual(
    await evaluate(
      '[...document.querySelectorAll(".post:nth-child(2) img")].map(img=>img.naturalWidth)'
    ),
    [596, 128]
  );
  const qualities = () =>
    evaluate('[...document.querySelectorAll(".row .quality")].map(x=>x.value)');
  assert.deepEqual(await qualities(), ['720', '720', '720', '480', '720']);
  await change('.post:nth-child(2) .row:first-child .quality', '1080');
  await change('.post:nth-child(2) .row:last-child .format', 'audio');
  await change('.post:nth-child(2) .row:last-child .quality', '192');
  await change('.post:nth-child(2) .row:last-child .format', 'video');
  assert.equal((await qualities())[2], '720');
  await change('.post:nth-child(2) .row:last-child .format', 'audio');
  assert.deepEqual(await qualities(), ['720', '1080', '192', '480', '720']);
  await evaluate('document.getElementById("all").click()');
  assert.equal(
    await evaluate('document.querySelectorAll(".row input:checked").length'),
    5
  );
  assert.equal(await evaluate('document.body.scrollWidth<=innerWidth'), true);
  await shot('fil-x-simule');
  for (const [width, height] of [
    [320, 568],
    [440, 700],
    [600, 860],
    [360, 667]
  ]) {
    await resize(width, height);
    assert.equal(
      await evaluate(
        'document.body.scrollWidth<=innerWidth && document.querySelector("main").scrollWidth<=document.querySelector("main").clientWidth'
      ),
      true,
      'Débordement à ' + width + ' px'
    );
    assert.equal(
      await evaluate(
        'getComputedStyle(document.querySelector(".brand")).backgroundSize.split(", ").at(-1)'
      ),
      'cover',
      'Le motif doit remplir le bandeau à ' + width + ' px'
    );
    await shot('panneau-' + width);
  }
  await evaluate(
    'document.querySelector(".row input").click();document.getElementById("download").click()'
  );
  await until(() => evaluate('window.batches.length===1'));
  assert.equal(await evaluate('window.batches[0].length'), 4);
  assert.deepEqual(
    await evaluate(
      'window.batches[0].map(({target, quality})=>[target,quality])'
    ),
    [
      ['video', 1080],
      ['audio', 192],
      ['video', 480],
      ['video', 720]
    ]
  );
  assert.equal(
    await evaluate(
      'document.querySelectorAll(".row .quality:disabled").length'
    ),
    4
  );
  assert.match(
    await evaluate('document.getElementById("receipt").textContent'),
    /3 en file.*1 déjà/
  );
  await page.evaluate(() => {
    document.querySelector('main').innerHTML = Array.from(
      { length: 52 },
      (_, i) =>
        '<article><a href="/other/status/' +
        (900 + i) +
        '"><time>Hier</time></a><video></video></article>'
    ).join('');
  });
  await evaluate('document.getElementById("refresh").click()');
  await until(() =>
    evaluate('document.querySelectorAll(".row .format").length===57')
  );
  await change('#format', 'audio');
  await change('#quality', '128');
  assert.equal((await qualities()).filter((q) => q === '128').length, 53);
  await evaluate('document.getElementById("all").click()');
  assert.equal(
    await evaluate('document.querySelectorAll(".row input:checked").length'),
    50
  );
  await evaluate('document.querySelectorAll(".row input")[56].click()');
  assert.equal(
    await evaluate('document.querySelectorAll(".row input:checked").length'),
    50
  );
  assert.equal(await evaluate('window.batches.length'), 1);
  // A legacy open app must not receive unrecognised fields. On restart,
  // its tickets expire and the new app must be asked for fresh options.
  await page.evaluate(() => {
    history.replaceState(null, '', '/home');
    document.body.innerHTML =
      '<a href="https://youtu.be/abcdefghijk">Un reportage</a>';
  });
  await evaluate(
    '(' +
      function () {
        const original = chrome.runtime.sendNativeMessage;
        window.mode = 'offline';
        window.starts = 0;
        chrome.runtime.sendNativeMessage = async (id, msg) => {
          if (msg.action === 'wake') {
            window.starts++;
            return { error: 'offline' };
          }
          if (msg.action === 'ping') {
            if (window.mode === 'offline') return { error: 'offline' };
            if (window.mode === 'legacy') return { ok: true };
            return { ok: true, session: window.mode, mp3Bitrates: [96, 192] };
          }
          if (msg.action === 'queue') return original(id, msg);
          const entry = {
            title: 'Un reportage',
            ticket: window.mode,
            audio: true,
            video: true
          };
          if (window.mode !== 'legacy') entry.heights = [720, 360];
          return { items: [entry] };
        };
      } +
      ')()'
  );
  await activate();
  await until(() =>
    evaluate(
      '!document.querySelector("#warning").hidden && !!document.querySelector(".cover img.loaded")'
    )
  );
  assert.match(
    await evaluate('document.querySelector(".cover img").src'),
    /i\.ytimg\.com\/vi\/abcdefghijk\//
  );
  assert.equal(
    await evaluate('document.querySelector("#download").disabled'),
    true
  );
  assert.equal(await evaluate('window.starts'), 1);
  await evaluate('window.dispatchEvent(new Event("focus"))');
  await until(() => evaluate('!document.querySelector("#retry").disabled'));
  assert.equal(
    await evaluate('window.starts'),
    1,
    'A focus event must not restart Kava'
  );
  await evaluate(
    'window.mode="legacy"; document.querySelector("#retry").click()'
  );
  await until(() =>
    evaluate(
      '!document.querySelector("#legacy").hidden && !!document.querySelector(".row .quality:disabled")'
    )
  );
  await evaluate(
    'document.querySelector(".row input").click();document.querySelector("#download").click()'
  );
  await until(() => evaluate('window.batches.length===2'));
  assert.deepEqual(Object.keys(await evaluate('window.batches[1][0]')).sort(), [
    'target',
    'ticket'
  ]);
  await activate();
  await until(() =>
    evaluate('!!document.querySelector("#media-legacy:enabled")')
  );
  await evaluate(
    'window.mode="current";document.querySelector("#refresh").click()'
  );
  await until(() =>
    evaluate(
      '!!document.querySelector("#media-current") && document.querySelector("#legacy").hidden && !!document.querySelector(".row .quality:enabled")'
    )
  );
  await evaluate(
    'window.mode="restart";document.querySelector("#refresh").click()'
  );
  await until(() => evaluate('!!document.querySelector("#media-restart")'));
  assert.equal(await evaluate('window.batches.length'), 2);
  await page.goto(highlight + '?igsh=test');
  await page.setContent(
    '<title>Instagram</title><video src="blob:https://www.instagram.com/story"></video>' +
      '<a href="/stories/highlights/222/">Collection voisine</a>'
  );
  await evaluate(
    '(' +
      function (image) {
        window.lookups = [];
        window.previews = [];
        window.mode = 'old';
        chrome.runtime.sendNativeMessage = async (_, msg) => {
          if (msg.action === 'ping')
            return {
              ok: true,
              session: window.mode === 'old' ? 'a' : 'b',
              mp3Bitrates: [128, 192],
              canShow: true,
              instagramCollections: window.mode !== 'old'
            };
          if (msg.action === 'queue') {
            window.batches.push(msg.items);
            return { results: ['queued'] };
          }
          if (msg.action === 'preview') {
            window.previews.push(msg);
            return { image: msg.ticket === 'story-1' ? image : null };
          }
          if (msg.action === 'show') {
            window.openedKava = true;
            return { ok: true };
          }
          window.lookups.push(msg.url);
          if (window.mode === 'old') return { error: 'address' };
          if (window.mode === 'auth') return { error: 'instagram' };
          if (window.mode === 'empty') return { error: 'instagram-empty' };
          return {
            items: [1, 3].map((part) => ({
              ticket: 'story-' + part,
              title: 'Voyage · Story ' + part,
              artist: 'Démo',
              part,
              duration: 12,
              video: true,
              audio: true,
              heights: part === 1 ? [1280, 720] : [720],
              preview: true
            }))
          };
        };
      } +
      ')("data:image/webp;base64,' +
      readFileSync('src/assets/hibiscus.webp').toString('base64') +
      '")'
  );
  await resize(394, 760);
  await activateTab();
  await until(() =>
    evaluate('!!document.querySelector(".row[data-state=update]")')
  );
  assert.match(
    await evaluate('document.querySelector(".row").textContent'),
    /Quitter Kava/
  );
  await evaluate(
    'window.mode="auth";document.getElementById("refresh").click()'
  );
  await until(() =>
    evaluate('!!document.querySelector(".row[data-state=instagram]")')
  );
  assert.match(
    await evaluate('document.querySelector(".row").textContent'),
    /Comptes connectés/
  );
  assert.equal(await evaluate('document.getElementById("empty").hidden'), true);
  await shot('instagram-connexion');
  await evaluate('document.querySelector(".row .open-kava").click()');
  assert.equal(await evaluate('window.openedKava'), true);
  await evaluate(
    'window.mode="ok";document.querySelector(".row .retry").click()'
  );
  await until(() =>
    evaluate('!!document.querySelector("#media-story-3:enabled")')
  );
  await until(() =>
    evaluate(
      '!!document.querySelector(".cover img.loaded") && window.previews.length===2'
    )
  );
  assert.deepEqual(await evaluate('window.previews'), [
    { action: 'preview', ticket: 'story-1' },
    { action: 'preview', ticket: 'story-3' }
  ]);
  assert.equal(
    await evaluate('document.querySelectorAll(".cover img").length'),
    1
  );
  assert.ok(
    (await evaluate('window.lookups')).every((url) => url === highlight)
  );
  assert.equal(await evaluate('document.getElementById("walk").hidden'), true);
  await changeSelect(evaluate, '#format', 'video');
  await changeSelect(evaluate, '#quality', '720');
  await evaluate('document.querySelector("#media-story-3").click()');
  await shot('instagram-collection');
  for (const width of [320, 360, 600]) {
    await resize(width, 710);
    assert.ok(
      await evaluate(
        'document.querySelector("main").scrollWidth <= document.querySelector("main").clientWidth'
      )
    );
    await shot('instagram-' + width);
  }
  await evaluate('document.getElementById("download").click()');
  await until(() => evaluate('window.batches.length===3'));
  assert.deepEqual(await evaluate('window.batches[2]'), [
    { ticket: 'story-3', target: 'video', quality: 720 }
  ]);
  await page.evaluate(() =>
    history.replaceState(null, '', '/stories/highlights/222/')
  );
  await evaluate(
    'window.mode="empty";document.getElementById("refresh").click()'
  );
  await until(() =>
    evaluate('!!document.querySelector(".row[data-state=instagram-empty]")')
  );
  assert.equal(
    await evaluate('window.lookups.at(-1)'),
    'https://www.instagram.com/stories/highlights/222/'
  );
  assert.equal(await evaluate('document.querySelectorAll(".row").length'), 1);
  assert.equal(
    await evaluate('document.getElementById("download").disabled'),
    true
  );
  console.log(
    'Chrome: panneau, images, choix groupés et individuels, X virtualisé, Instagram à la une, changements de collection, limite de 50, ancienne version et reconnexion OK (analyse simulée).'
  );
  await testConsent({
    ctx,
    page,
    worker,
    evaluate,
    shot,
    activateTab,
    until,
    sleep
  });
  await testWorkflows({
    page,
    evaluate,
    shot,
    resize,
    activateTab,
    until,
    sleep,
    changeSelect,
    press
  });
  await testAccessibility({ page, ...panel, until, output });
  await testTransitions({
    page,
    worker,
    reopen: () => openPanel(page, worker),
    evaluate,
    activateTab,
    until,
    changeSelect,
    sleep,
    shot
  });
}

function mediaTool(name, args) {
  return execFileSync(
    path.resolve('src-tauri/resources/bin/win-x64', name + '.exe'),
    ['-hide_banner', '-loglevel', 'error', ...args],
    { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
  );
}

// Deliberately offer a higher resolution than the one picked in the panel.
function hlsFixtures() {
  const files = new Map();
  const playlist = 'application/vnd.apple.mpegurl';
  const master = ['#EXTM3U'];
  for (const height of [360, 720]) {
    const size = height === 360 ? '640x360' : '1280x720';
    const data = mediaTool('ffmpeg', [
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=' + size + ':rate=10',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=500:sample_rate=44100',
      '-t',
      '2',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-f',
      'mpegts',
      'pipe:1'
    ]);
    master.push(
      '#EXT-X-STREAM-INF:BANDWIDTH=' +
        height * 2000 +
        ',RESOLUTION=' +
        size +
        ',CODECS="avc1.42c01e,mp4a.40.2"',
      height + '.m3u8'
    );
    files.set('/' + height + '.ts', ['video/mp2t', data]);
    files.set('/' + height + '.m3u8', [
      playlist,
      '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:2.0,\n' +
        height +
        '.ts\n#EXT-X-ENDLIST\n'
    ]);
  }
  files.set('/qualities.m3u8', [playlist, master.join('\n') + '\n']);
  return files;
}

// The browser target and media are synthetic. Only the Native Messaging
// transport is bound by the harness. The PC and phone use their actual stores,
// offer/acknowledgment protocol, certificate checks and HTTP range reads.
async function mobilePage(page, worker) {
  await page.route('**/*', (r) =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<title>Essai local Kava</title><main></main>'
    })
  );
  await page.goto('https://example.org/kava-local-test');
  const { evaluate, shot, resize } = await openPanel(page, worker);
  await resize(400, 760);
  await until(() =>
    evaluate(
      '!document.getElementById("capture").hidden && !document.getElementById("mobile-page").disabled'
    )
  );
  await evaluate('document.getElementById("capture").open = true');
  await shot('offer-page');
  writeFileSync(path.join(lab, 'chrome.ready'), '');
  await until(() => existsSync(path.join(lab, 'phone.ready')), 85000);
  await evaluate('document.getElementById("mobile-page").click()');
  await until(
    () => evaluate('document.getElementById("receipt").textContent.length>0'),
    18000
  );
  assert.match(
    await evaluate('document.getElementById("receipt").textContent'),
    /Page ajoutée sur le PC/
  );
  await until(() =>
    evaluate(
      'document.getElementById("tracking").textContent.includes("téléphone")'
    )
  );
  await shot('offered');
  await until(
    () =>
      evaluate(
        'document.getElementById("tracking").textContent.includes("Reçu par le téléphone")'
      ),
    90000
  );
  assert.equal(
    await evaluate('document.getElementById("revoke").hidden'),
    true
  );
  const id = await evaluate('document.getElementById("history").value');
  const reply = await desktop.send({ action: 'mobilestatus', id });
  assert.deepEqual(reply, {
    ok: true,
    state: 'received',
    confirmed: 1,
    total: 1
  });
  await shot('received');
  console.log(
    'Chrome → Kava Windows → Android → Chrome · copie et lien reçus, 1/1 confirmé.'
  );
}

async function local(page, worker) {
  const { DatabaseSync } = await import('node:sqlite');
  const dbFile = path.join(
    desktop?.data || process.env.KAVA_TEST_DATA_DIR,
    'kava.db'
  );
  if (cold)
    assert.ok(
      !existsSync(dbFile),
      'Le démarrage à froid exige un profil vierge.'
    );
  const data = readFileSync(desktop?.clip || process.env.KAVA_CHROME_TEST_CLIP);
  const streams = hlsFixtures();
  desktop?.fixtures(streams);
  streams.set('/source.mp3', [
    'audio/mpeg',
    mediaTool('ffmpeg', [
      '-nostdin',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=500:sample_rate=44100',
      '-t',
      '1',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      '-f',
      'mp3',
      'pipe:1'
    ])
  ]);
  const requests = [];
  let reversed = false;
  let holdAudio = false;
  let waitingForBrowser = false;
  let resume;
  const closed = new Promise((resolve) => {
    resume = resolve;
  });
  server = createServer((req, res) => {
    if (isolated && req.url === '/reordered') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        '<title>Carrousel</title><body>' +
          [1, 2]
            .map(
              (i) =>
                '<video title="Piste ' +
                i +
                '" controls preload="none" src="/part' +
                i +
                '.mp4?expires=100"></video>'
            )
            .join('') +
          '<script>document.body.append(document.querySelector("video"))</script></body>'
      );
      return;
    }
    if (streams.has(req.url)) {
      const [type, body] = streams.get(req.url);
      // The final audio job must outlive the disposable browser session.
      const waitForBrowser = req.url === '/source.mp3' && holdAudio;
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': Buffer.byteLength(body)
      });
      if (waitForBrowser) {
        waitingForBrowser = true;
        void closed.then(() => res.end(body));
      } else res.end(body);
      return;
    }
    const pathname = req.url.split('?')[0];
    if (pathname.endsWith('.mp4')) {
      requests.push(pathname);
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': data.length
      });
      res.end(data);
      return;
    }
    if (req.url.startsWith('/dash/')) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(
      req.url === '/post'
        ? '<html><head><title>Carrousel</title></head><body>' +
            (reversed ? [2, 1] : [1, 2])
              .map((i) => '<video src="/part' + i + '.mp4"></video>')
              .join('') +
            '</body></html>'
        : '<title>Extraits de test</title><a href="/clip.mp4">Vidéo</a><a href="/extrait.mp4">Audio</a><a href="/qualities.m3u8">Plusieurs résolutions</a>'
    );
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  if (isolated) {
    await page.goto(origin + '/reordered');
    const inspected = await page.evaluate(inspectPage);
    const first = inspected.items.find((entry) => entry.player === 1);
    assert.equal(first.label, 'Piste 2');
    assert.equal(first.temporary, true);
    assert.equal(inspected.players, 2);
    assert.doesNotMatch(
      JSON.stringify(inspected.items),
      /expires=|part[12]\.mp4/
    );
    const query = { action: 'analyze', url: first.url };
    const result = await desktop.send({
      ...query,
      player: first.player,
      players: inspected.players
    });
    assert.deepEqual(
      result,
      { error: 'ambiguous' },
      'a DOM ordinal cannot identify the static track after a client-side reorder'
    );
    const list = await desktop.send({ ...query, players: 0 });
    assert.deepEqual(
      list.items?.map((item) => item.part),
      [1, 2]
    );
    assert.doesNotMatch(JSON.stringify(list), /expires=|part[12]\.mp4/);
    requests.length = 0;
    const preview = await desktop.send({
      action: 'audition',
      ticket: list.items[1].ticket
    });
    assert.ok(preview.clip?.startsWith('data:video/webm;base64,'));
    assert.ok(
      requests.includes('/part2.mp4') && !requests.includes('/part1.mp4')
    );
    console.log(
      'PASS reordered temporary players refused, explicit full-page ticket previews the selected video'
    );
  }
  await page.goto(origin + '/');
  const { evaluate, shot } = await openPanel(page, worker);
  assert.equal(
    await evaluate('document.getElementById("connection").textContent'),
    'Kava connecté'
  );
  const db = new DatabaseSync(dbFile, { readOnly: !isolated });
  db.exec('PRAGMA busy_timeout=5000');
  const send =
    desktop?.send ||
    ((msg) =>
      worker.evaluate(
        (m) => chrome.runtime.sendNativeMessage('com.kava.desktop', m),
        msg
      ));
  if (cold) {
    const replies = await Promise.all([
      send({ action: 'ping' }),
      send({ action: 'wake' }),
      send({ action: 'wake' })
    ]);
    assert.ok(replies[0].session);
    assert.equal(replies[0].instagramCollections, true);
    assert.ok(replies.every((r) => r.tray && r.session === replies[0].session));
    assert.equal(
      await evaluate('document.getElementById("connection").disabled'),
      false
    );
    console.log(
      'Démarrage à froid depuis Chrome, icône de notification et session unique vérifiés.'
    );
  }
  await until(() => evaluate('document.querySelectorAll(".row").length===3'));
  await evaluate('document.getElementById("manual").click()');
  await until(
    () => evaluate('document.querySelectorAll(".row .format").length===3'),
    30000
  );
  assert.deepEqual(
    await evaluate(
      '[...document.querySelectorAll(".row .quality")[2].options].map(o=>o.value)'
    ),
    ['', '720', '360']
  );
  const fixtures = isolated
    ? await verifyLibrary({ desktop, origin, db, evaluate, shot, until })
    : null;
  await evaluate('document.getElementById("all").click()');
  await changeSelect(evaluate, '.post:nth-child(2) .format', 'audio');
  await changeSelect(evaluate, '.post:nth-child(2) .quality', '192');
  await changeSelect(evaluate, '.post:nth-child(3) .quality', '360');
  await shot('local');
  await evaluate('document.getElementById("download").click()');
  await until(() =>
    evaluate(
      'document.getElementById("receipt").textContent.includes("3 en file")'
    )
  );
  const result = await send({ action: 'analyze', url: origin + '/post' });
  assert.deepEqual(
    result.items.map((i) => i.part),
    [1, 2]
  );
  const pick = {
    action: 'queue',
    items: [{ target: 'video', ticket: result.items[1].ticket }]
  };
  const unsupported = {
    action: 'queue',
    items: [{ ...pick.items[0], quality: 9999 }]
  };
  assert.deepEqual((await send(unsupported)).results, ['format']);
  // The user selected the second video. Recycle its ordinal before preview,
  // before queueing and once more when asking for the local copy.
  if (isolated) {
    reversed = true;
    requests.length = 0;
    const preview = await send({
      action: 'audition',
      ticket: pick.items[0].ticket
    });
    assert.ok(
      preview.clip?.startsWith('data:video/webm;base64,'),
      'Preview must follow the selected video after a swap'
    );
    assert.ok(
      requests.includes('/part2.mp4') && !requests.includes('/part1.mp4')
    );
  }
  requests.length = 0;
  assert.deepEqual((await send(pick)).results, ['queued']);
  assert.deepEqual((await send(pick)).results, ['duplicate']);
  await until(() => requests.includes('/part2.mp4'), 20000);
  assert.ok(!requests.includes('/part1.mp4'));
  const files = await until(() => {
    const jobs = db
      .prepare(
        'SELECT url, status, path, kind, playlist_items FROM downloads WHERE url LIKE ?'
      )
      .all(origin + '/%');
    return (
      jobs.length === 4 && jobs.every((job) => job.status === 'done') && jobs
    );
  }, 30000);
  assert.equal(files.filter((f) => f.kind === 'audio').length, 1);
  assert.equal(files.filter((f) => f.playlist_items === '2').length, 1);
  if (isolated) {
    const swapped = await send({ action: 'analyze', url: origin + '/post' });
    assert.equal(swapped.items[0].identity, result.items[1].identity);
    assert.equal(swapped.items[0].copies.video, true);
    assert.equal(swapped.items[1].copies.video, false);
    assert.deepEqual(
      (
        await send({
          action: 'queue',
          items: [{ target: 'video', ticket: swapped.items[0].ticket }]
        })
      ).results,
      ['duplicate']
    );
    console.log(
      'Ordre des lecteurs inversé · aperçu, fichier choisi et copie existante vérifiés.'
    );
  }
  for (const file of files) assert.ok(statSync(file.path).size > 0);
  const probe = (file) =>
    JSON.parse(
      mediaTool('ffprobe', [
        '-show_entries',
        'stream=codec_type,codec_name,height,bit_rate',
        '-of',
        'json',
        file.path
      ])
    ).streams;
  const audio = probe(files.find((file) => file.kind === 'audio')).find(
    (stream) => stream.codec_type === 'audio'
  );
  assert.equal(audio.codec_name, 'mp3');
  assert.equal(Number(audio.bit_rate), 192000);
  const video = probe(
    files.find((file) => file.url.endsWith('/qualities.m3u8'))
  );
  assert.equal(
    video.find((stream) => stream.codec_type === 'video').height,
    360
  );
  assert.ok(video.some((stream) => stream.codec_type === 'audio'));
  // yt-dlp can pass through an existing MP3 despite --audio-quality.
  const direct = await send({ action: 'analyze', url: origin + '/source.mp3' });
  assert.equal(direct.items[0].video, false);
  const audioJob = {
    ticket: direct.items[0].ticket,
    target: 'audio',
    quality: 96
  };
  const history = isolated
    ? await evaluate('document.getElementById("history").value')
    : null;
  holdAudio = cold || isolated;
  assert.deepEqual(
    (await send({ action: 'queue', items: [audioJob] })).results,
    ['queued']
  );
  if (holdAudio) {
    await until(() => waitingForBrowser, 15000);
    assert.notEqual(
      db
        .prepare('SELECT status FROM downloads WHERE url=?')
        .get(origin + '/source.mp3').status,
      'done'
    );
    await ctx.close();
    resume();
  }
  const mp3 = await until(() => {
    const job = db
      .prepare('SELECT status, path FROM downloads WHERE url = ?')
      .get(origin + '/source.mp3');
    return job && ['error', 'done'].includes(job.status) && job;
  }, 30000);
  assert.equal(mp3.status, 'done');
  if (holdAudio) console.log('Transfert achevé après la fermeture de Chrome.');
  assert.equal(
    Number(probe(mp3).find((stream) => stream.codec_type === 'audio').bit_rate),
    96000
  );
  if (isolated)
    await verifyResults({ desktop, origin, db, history, fixtures, until });
  db.close();
  console.log(
    'Chrome → Kava: vidéo, MP3 à 192 et 96 kb/s, HLS à 360p avec son, sélection du deuxième élément, refus de qualité invalide et doublon vérifiés.'
  );
}
try {
  const worker =
    ctx.serviceWorkers()[0] ||
    (await ctx.waitForEvent('serviceworker', { timeout: 8000 }));
  const page = ctx.pages()[0];
  if (isolated) {
    desktop = await isolatedDesktop(lab);
    await (lab ? mobilePage : local)(page, worker);
  } else if (!native && process.argv.includes('--transitions')) {
    await page.route('**/*', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<title>Démarrage</title>' })
    );
    await page.goto('https://media.example/');
    await testTransitions({
      page,
      worker,
      reopen: () => openPanel(page, worker),
      ...(await openPanel(page, worker)),
      until,
      changeSelect,
      sleep
    });
  } else if (!native && process.argv.includes('--accessibility')) {
    await page.route('**/*', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<title>Test</title>' })
    );
    await page.goto('https://panneau.example/');
    await testAccessibility({
      page,
      ...(await openPanel(page, worker)),
      until,
      output
    });
  } else if (!native && process.argv.includes('--workflows')) {
    await page.route('**/*', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<title>Test</title>' })
    );
    await page.goto('https://panneau.example/');
    await testWorkflows({
      page,
      ...(await openPanel(page, worker)),
      until,
      sleep,
      changeSelect
    });
  } else {
    if (!native) await testDetection(ctx, inspectPage);
    await (native ? local : simulated)(page, worker);
  }
} finally {
  await ctx.close();
  server?.close();
  await desktop?.close();
}
