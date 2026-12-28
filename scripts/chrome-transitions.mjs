// Exercise real MV3 tab events, the side panel and worker. Only the Windows
// replies and the result of a browser permission prompt are simulated.
import assert from 'node:assert/strict';

export async function testTransitions({
  page,
  worker,
  reopen,
  evaluate,
  activateTab,
  until,
  changeSelect,
  sleep,
  shot
}) {
  const click = (selector) =>
    evaluate(
      'document.querySelector(' + JSON.stringify(selector) + ').click()'
    );
  const eventually = (script) => until(() => evaluate(script), 6000);
  const events = [];
  const check = (test, name) => {
    events.push([test, name]);
    console.log(test ? 'PASS' : 'FAIL', name);
  };
  await page.route('**/*', (route) => {
    const pathname = new URL(route.request().url()).pathname;
    return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body:
        pathname === '/after'
          ? '<title>Autre page</title><a href="https://www.youtube.com/watch?v=B1234567890">Autre lien</a>'
          : pathname === '/page'
            ? '<title>Extraits</title><video title="Premier" controls src="/a.mp4"></video><video title="Suivant" controls src="/b.mp4"></video><iframe src="https://cadre.example/test"></iframe>'
            : ''
    });
  });
  await page.goto('https://media.example/page');
  await evaluate(
    '(' +
      function () {
        window.sent = [];
        window.permitted = true;
        window.requested = [];
        chrome.permissions.contains = async () => window.permitted;
        chrome.permissions.request = async ({ origins }) => {
          window.requested.push(...origins);
          return false;
        };
        chrome.runtime.sendNativeMessage = async (_, msg) => {
          window.sent.push(msg);
          switch (msg.action) {
            case 'ping':
              return {
                ok: true,
                protocol: 2,
                session: 'test',
                version: '0.5.0',
                panel: chrome.runtime.getManifest().version,
                mp3Bitrates: [128, 192, 320]
              };
            case 'hello':
              return { ok: true, compatible: true };
            case 'settings':
              return { ok: true, folders: [], profiles: [], playlists: [] };
            case 'analyze':
              return {
                items: [
                  {
                    title: 'Extrait',
                    video: true,
                    audio: true,
                    heights: [360, 720],
                    copies: { video: !!window.switching?.copy, audio: false },
                    languages: ['fr', 'es'],
                    ticket: 'file-A',
                    identity: 'A'
                  }
                ]
              };
            case 'receipt':
              return {
                ok: true,
                pending: 0,
                duplicates: 0,
                finished: 1,
                retry: 0,
                verified: [{ index: 0, file: { height: 360, audio: true } }]
              };
            case 'mobilestatus':
              return { ok: true, state: 'waiting' };
            case 'save':
              return { results: ['saved'] };
            case 'mobile':
            case 'queue':
            case 'savepage':
              if (window.switching) {
                const { copy, duplicate } = window.switching;
                if (msg.action === 'queue')
                  return duplicate
                    ? { results: ['duplicate'] }
                    : { results: ['queued'], receipt: 'queue-' + copy };
                return { results: ['saved'], mobile: 'mobile-' + copy };
              }
              await new Promise((done) => (window.releaseSend = done));
              if (msg.action === 'queue')
                return { results: ['queued'], receipt: 'batch-new' };
              return {
                ok: true,
                results: ['saved'],
                mobile: msg.action === 'savepage' ? 'page-new' : 'mobile-new'
              };
            default:
              return { ok: true };
          }
        };
      } +
      ')()'
  );
  const ready = () =>
    eventually(
      'document.getElementById("connection").dataset.state==="online"&&!!document.querySelector(".row .retry")&&!document.querySelector("#refresh").disabled'
    );
  await activateTab();
  await ready();
  await eventually('!!document.querySelector("#frames button")');
  await evaluate(
    'window.permitted=false;document.querySelector("#capture").open=true'
  );
  await click('#frames button');
  await eventually('!document.querySelector("#frames button").disabled');
  check(
    await evaluate('window.requested.includes("https://cadre.example/*")'),
    'recheck an external frame permission removed in another window'
  );
  const chooseOne = async () => {
    await click('.row .retry');
    await eventually('!!document.querySelector(".row input:enabled")');
    await click('.row input:enabled');
    await eventually('!!document.querySelector("#download:enabled")');
  };
  await chooseOne();
  await page
    .locator('video')
    .first()
    .evaluate((v) => {
      v.src = '/replacement.mp4';
      v.title = 'Nouveau';
      v.load();
    });
  await page.waitForFunction(() =>
    document.querySelector('video').currentSrc.endsWith('replacement.mp4')
  );
  await click('#refresh');
  await eventually(
    '!!document.querySelector("a.source[href$=\'replacement.mp4\']")'
  );
  const previous = await evaluate(
    '(' +
      function () {
        const old = document
          .querySelector('a.source[href$="/a.mp4"]')
          ?.closest('.row');
        return {
          label: old?.querySelector('.via')?.textContent,
          checked: old?.querySelector('input')?.checked
        };
      } +
      ')()'
  );
  check(
    !previous.checked && !/Source active|En lecture/.test(previous.label || ''),
    'a new clip in the same player drops the stale choice and active label'
  );
  check(
    await evaluate(
      `document.querySelector('#info').textContent.includes('2 à analyser')&&document.querySelector('#walk').title==='Parcourir la page'`
    ),
    'a generic page distinguishes unverified sources from absence of media'
  );
  check(
    await evaluate(
      `document.querySelector('#list .row .via').textContent.includes('Vidéo 1')`
    ),
    'a player replacement keeps the original order of numbered players'
  );
  await shot('modern-replaced-source');
  for (const scenario of [
    { copy: false, label: 'no initial copy' },
    { copy: true, label: 'existing copy' },
    { copy: true, duplicate: true, label: 'PC duplicate' }
  ]) {
    await page.reload();
    await evaluate(
      'window.switching=' + JSON.stringify(scenario) + ';window.sent=[]'
    );
    await activateTab();
    await ready();
    await chooseOne();
    const row = '.row[data-state="ready"] ';
    const checked = () =>
      evaluate(
        'document.querySelector(' + JSON.stringify(row + 'input') + ').checked'
      );
    const enabled = () =>
      evaluate(
        '!document.querySelector(' +
          JSON.stringify(row + 'input') +
          ').disabled'
      );
    const sendable = () =>
      evaluate('!document.querySelector("#download").disabled');
    const last = (action) =>
      evaluate('window.sent.filter(s=>s.action==="' + action + '").at(-1)');
    const change = (mode) => changeSelect(evaluate, '#intent', mode);
    await changeSelect(evaluate, row + '.quality', '360');
    await changeSelect(evaluate, row + '.language', 'es');
    if (scenario.copy && !scenario.duplicate) await click(row + '.another');
    await click('#download');
    await eventually(
      'document.querySelector(".row .status")?.textContent.includes("' +
        (scenario.duplicate ? 'Déjà dans Kava' : 'Fichier vérifié') +
        '")'
    );
    check(
      !(await enabled()) && !(await checked()) && !(await sendable()),
      scenario.label + ': PC queue is protected against accidental resubmission'
    );
    await changeSelect(evaluate, row + '.format', 'audio');
    check(
      (await enabled()) &&
        !(await checked()) &&
        (await evaluate('document.querySelector(".row .copy-actions").hidden')),
      scenario.label + ': a queued video is not an existing audio file'
    );
    await click(row + 'input');
    await changeSelect(evaluate, row + '.format', 'video');
    check(
      !(await checked()) && !(await enabled()) && !(await sendable()),
      scenario.label + ': switching back to video clears the audio selection'
    );
    await change('mobile');
    const beforeRefresh =
      (await enabled()) && !(await checked()) && !(await sendable());
    const hello = await evaluate(
      'window.sent.filter(r=>r.action==="hello").length'
    );
    await click('#refresh');
    await eventually(
      'window.sent.filter(r=>r.action==="hello").length>' +
        hello +
        '&&!document.querySelector("#intent").disabled'
    );
    const canChoose =
      (await enabled()) && !(await checked()) && !(await sendable());
    check(
      beforeRefresh && canChoose,
      scenario.label +
        ': mobile has a fresh unchecked choice before and after refresh'
    );
    if (!canChoose) continue;
    await click(row + 'input');
    check(
      await sendable(),
      scenario.label + ': mobile send requires an explicit check'
    );
    await click('#download');
    await eventually(
      'window.sent.some(s=>s.action==="mobile")&&!document.querySelector("#intent").disabled'
    );
    assert.deepEqual(await last('mobile'), {
      action: 'mobile',
      items: [{ ticket: 'file-A', target: 'video' }]
    });
    await change('save');
    check(
      (await enabled()) && !(await checked()) && !(await sendable()),
      scenario.label + ': saving a link is independent of both deliveries'
    );
    await click(row + 'input');
    await click('#download');
    await eventually(
      'window.sent.some(s=>s.action==="save")&&!document.querySelector("#intent").disabled'
    );
    assert.deepEqual(await last('save'), {
      action: 'save',
      items: [{ ticket: 'file-A', target: 'video' }]
    });
    await change('queue');
    const alternate = await evaluate(
      '!!document.querySelector(".row .another")?.getClientRects().length'
    );
    check(
      alternate &&
        !(await enabled()) &&
        !(await checked()) &&
        !(await sendable()),
      scenario.label +
        ': back to PC only an explicit alternate copy permits the same target'
    );
    if (!alternate) continue;
    await click(row + '.another');
    check(
      (await enabled()) &&
        (await checked()) &&
        (await sendable()) &&
        (await evaluate(
          'document.querySelector(".row .quality:enabled")?.value==="360"&&document.querySelector(".row .language:enabled")?.value==="es"'
        )),
      scenario.label +
        ': the alternate retains the selected quality and language'
    );
    await changeSelect(evaluate, row + '.quality', '720');
    await change('mobile');
    check(
      (await enabled()) && !(await checked()) && !(await sendable()),
      scenario.label + ': another version never preselects a mobile delivery'
    );
    await change('queue');
    await click(row + '.another');
    await click('#download');
    await eventually(
      'window.sent.filter(r=>r.action==="queue").length===2&&!document.querySelector("#intent").disabled'
    );
    const again = await last('queue');
    assert.deepEqual(again.items, [
      {
        ticket: 'file-A',
        target: 'video',
        quality: 720,
        language: 'es',
        another: true
      }
    ]);
  }
  await evaluate('window.switching=null');
  for (const mode of ['mobile', 'queue', 'savepage']) {
    await page.reload();
    await activateTab();
    await ready();
    await evaluate('window.releaseSend=null');
    if (mode === 'savepage') await click('#mobile-page');
    else {
      await changeSelect(evaluate, '#intent', mode);
      await chooseOne();
      await click('#download');
    }
    await eventually('!!window.releaseSend');
    const before = await evaluate(
      'window.sent.filter(s=>s.action==="hello").length'
    );
    await activateTab();
    await eventually(
      'window.sent.filter(s=>s.action==="hello").length>' + before
    );
    await evaluate('window.releaseSend()');
    await ready();
    await sleep(170);
    const kind = mode === 'queue' ? 'receipt' : 'mobilestatus';
    const receipt =
      (mode === 'savepage' ? 'page' : mode === 'queue' ? 'batch' : mode) +
      '-new';
    const history = await worker.evaluate(async () =>
      Object.entries(await chrome.storage.session.get(null))
        .filter(([key]) => key.startsWith('receipts-'))
        .flatMap(([, rows]) => rows)
    );
    const registered = history.some((r) => r.id === receipt && r.count === 1);
    const polled = await evaluate(
      'window.sent.some(m=>m.action==="' + kind + '"&&m.id==="' + receipt + '")'
    );
    const control = mode === 'queue' ? '#transfers' : '#revoke';
    check(
      registered &&
        polled &&
        (await evaluate('!document.querySelector("' + control + '").hidden')),
      'keep ' + mode + ' receipt and controls when reopened during submission'
    );
    check(
      !(await evaluate('!!document.querySelector(".row input:checked")')),
      'no choices copied from the previous activation'
    );
  }
  // Delay injection until the same tab has navigated. No request for the new
  // page (even if it contains an auto-detectable link) can leave the panel.
  await evaluate(
    '(' +
      function () {
        const execute = chrome.scripting.executeScript.bind(chrome.scripting);
        chrome.scripting.executeScript = async (request) => {
          if (!request.target.allFrames && !window.releaseScan)
            await new Promise((resolve) => (window.releaseScan = resolve));
          return execute(request);
        };
      } +
      ')()'
  );
  await activateTab();
  await eventually('!!window.releaseScan');
  await page.goto('https://media.example/after');
  await evaluate('window.releaseScan()');
  await sleep(390);
  check(
    await evaluate(
      '!document.querySelector(".row")&&!window.sent.some(r=>r.url?.includes("B1234567890"))&&document.getElementById("observe").disabled'
    ),
    'a navigation before the first scan never analyzes the next page'
  );
  assert.deepEqual(
    events.filter(([ok]) => !ok).map(([, name]) => name),
    []
  );
  // Close the real panel while the worker holds a pending PC reply. A fresh
  // activation must recover its revoke button with no second submission.
  await page.goto('https://media.example/page');
  await activateTab();
  await ready();
  const windowId = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true
    });
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    globalThis.calls = 0;
    chrome.runtime.sendMessage = (message) => {
      if (message?.kind !== 'kava-test-transport') return send(message);
      globalThis.calls++;
      return new Promise(
        (reply) =>
          (globalThis.answerAfterClose = () =>
            reply({ ok: true, mobile: 'after-close' }))
      );
    };
    return tab.windowId;
  });
  await click('#mobile-page');
  await until(() => worker.evaluate(() => !!globalThis.answerAfterClose));
  await worker.evaluate(
    (windowId) => chrome.sidePanel.close({ windowId }),
    windowId
  );
  // Make sure the panel really went away before answering the pending transfer.
  await until(() =>
    worker.evaluate(
      async () =>
        (await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] }))
          .length === 0
    )
  );
  await worker.evaluate(() => globalThis.answerAfterClose());
  await until(() =>
    worker.evaluate(async (id) => {
      const key = 'receipts-' + id;
      return (
        (await chrome.storage.session.get(key))[key]?.[0]?.id === 'after-close'
      );
    }, windowId)
  );
  const fresh = await reopen();
  await fresh.evaluate(
    '(' +
      function () {
        chrome.runtime.sendNativeMessage = async (_, msg) => {
          if (msg.action === 'ping')
            return {
              ok: true,
              protocol: 2,
              session: 'test',
              version: '0.5.0',
              panel: chrome.runtime.getManifest().version,
              mp3Bitrates: [128, 192, 320]
            };
          if (msg.action === 'hello') return { ok: true, compatible: true };
          if (msg.action === 'mobilestatus')
            return { ok: true, state: 'waiting' };
          if (msg.action === 'revoke') window.revoked = msg.id;
          return { ok: true, profiles: [], folders: [], playlists: [] };
        };
        document.getElementById('retry').click();
      } +
      ')()'
  );
  await until(() =>
    fresh.evaluate(
      'document.querySelector("#history").value==="after-close"&&!document.querySelector("#revoke").hidden'
    )
  );
  await fresh.evaluate('document.getElementById("revoke").click()');
  await until(() =>
    fresh.evaluate(
      'window.revoked==="after-close"&&document.querySelector("#revoke").hidden'
    )
  );
  assert.equal(await worker.evaluate(() => globalThis.calls), 1);
  console.log(
    'PASS delayed mobile receipt survives actual Chrome side panel closure, revocation without resubmission'
  );
}
