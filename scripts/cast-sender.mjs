// The page is real. Fulfil every request in memory, including Google's SDK.
// No listening socket, device discovery, browser profile or receiver required.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { castBrowser, fakeSdk, sdk } from './cast-fixture.mjs';

const origin = 'http://127.0.0.1:43218';
const secret = 'a1'.repeat(32);
const root = 'src-tauri/src/nearby/sender/web/';
const csp =
  "upgrade-insecure-requests; default-src 'none'; script-src 'self' https://www.gstatic.com; connect-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const clip = {
  url: 'http://192.168.9.31:45128/' + 'b3'.repeat(32),
  mime: 'video/mp4',
  position: 67.25
};
const title = 'Rivière <em>du Nord</em>';
const browser = await castBrowser();
const errors = [];
let cases = 0;
async function check(name, options, run) {
  const page = await browser.newPage({
    locale: 'fr-FR',
    serviceWorkers: 'block',
    viewport: { width: options.width ?? 510, height: 630 }
  });
  page.setDefaultTimeout(3500);
  const calls = [];
  const actions = () => calls.map((call) => call.action);
  const button = (name) => page.getByRole('button', { name });
  const until = async (action, n = 1) => {
    const start = Date.now();
    while (calls.filter((c) => c.action === action).length < n) {
      assert.ok(
        Date.now() - start < 3500,
        'Missing ' + action + ' after ' + actions().join(', ')
      );
      await delay(10);
    }
    return calls.filter((c) => c.action === action)[n - 1];
  };
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    window.endRequested = false;
    const send = window.fetch;
    window.fetch = (input, options) => {
      if (input === '/control' && JSON.parse(options.body).action === 'end')
        window.endRequested = options.keepalive;
      return send(input, options);
    };
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = request.url();
    if (url === sdk) {
      assert.deepEqual(actions(), ['init']);
      assert.notEqual(options.failure, 'init');
      assert.equal(request.headers().referer, undefined);
      return route.fulfill(fakeSdk(options));
    }
    if (
      [origin + '/', origin + '/sender.js', origin + '/sender.css'].includes(
        url
      )
    ) {
      const file = url.slice(origin.length + 1) || 'index.html';
      const body = await readFile(root + file, 'utf8');
      return route.fulfill({
        body,
        contentType: {
          'index.html': 'text/html; charset=utf-8',
          'sender.js': 'application/javascript',
          'sender.css': 'text/css'
        }[file],
        headers: {
          'Content-Security-Policy': csp,
          'Referrer-Policy': 'no-referrer'
        }
      });
    }
    if (url !== origin + '/control') {
      errors.push('Unexpected request to ' + new URL(url).origin);
      return route.abort();
    }
    assert.equal(request.method(), 'POST');
    assert.equal(request.headers()['content-type'], 'application/json');
    assert.equal(request.headers()['x-kava-cast'], secret);
    assert.equal(request.headers().origin, origin);
    const call = request.postDataJSON();
    if (call.action === 'watch') {
      if (options.stoppedInPicker) {
        await page.waitForFunction(() => !!window.castLog);
        return route.fulfill({ json: { reason: 'stopped' } });
      }
      // No response during the short test, like a pending local long poll.
      return;
    }
    calls.push(call);
    if (options.failure === call.action)
      return route.fulfill({
        status: options.status,
        body: 'PRIVATE INTERNAL DETAIL'
      });
    switch (call.action) {
      case 'init':
        return route.fulfill({
          json: {
            language: options.language || 'fr',
            kind: options.kind || 'video',
            title: options.title || title
          }
        });
      case 'load':
        return route.fulfill({ json: options.clip || clip });
      case 'progress':
        if (options.disappearBeforeStop)
          await page.evaluate(() => window.receiver.disappear());
        else await delay(55);
        if (!page.isClosed())
          return route.fulfill({ json: { stop: !!options.stop } });
        return;
      case 'end':
        return route.fulfill({ json: {} });
      default:
        throw Error('Unknown action');
    }
  });
  try {
    await page.goto(origin + '/#' + (options.secret ?? secret));
    if (options.activate) await page.getByRole('button').first().click();
    await run({ page, button, calls, actions, until });
    assert.deepEqual(errors, []);
    console.log('✓', name);
    cases++;
  } finally {
    await page.close();
  }
}

