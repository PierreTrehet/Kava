import assert from 'node:assert/strict';

export async function testConsent({
  ctx,
  page,
  worker,
  evaluate,
  shot,
  activateTab,
  until,
  sleep
}) {
  const body =
    '<title>À la demande</title><main></main>' +
    '<iframe src="https://lecteur.example/embed"></iframe>' +
    '<iframe src="https://refus.example/embed"></iframe>';
  await page.route('**/*', (request) => {
    const url = new URL(request.request().url());
    return request.fulfill({
      contentType: 'text/html; charset=utf-8',
      body:
        url.pathname === '/embed'
          ? '<audio controls src="/extrait.mp3"></audio>'
          : url.pathname === '/page'
            ? body
            : ''
    });
  });
  await page.goto('https://source.example/page');
  await evaluate(
    '(' +
      function () {
        window.requests = [];
        chrome.runtime.sendNativeMessage = async (_, msg) => {
          window.requests.push(msg);
          if (msg.action === 'ping')
            return { ok: true, session: 'lecture', mp3Bitrates: [128, 192] };
          return { items: [] };
        };
        window.requested = [];
        chrome.permissions.request = async ({ origins }) => {
          window.requested.push(...origins);
          return false;
        };
      } +
      ')()'
  );
  await activateTab();
  await until(() =>
    evaluate('document.querySelector("#page").textContent === "À la demande"')
  );
  assert.ok(
    await evaluate('!!document.querySelector("#observe:enabled")'),
    'La recherche temporaire doit être proposée sur demande'
  );
  assert.ok(
    await worker.evaluate(() => chrome.contextMenus.onClicked.hasListeners())
  );
  assert.equal(await evaluate('document.querySelectorAll(".row").length'), 0);
  assert.equal(
    await evaluate('document.querySelectorAll("#frames button").length'),
    2
  );
  await evaluate(
    'document.querySelector("#frames button[data-origin=\\"https://refus.example\\"]").click()'
  );
  await until(() => evaluate('window.requested.length === 1'));
  assert.deepEqual(await evaluate('window.requested'), [
    'https://refus.example/*'
  ]);
  await until(() =>
    evaluate(
      'document.querySelector("#capture-note").textContent.includes("refusé")'
    )
  );
  assert.equal(await evaluate('document.querySelectorAll(".row").length'), 0);
  await evaluate(
    'document.querySelector("#frames button[data-origin=\\"https://lecteur.example\\"]").click()'
  );
  await until(() =>
    evaluate(
      '!!document.querySelector(".source[href=\\"https://lecteur.example/extrait.mp3\\"]")'
    )
  );
  assert.ok(
    !(await evaluate(
      '!!document.querySelector(".source[href*=\\"refus.example\\"]")'
    ))
  );
  assert.equal(
    await evaluate(
      'window.requests.filter(r => r.action === "analyze").length'
    ),
    0
  );

  await page.locator('main').evaluate((el) => {
    el.innerHTML = '<meta property="og:video" content="/tard.mp4">';
  });
  await until(() =>
    evaluate('!!document.querySelector(".source[href$=\\"tard.mp4\\"]")')
  );
  const late = (field) =>
    evaluate(
      'document.querySelector(".source[href$=\\"tard.mp4\\"]").closest(".row").querySelector(".' +
        field +
        '").textContent'
    );
  assert.match(await late('via'), /Suggestion/);
  await page.locator('main').evaluate((el) => {
    el.innerHTML =
      '<video controls preload="none" title="Concert du soir" src="/tard.mp4"></video>';
  });
  await evaluate('document.querySelector("#refresh").click()');
  await sleep(550);
  assert.match(await late('via'), /Vidéo 1/);
  assert.doesNotMatch(await late('via'), /Suggestion/);
  assert.equal(await late('title'), 'Concert du soir');
  const resources = (paths) =>
    page.evaluate(async (files) => {
      await Promise.all(
        files.map((file) => fetch(file, { credentials: 'omit' }))
      );
    }, paths);
  await resources(['/avant.m3u8']);
  await evaluate('document.querySelector("#observe").click()');
  await until(() =>
    evaluate(
      'document.querySelector("#observe").getAttribute("aria-pressed") === "true"'
    )
  );
  await resources([
    '/concert/master.m3u8',
    '/concert/720p.m3u8',
    '/concert/360p.m3u8',
    '/concert/interview.m3u8',
    '/concert/stream_2.m3u8',
    '/concert/720p/index.m3u8',
    '/concert/segment-001.mp4',
    '/concert/001.m4s',
    '/concert/001.ts',
    '/film.mpd',
    '/temporaire.mp4?signature=secret'
  ]);
  await until(() =>
    evaluate('!!document.querySelector(".source[href$=\\"film.mpd\\"]")')
  );
  assert.deepEqual(
    await evaluate(
      '[...document.querySelectorAll(".source")].map(a => a.href).sort()'
    ),
    [
      'https://lecteur.example/extrait.mp3',
      'https://source.example/concert/interview.m3u8',
      'https://source.example/concert/master.m3u8',
      'https://source.example/film.mpd',
      'https://source.example/tard.mp4'
    ]
  );
  await shot('observation');
  await evaluate('document.querySelector("#observe").click()');
  await until(() =>
    evaluate(
      'document.querySelector("#observe").getAttribute("aria-pressed") === "false"'
    )
  );
  await resources(['/apres.m3u8']);
  await sleep(1300);
  assert.ok(
    !(await evaluate(
      '!!document.querySelector(".source[href$=\\"apres.m3u8\\"]")'
    ))
  );
  assert.ok(
    !(await evaluate('JSON.stringify(window.requests).includes("secret")'))
  );

  // Chrome routes context menu clicks only after a real user gesture.
  // Exercise the worker's exact handler with the already-open panel.
  await page.locator('main').evaluate((el) => {
    el.insertAdjacentHTML(
      'beforeend',
      '<audio controls src="/musique.mp3"></audio><a href="/cours">Cours sans extension</a>'
    );
  });
  async function contextMenu(info) {
    return worker.evaluate(async (point) => {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true
      });
      const open = chrome.sidePanel.open;
      chrome.sidePanel.open = async () => {};
      try {
        await activate(tab, point);
      } finally {
        chrome.sidePanel.open = open;
      }
    }, info);
  }
  await contextMenu({
    mediaType: 'audio',
    srcUrl: 'https://source.example/musique.mp3'
  });
  await until(() =>
    evaluate('document.querySelector(".source")?.href.endsWith("/musique.mp3")')
  );
  assert.match(
    await evaluate('document.querySelector(".row").textContent'),
    /Clic droit/
  );
  await contextMenu({ linkUrl: 'https://source.example/cours' });
  await until(() =>
    evaluate('document.querySelector(".source")?.href.endsWith("/cours")')
  );
  assert.doesNotMatch(
    await worker.evaluate(async () =>
      JSON.stringify(await chrome.storage.session.get(null))
    ),
    /musique|cours|secret/
  );

  await evaluate('document.querySelector("#observe").click()');
  await until(() =>
    evaluate(
      'document.querySelector("#observe").getAttribute("aria-pressed") === "true"'
    )
  );
  const other = await ctx.newPage();
  try {
    await other.route('**/*', (request) =>
      request.fulfill({
        contentType: 'text/html',
        body: '<video controls src="/autre-onglet.mp4"></video>'
      })
    );
    await other.goto('https://source.example/seconde');
    await other.bringToFront();
    await until(() =>
      evaluate(
        'document.querySelector("#observe").getAttribute("aria-pressed") === "false"'
      )
    );
    await resources(['/arriere-plan.m3u8']);
    await sleep(1300);
    assert.ok(
      !(await evaluate(
        '!!document.querySelector(".source[href*=\\"autre-onglet\\"],.source[href*=\\"arriere-plan\\"]")'
      ))
    );
  } finally {
    await other.close();
  }
  await page.bringToFront();
  await activateTab();
  await until(() => evaluate('!!document.querySelector("#observe:enabled")'));
  await evaluate('document.querySelector("#observe").click()');
  await until(() =>
    evaluate(
      'document.querySelector("#observe").getAttribute("aria-pressed") === "true"'
    )
  );
  await page.evaluate(() => history.pushState(null, '', '/suivante'));
  await until(() =>
    evaluate(
      'document.querySelector("#observe").getAttribute("aria-pressed") === "false"'
    )
  );
  assert.ok(
    !(await evaluate(
      '!!document.querySelector(".source[href$=\\"arriere-plan.m3u8\\"]")'
    ))
  );
  console.log(
    'Chrome · Accès par domaine, refus, média tardif, observation limitée, arrêt manuel, changement de page et d’onglet vérifiés.'
  );
}