try {
  await check(
    'An invalid invitation never contacts Kava or Google',
    { secret: 'broken' },
    async ({ page, actions }) => {
      assert.equal(page.url(), origin + '/');
      assert.deepEqual(actions(), []);
      await page.getByRole('status').filter({ hasText: /Kava/ }).waitFor();
    }
  );
  await check(
    'A refused bootstrap cannot start Cast',
    { failure: 'init', status: 410 },
    async ({ page, calls, until }) => {
      await until('init');
      await page.getByRole('status').filter({ hasText: /Kava/ }).waitFor();
      assert.deepEqual(calls, [{ action: 'init' }]);
      assert.ok(!(await page.locator('body').innerText()).includes('PRIVATE'));
    }
  );
  await check(
    'Stopping from the PC dismisses the chooser without a receiver or a pause warning',
    { stoppedInPicker: true },
    async ({ page, actions, until }) => {
      assert.equal((await until('end')).reason, 'cancelled');
      assert.deepEqual(actions(), ['init', 'end']);
      assert.equal(await page.evaluate(() => window.castLog.requests), 0);
      await page
        .getByRole('status')
        .filter({ hasText: /annulée/ })
        .waitFor();
      assert.equal(await page.locator('#choose').isVisible(), false);
    }
  );
  await check(
    'Only an explicit gesture opens the picker. Cancelling it leaves the PC untouched',
    { cancel: 1 },
    async ({ page, button, calls, until }) => {
      const choose = button(/Choisir/);
      await choose.waitFor();
      assert.equal(page.url(), origin + '/');
      assert.equal(await page.getByRole('heading').innerText(), title);
      assert.equal(await page.evaluate(() => window.castLog.requests), 0);
      await choose.click();
      await page.waitForFunction(() => window.castLog.requests === 1);
      await choose.waitFor();
      const log = await page.evaluate(() => window.castLog);
      assert.deepEqual(log.gestures, [true]);
      assert.equal(log.options.receiverApplicationId, 'CC1AD845');
      assert.equal(log.options.autoJoinPolicy, 'page_scoped');
      assert.equal(log.options.resumeSavedSession, false);
      assert.deepEqual(calls, [{ action: 'init' }]);
      await button('Annuler').click();
      assert.deepEqual(await until('end'), {
        action: 'end',
        reason: 'cancelled'
      });
    }
  );
  await check(
    'An unavailable SDK releases the invitation without pausing the PC',
    { offline: true },
    async ({ page, until, actions }) => {
      assert.deepEqual(await until('end'), { action: 'end', reason: 'error' });
      assert.deepEqual(actions(), ['init', 'end']);
      await page
        .getByRole('status')
        .filter({ hasText: /Google Cast/ })
        .waitFor();
    }
  );
  await check(
    'Load once from the PC position, pause, seek, resume and stop',
    { activate: true },
    async ({ page, button, until, calls }) => {
      assert.deepEqual(await until('progress'), {
        action: 'progress',
        position: 67.25,
        paused: false
      });
      assert.deepEqual(calls.slice(0, 2), [
        { action: 'init' },
        { action: 'load' }
      ]);
      const log = await page.evaluate(() => window.castLog);
      assert.equal(log.loads.length, 1);
      const [load] = log.loads;
      assert.equal(load.media.contentId, clip.url);
      assert.equal(load.media.contentType, 'video/mp4');
      assert.equal(load.currentTime, 67.25);
      assert.equal(load.autoplay, true);
      await page.getByText('BRAVIA & Salon').waitFor();
      await button(/Pause/).click();
      await button(/Reprendre/).waitFor();
      const slider = page.getByRole('slider');
      assert.ok(await slider.getAttribute('aria-label'));
      await slider.press('Home');
      await slider.press('ArrowRight');
      await slider.press('ArrowRight');
      await page.getByText('0:02', { exact: true }).waitFor();
      const next = () =>
        until(
          'progress',
          calls.filter((call) => call.action === 'progress').length + 1
        );
      assert.deepEqual(await next(), {
        action: 'progress',
        position: 2,
        paused: true
      });
      await button(/Reprendre/).click();
      assert.deepEqual(await next(), {
        action: 'progress',
        position: 2,
        paused: false
      });
      await button(/Arrêter/).click();
      assert.deepEqual(await until('end'), {
        action: 'end',
        reason: 'stopped',
        position: 2
      });
      assert.equal(await page.evaluate(() => window.castLog.stops), 1);
      await page.evaluate(() => window.receiver.disconnect());
      await delay(85);
      assert.equal(calls.filter((c) => c.action === 'end').length, 1);
      assert.equal(calls.at(-1).action, 'end');
    }
  );
  await check(
    'Kava can stop casting through the long poll',
    { activate: true, stop: true },
    async ({ page, until, actions }) => {
      assert.deepEqual(await until('end'), {
        action: 'end',
        reason: 'stopped',
        position: 67.25
      });
      assert.deepEqual(actions(), ['init', 'load', 'progress', 'end']);
      assert.equal(await page.evaluate(() => window.castLog.stops), 1);
    }
  );
  for (const [name, options] of [
    ['Unsupported receiver codec', { unplayable: true }],
    ['Server refused load', { failure: 'load', status: 403 }],
    [
      'Public URL refused',
      { clip: { ...clip, url: 'http://203.0.113.4:8000/' + 'c'.repeat(64) } }
    ],
    [
      'Credentials refused',
      { clip: { ...clip, url: clip.url.replace('http://', 'http://user@') } }
    ],
    ['Unexpected query refused', { clip: { ...clip, url: clip.url + '?q' } }],
    [
      'Control secret refused as media token',
      { clip: { ...clip, url: clip.url.replace('b3'.repeat(32), secret) } }
    ]
  ]) {
    await check(
      name + ' never reports a false position',
      { activate: true, ...options },
      async ({ page, until, actions }) => {
        assert.deepEqual(await until('end'), {
          action: 'end',
          reason: 'error'
        });
        assert.deepEqual(actions(), ['init', 'load', 'end']);
        const log = await page.evaluate(() => window.castLog);
        assert.equal(log.stops, 1);
        assert.equal(log.loads.length, options.unplayable ? 1 : 0);
      }
    );
  }
  await check(
    'A closed Kava cannot leave the receiver playing',
    { activate: true, failure: 'progress', status: 410 },
    async ({ page, until }) => {
      assert.equal((await until('end')).reason, 'disconnected');
      assert.equal(await page.evaluate(() => window.castLog.stops), 1);
      await page.getByRole('status').filter({ hasText: /Kava/ }).waitFor();
    }
  );
  await check(
    'No progress or duplicate end after a late load response',
    { activate: true, waitForLoad: true },
    async ({ page, until, actions }) => {
      await page.waitForFunction(() => !!window.releaseLoad);
      await page.evaluate(() =>
        window.dispatchEvent(new PageTransitionEvent('pagehide'))
      );
      assert.deepEqual(await until('end'), {
        action: 'end',
        reason: 'stopped'
      });
      await page.evaluate(() => window.releaseLoad());
      assert.equal(await page.evaluate(() => window.endRequested), true);
      assert.deepEqual(actions(), ['init', 'load', 'end']);
      assert.equal(await page.evaluate(() => window.castLog.stops), 1);
    }
  );
  await check(
    'An unavailable backend cannot expose its raw 500 response',
    { activate: true, failure: 'progress', status: 500 },
    async ({ page, until, actions }) => {
      assert.equal((await until('end')).reason, 'disconnected');
      assert.deepEqual(actions(), ['init', 'load', 'progress', 'end']);
      assert.ok(!(await page.locator('body').innerText()).includes('PRIVATE'));
    }
  );
  await check(
    'When a receiver disappears, a late poll must not report a false normal stop',
    { activate: true, stop: true, disappearBeforeStop: true },
    async ({ page, until }) => {
      await until('progress');
      assert.equal((await until('end')).reason, 'disconnected');
      assert.equal(await page.evaluate(() => window.castLog.stops), 0);
    }
  );
  await check(
    'An initial buffering zero cannot overwrite the PC resume point',
    { activate: true, buffering: true },
    async ({ page, until }) => {
      assert.equal((await until('progress')).position, 67.25);
      await page.evaluate(() =>
        window.dispatchEvent(new PageTransitionEvent('pagehide'))
      );
      const end = await until('end');
      assert.equal(end.reason, 'stopped');
      assert.notEqual(end.position, 0);
      assert.equal(await page.evaluate(() => window.castLog.stops), 1);
    }
  );
  await check(
    'A deliberate seek to zero from the TV is retained after playback starts',
    { activate: true },
    async ({ page, until, button }) => {
      assert.equal((await until('progress')).position, 67.25);
      await page.evaluate(() => window.receiver.restartAndPause());
      await button(/Reprendre/).waitFor();
      await button(/Arrêter/).click();
      assert.equal((await until('end')).position, 0);
    }
  );
  for (const [event, reason, position, stops] of [
    ['FINISHED', 'finished', 330, 1],
    ['ERROR', 'error', 67.25, 1],
    ['disconnect', 'disconnected', 67.25, 0],
    ['replace', 'disconnected', 67.25, 0]
  ]) {
    await check(
      'Receiver event ' + event + ' ends the right session once',
      { activate: true },
      async ({ page, until }) => {
        await until('progress');
        await page.evaluate(
          (event) =>
            event in window.receiver
              ? window.receiver[event]()
              : window.receiver.finish(event),
          event
        );
        assert.deepEqual(await until('end'), {
          action: 'end',
          reason,
          position
        });
        assert.equal(await page.evaluate(() => window.castLog.stops), stops);
      }
    );
  }
  for (const language of [
    'fr',
    'en',
    'es',
    'pt-BR',
    'de',
    'it',
    'id',
    'zh-Hans',
    'ar',
    'tr'
  ]) {
    await check(
      language +
        ' renders a long title and a labelled keyboard action at 320 px',
      {
        language,
        width: 320,
        title: 'T'.repeat(160),
        kind: 'audio',
        cancel: 1,
        clip: { ...clip, mime: 'audio/mpeg' }
      },
      async ({ page, until }) => {
        await page.getByRole('button').first().waitFor();
        assert.equal(await page.locator('html').getAttribute('lang'), language);
        assert.equal(
          await page.locator('html').getAttribute('dir'),
          language === 'ar' ? 'rtl' : 'ltr'
        );
        assert.equal(
          await page.evaluate(() => document.body.scrollWidth <= innerWidth),
          true
        );
        const primary = page.getByRole('button').first();
        assert.ok((await primary.innerText()).trim().length);
        await primary.press('Enter');
        await page.waitForFunction(() => window.castLog.requests === 1);
        await primary.press('Enter');
        await until('progress');
        assert.equal(
          await page.evaluate(() => window.castLog.loads[0].media.contentType),
          'audio/mpeg'
        );
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth
          ),
          true
        );
        assert.ok(await page.getByRole('slider').getAttribute('aria-label'));
        for (const label of await page.getByRole('button').allInnerTexts())
          assert.ok(label.trim());
        await page.getByRole('button').last().click();
        assert.equal((await until('end')).reason, 'stopped');
      }
    );
  }
} finally {
  await browser.close();
}
console.log(cases + ' isolated Google Cast sender scenarios passed.');
