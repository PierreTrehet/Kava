// Drives the real MV3 side panel against a synthetic PC. Only public test
// origins are used. No private desktop process is contacted.
import assert from 'node:assert/strict';

export function fakeDesktop() {
  window.requests = [];
  window.mode = 'normal';
  window.desktop = chrome.runtime.getManifest().version;
  window.phone = 'waiting';
  window.nextBatch = 0;
  window.track = (n, part = 1) => ({
    ticket: 'media' + n + '-' + part,
    identity: 'stable' + n + '-' + part,
    artist: 'Studio ' + n,
    title: 'Séquence ' + n + (part === 1 ? ' · Matin' : ' · Soir'),
    duration: n === 1000 ? 45 : 150,
    part,
    video: true,
    audio: n !== 1002,
    originalAudio: part === 2,
    heights: part === 1 ? [360] : [1080, 720],
    sizes: { 360: 3300000, 720: 5200000 },
    languages: n === 1000 ? ['fr', 'es', 'pt-BR', 'und', 'x-custom'] : [],
    stream: n === 1000 ? 'hls' : 'direct',
    copies: { video: n === 1001, audio: false }
  });
  chrome.runtime.sendNativeMessage = async (_name, message) => {
    window.requests.push(message);
    const { action, url, items } = message;
    switch (action) {
      case 'ping':
        return {
          ok: true,
          protocol: 2,
          qualityDetails: true,
          version: '0.5.1',
          panel: window.desktop,
          session: 'modern',
          mp3Bitrates: [96, 192, 256, 320],
          canShow: true,
          instagramCollections: true
        };
      case 'hello':
        return { ok: true, compatible: window.desktop === message.version };
      case 'versions':
        return {
          app: '0.5.1',
          supported: window.desktop,
          ytDlp: '2026.12.15',
          ffmpeg: '8.0',
          ffprobe: '8.0'
        };
      case 'settings':
        return {
          ok: true,
          profiles: [
            {
              id: 'native',
              name: 'Audio sans conversion',
              kind: 'audio',
              format: 'original',
              fallback: 'lower'
            },
            {
              id: 'light',
              name: 'Voyage léger',
              kind: 'video',
              format: 'mp4',
              height: 720,
              playlist: 'trips',
              folder: 'video',
              fallback: 'lower'
            },
            {
              id: 'strict',
              name: 'Grand écran',
              kind: 'video',
              format: 'mp4',
              height: 1080,
              playlist: 'trips',
              folder: 'video',
              fallback: 'strict'
            },
            {
              id: 'record',
              name: 'Écoute',
              kind: 'audio',
              format: 'flac',
              folder: 'audio',
              fallback: 'lower'
            }
          ],
          folders: [
            { id: 'video', name: 'Films', kind: 'video' },
            { id: 'audio', name: 'Musique', kind: 'audio' }
          ],
          playlists: [{ id: 'trips', name: 'Voyages' }]
        };
      case 'analyze': {
        if (url === 'https://atelier.example/lumiere.mp4')
          return {
            items: [
              {
                ...window.track(301),
                title: 'Filmer en lumière naturelle',
                artist: 'Atelier photo',
                duration: 754,
                part: undefined,
                thumbnail: 'https://pbs.twimg.com/media/1-1.jpg',
                heights: [1080, 720, 360],
                sizes: { 1080: 94600000, 720: 52000000 }
              }
            ]
          };
        if (url === 'https://atelier.example/entretien.mp3')
          return {
            items: [
              {
                ...window.track(302),
                title: 'Le regard du photographe',
                artist: 'Entretien',
                duration: 382,
                video: false,
                part: undefined,
                heights: []
              }
            ]
          };
        if (url === 'https://atelier.example/stable' && message.players === 0)
          return { items: [window.track(201, 1), window.track(201, 2)] };
        if (url.includes('/stories/')) {
          if (window.mode === 'login') return { error: 'instagram' };
          const story = (n, part) => ({
            ...window.track(n),
            part,
            ticket: 'story' + n + '-' + part,
            identity: 'stable' + n
          });
          return {
            items:
              window.mode === 'back'
                ? [story(40, 1), story(30, 2)]
                : [story(30, 1), story(20, 2)]
          };
        }
        const n = Number(url.split('/').at(-1));
        if (n === 1118) return { error: 'unknown' };
        if (url.includes('protected')) return { error: 'protected' };
        if (url.includes('direct')) return { error: 'live' };
        if (!n) return { error: 'ambiguous' };
        return {
          items:
            n === 1000
              ? [window.track(n, 1), window.track(n, 2)]
              : [window.track(n)]
        };
      }
      case 'save':
        return { results: items.map(() => 'saved') };
      case 'queue':
        return window.mode === 'full'
          ? { error: 'space' }
          : {
              results: items.map(() => 'queued'),
              receipt: 'batch' + ++window.nextBatch
            };
      case 'receipt':
        return {
          id: message.id,
          finished: 1,
          pending: 1,
          retry: 0,
          duplicates: 0,
          total: 2,
          verified: [
            { index: 0, file: { height: 360, audio: true, bytes: 1200000 } }
          ]
        };
      case 'mobile':
        return {
          results: items.map(() => 'saved'),
          mobile: 'mobile1',
          state: 'waiting'
        };
      case 'mobilestatus':
        return {
          ok: true,
          state: window.phone,
          confirmed: window.confirmed,
          total: 3
        };
      case 'revoke':
        window.phone = 'revoked';
        return { ok: true, state: window.phone };
      case 'audition':
        return { clip: null };
      case 'instagram':
        window.mode = 'back';
        return { ok: true };
      case 'play':
      case 'classify':
      case 'transfers':
      case 'show':
        return { ok: true };
      case 'savepage':
        if (!message.mobile) return { ok: true };
        window.phone = 'waiting';
        return { ok: true, mobile: 'mobilepage' };
      default:
        throw Error('Unexpected action ' + action);
    }
  };
}

export async function testWorkflows({
  page,
  evaluate,
  shot,
  resize,
  activateTab,
  until,
  sleep,
  changeSelect,
  press
}) {
  console.log('Panneau 1.2 · connexion et sélection');
  const q = (s) => 'document.querySelector(' + JSON.stringify(s) + ')';
  const click = (s) => evaluate(q(s) + '.click()');
  const change = (s, v) => changeSelect(evaluate, s, v);
  const input = (s, v) =>
    evaluate(
      '(()=>{const el=' +
        q(s) +
        ';el.value=' +
        JSON.stringify(v) +
        ';el.dispatchEvent(new Event("input",{bubbles:true}))})()'
    );
  const waitFor = (expression) => until(() => evaluate(expression));
  const get = (s) => evaluate(q(s) + '.textContent');
  const last = (name) =>
    evaluate(
      'window.requests.findLast(r=>r.action===' +
        JSON.stringify(name) +
        ') || null'
    );
  const count = (s) =>
    evaluate('document.querySelectorAll(' + JSON.stringify(s) + ').length');
  const data = (name) =>
    evaluate(
      'window.requests.filter(r=>r.action===' +
        JSON.stringify(name) +
        ').length'
    );
  const visible = () => count('.row:not([hidden]) .format');
  const fit = async (width, height = 770) => {
    await resize(width, height);
    assert.ok(
      await evaluate(
        '[document.body, document.querySelector("main"), ...document.querySelectorAll("dialog[open]")].every(el=>el.scrollWidth<=el.clientWidth+1)'
      ),
      width + 'px'
    );
  };
  await evaluate('(' + fakeDesktop + ')()');
  await page.route('**/*', (r) =>
    r.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<title>Carnet</title>'
    })
  );
  // Keep an unsent mixed selection while comparing the three destinations.
  await page.goto('https://atelier.example/cours');
  await page.setContent(
    '<title>Cours de photographie</title><video controls preload="none" src="/lumiere.mp4"></video><audio controls preload="none" src="/entretien.mp3"></audio>'
  );
  await activateTab();
  await waitFor(
    'document.querySelector("#page").title==="Cours de photographie"&&document.querySelector("#manual:enabled")&&document.querySelectorAll(".row[data-state=manual]").length===2'
  );
  await click('#manual');
  await waitFor('document.querySelectorAll(".row .format").length===2');
  await fit(444, 820);
  await click('#all');
  await change('.post:first-child .quality', '1080');
  await change('.post:nth-child(2) .quality', '192');
  for (const mode of ['queue', 'save', 'mobile']) {
    await change('#intent', mode);
    assert.equal(await count('.row input:checked'), 2);
    assert.equal(await count('#download:enabled'), 1);
    assert.equal(await count('.row .quality:enabled'), 2);
    await shot('choix-' + mode);
  }
  assert.ok(
    (await data('mobile')) + (await data('save')) + (await data('queue')) === 0
  );
  await evaluate('window.requests=[]');
  await page.goto('https://x.com/guide/status/1000');
  await page.setContent(
    '<title>Fil de voyage</title><main>' +
      Array.from(
        { length: 119 },
        (_, i) =>
          '<article><a href="/' +
          (i % 2 ? 'voyage' : 'guide') +
          '/status/' +
          (1000 + i) +
          '"><time>jour ' +
          i +
          '</time></a><video></video></article>'
      ).join('') +
      '<button aria-expanded="false">Afficher les réponses</button></main><aside><article><a href="/guide/status/1119"><time>À découvrir</time></a><video></video></article></aside>'
  );
  await activateTab();
  await waitFor('document.querySelectorAll(".post").length===120');
  assert.ok(await count('#scope'), 'choix de la portée du fil');
  await waitFor('document.querySelectorAll(".row .format").length===119');
  assert.deepEqual(await last('hello'), { action: 'hello', version: '1.2.1' });
  assert.equal(
    await evaluate('document.querySelector("#scope").value'),
    'thread'
  );
  assert.equal(await page.evaluate(() => scrollY), 0);
  assert.match(await get('#origin'), /repliée/);
  assert.equal(await visible(), 119);
  await change('#scope', 'post');
  assert.equal(await visible(), 2);
  await change('#scope', 'author');
  assert.equal(await visible(), 60);
  await change('#scope', 'all');
  assert.match(await get('.post:last-child'), /Suggestion/);
  await change('#filter', 'unavailable');
  assert.match(await get('.row:not([hidden])'), /incertain/);
  await change('#filter', 'short');
  assert.equal(await visible(), 2);
  await evaluate('document.querySelector("#all").focus()');
  await press(' ', 'Space', 32);
  assert.equal(await count('.row input:checked'), 2);
  await press('Tab', 'Tab', 9);
  assert.equal(await evaluate('document.activeElement.id'), 'format');
  await change('.post .row:nth-of-type(2) .quality', '720');
  await input('#search', 'sequence 1000 matin');
  assert.equal(await visible(), 1);
  assert.match(await get('#count'), /2 sélectionnés dont 1 masqué/);
  assert.ok(
    await count('#recap-open'),
    'Ouvrir la liste des exceptions et retrouver un choix masqué'
  );
  await click('#recap-open');
  assert.equal(await count('#recap-list button'), 2);
  assert.match(await get('#recap-list'), /Masqué/);
  await click('#recap-list button[data-hidden=true]');
  assert.equal(await visible(), 119);
  assert.ok(
    await evaluate(
      'document.activeElement.closest(".row").textContent.includes("Soir")'
    )
  );
  await change('#scope', 'all');
  await change('#filter', 'short');
  await input('#search', 'sequence 1000 matin');
  await change('#quality', '360');
  await input('#search', '');
  assert.equal(
    await evaluate(q('.post .row:nth-of-type(2) .quality') + '.value'),
    '720'
  );
  await change('#filter', 'checked');
  assert.equal(await visible(), 2);
  await change('#filter', 'all');
  await click('#all');
  assert.equal(await count('.row input:checked'), 50);
  await click('#all');
  assert.equal(await count('.row input:checked'), 0);
  await change('#scope', 'post');
  await click('#all');
  assert.equal(await data('settings'), 0);
  assert.equal(await data('audition'), 0);
  await click('.row .audition');
  await waitFor('window.requests.some(r=>r.action==="audition")');
  assert.equal(await count('.row input:checked'), 2);
  assert.match(await get('.row'), /Aperçu indisponible/);
  assert.ok(!(await last('queue')));
  await fit(320);
  assert.equal(await get('#download span'), 'Envoyer dans Kava');
  assert.equal(await get('#download strong'), '2');
  const actionIcon = () =>
    evaluate(q('#download use') + '.getAttribute("href")');
  assert.equal(await actionIcon(), 'assets/icons.svg#download');
  assert.match(await get('#count'), /2/);
  assert.equal(
    await count('#selection-status[role=status][aria-atomic=true]'),
    1
  );
  await shot('modern-320');

  console.log('Panneau 1.2 · profils, destination, formats, doublons');
  await click('#options');
  await waitFor('document.querySelector("#profile").options.length===5');
  await change('#profile', 'native');
  await click('#apply');
  assert.ok(await evaluate(q('#download') + '.disabled'));
  assert.match(await get('.row .choice'), /Profil incompatible/);
  assert.match(
    await get('.post .row:nth-of-type(2) .choice'),
    /Audio d’origine/
  );
  await click('.row input[type=checkbox]');
  assert.ok(!(await evaluate(q('#download') + '.disabled')));
  await click('.row input[type=checkbox]');
  await click('#options');
  await change('#profile', 'record');
  await click('#apply');
  assert.equal(
    await evaluate(q('.row .format') + '.selectedOptions[0].textContent'),
    'FLAC'
  );
  assert.ok(await evaluate(q('.row .quality') + '.disabled'));
  assert.ok(
    await evaluate(q('#quality') + '.disabled'),
    'Une sortie FLAC ne propose pas de débit MP3'
  );
  await click('#options');
  await change('#profile', 'strict');
  await click('#cancel');
  assert.equal(
    await evaluate(q('.row .format') + '.selectedOptions[0].textContent'),
    'FLAC'
  );
  await click('#options');
  await change('#profile', 'strict');
  await fit(320);
  await shot('profile-320');
  await click('#apply');
  assert.ok(await evaluate(q('#download') + '.disabled'));
  assert.match(await get('.row .choice'), /1080p/);
  await click('#options');
  await change('#profile', 'light');
  await click('#apply');
  assert.ok(!(await evaluate(q('#download') + '.disabled')));
  assert.match(await get('.row .choice'), /Cible 720p · source 360p/);
  assert.match(await get('#count'), /1 exception/);
  assert.match(await get('#count'), /Mo/);
  assert.ok(!(await last('queue')));
  await change('.row .language', 'es');
  assert.equal(await get('.row .language option:checked'), 'Espagnol (es)');
  assert.equal(
    await get('.row .language option[value="x-custom"]'),
    'x-custom'
  );
  assert.match(
    await get('.row .language option[value="pt-BR"]'),
    /Brésil.*pt-BR/
  );
  await change('.post .row:nth-of-type(2) .format', 'audio');
  await change('.post .row:nth-of-type(2) .quality', '192');
  assert.match(await get('#count'), /Qualités mixtes/);
  await click('#options');
  await change('#folder-audio', 'audio');
  await click('#apply');
  assert.match(await get('#destination'), /Films/);
  assert.match(await get('#destination'), /Musique/);
  assert.equal(
    await evaluate(q('#quality') + '.value'),
    '720',
    'La cible reste lisible malgré le repli.'
  );
  await fit(320, 568);
  await shot('modern-small');
  await evaluate(
    'document.body.style.zoom="1.25";document.body.style.height="80dvh"'
  );
  await fit(320, 720);
  await shot('modern-larger-text');
  assert.ok(
    await evaluate(
      'document.querySelector("#download").getBoundingClientRect().bottom<=innerHeight'
    ),
    await evaluate(
      'JSON.stringify([...document.body.children].map(c=>[c.tagName,c.getBoundingClientRect().height]))'
    )
  );
  await evaluate('document.body.style.zoom="";document.body.style.height=""');
  await fit(420, 820);
  await shot('modern-mixed');
  await click('#recap-open');
  await shot('modern-exceptions');
  assert.match(await get('#recap-list'), /Espagnol \(es\)/);
  await press('Escape', 'Escape', 27);
  assert.ok(await evaluate('!document.querySelector("#recap").open'));
  await evaluate('window.mode="full"');
  await click('#download');
  await waitFor(
    'document.querySelector("#receipt").textContent.includes("Espace insuffisant")'
  );
  assert.equal(await count('.row input:checked'), 2);
  await evaluate('window.mode="normal"');
  await click('#download');
  await waitFor('window.requests.some(r=>r.action==="receipt")');
  assert.deepEqual(await last('queue'), {
    action: 'queue',
    items: [
      {
        ticket: 'media1000-1',
        target: 'video',
        quality: 360,
        preference: 720,
        manual: true,
        format: 'mp4',
        language: 'es'
      },
      { ticket: 'media1000-2', target: 'audio', quality: 192, manual: true }
    ],
    destination: { video: 'video', audio: 'audio', playlist: 'trips' }
  });
  assert.match(await get('#tracking'), /1 terminé/);
  assert.match(await get('#tracking'), /1 en attente/);
  assert.match(await get('.row'), /Fichier vérifié.*360p/);
  await click('#transfers');
  assert.deepEqual(await last('transfers'), {
    action: 'transfers',
    id: 'batch1'
  });
  await change('#scope', 'all');
  await input('#search', 'Sequence 1001');
  await click('.row:not([hidden]) .play-copy');
  assert.deepEqual(await last('play'), {
    action: 'play',
    ticket: 'media1001-1',
    target: 'video'
  });
  await click('.row:not([hidden]) .classify');
  assert.deepEqual(await last('classify'), {
    action: 'classify',
    ticket: 'media1001-1',
    target: 'video',
    playlist: 'trips'
  });
  await click('.row:not([hidden]) .another');
  await click('#download');
  await waitFor('window.nextBatch===2');
  assert.equal((await last('queue')).items[0].another, true);
  assert.equal(await count('#history option'), 2);
  await change('#history', 'batch1');
  await click('#transfers');
  assert.equal((await last('transfers')).id, 'batch1');
  console.log('Panneau 1.2 · bibliothèque, téléphone, diagnostic');
  await input('#search', 'Sequence 1002');
  await change('#intent', 'save');
  await click('#all');
  assert.equal(await get('#download span'), 'Envoyer dans Kava');
  assert.equal(
    await evaluate(q('#download') + '.title'),
    'Ajouter à la bibliothèque'
  );
  assert.match(await get('#destination'), /aucun téléchargement/);
  assert.equal(await actionIcon(), 'assets/icons.svg#bookmark');
  assert.equal(await get('#destinations'), 'Playlist');
  assert.equal(await get('#receipt'), '');
  await shot('modern-link');
  await click('#destinations');
  await waitFor('!document.querySelector("#prefs").disabled');
  assert.equal(await evaluate(q('#playlist') + '.value'), 'trips');
  assert.equal(
    await evaluate(q('#folder-video') + '.getClientRects().length'),
    0
  );
  assert.equal(await evaluate(q('#profile') + '.getClientRects().length'), 0);
  assert.equal(await evaluate(q('#playlist') + '.getClientRects().length'), 1);
  await shot('modern-playlist');
  await click('#apply');
  assert.equal(await data('save'), 0);
  await change('#intent', 'queue');
  assert.equal(await actionIcon(), 'assets/icons.svg#download');
  assert.match(await get('#destination'), /Films/);
  await change('#intent', 'save');
  await click('#download');
  await waitFor('window.requests.some(r=>r.action==="save")');
  assert.deepEqual(await last('save'), {
    action: 'save',
    playlist: 'trips',
    items: [{ ticket: 'media1002-1', target: 'video' }]
  });
  assert.equal(await data('queue'), 3);
  await input('#search', 'Sequence 1003');
  await change('#intent', 'mobile');
  await click('#all');
  await input('#search', 'Sequence 1004');
  await click('#all');
  await input('#search', 'Sequence 1005');
  await click('#all');
  assert.equal(await get('#download span'), 'Envoyer dans Kava');
  assert.equal(
    await evaluate(q('#download') + '.title'),
    'Ajouter à ma liste mobile'
  );
  assert.match(await get('#destination'), /[Ll]iens.*PC.*choisis/);
  assert.equal(await data('queue'), 3);
  assert.equal(await actionIcon(), 'assets/icons.svg#smartphone');
  assert.equal(await get('#receipt'), '');
  await shot('modern-mobile');
  await evaluate('window.phone="pairPhone"');
  await click('#download');
  await waitFor(
    'document.querySelector("#tracking").textContent.includes("Associe")'
  );
  assert.match(await get('#tracking'), /Mes appareils/);
  assert.equal(await evaluate(q('#revoke') + '.hidden'), false);
  await fit(320, 640);
  await shot('modern-pair');
  await evaluate(
    'window.phone="selectPhone";document.getElementById("history").onchange()'
  );
  await waitFor(
    'document.querySelector("#tracking").textContent.includes("Choisis")'
  );
  assert.match(await get('#tracking'), /Échanges/);
  assert.equal(await evaluate(q('#revoke') + '.hidden'), false);
  await shot('modern-assign');
  await fit(420, 820);
  await evaluate(
    'window.phone="waiting";document.getElementById("history").onchange()'
  );
  await waitFor(
    'document.querySelector("#tracking").textContent.includes("En attente")'
  );
  assert.deepEqual(await last('mobile'), {
    action: 'mobile',
    items: [1003, 1004, 1005].map((n) => ({
      ticket: 'media' + n + '-1',
      target: 'video'
    }))
  });
  await evaluate(
    'window.phone="accepted";window.confirmed=1;document.getElementById("history").onchange()'
  );
  await waitFor(
    'document.querySelector("#tracking").textContent.includes("Accepté")'
  );
  assert.match(await get('#tracking'), /1 \/ 3/);
  await shot('modern-receipt');
  await click('#revoke');
  await waitFor('window.phone==="revoked"');
  assert.match(await get('#tracking'), /Révoqu/);
  await click('#options');
  await click('#versions');
  await waitFor(
    'document.querySelector("#diagnostic").value.includes("2026.12.15")'
  );
  assert.doesNotMatch(
    await evaluate(q('#diagnostic') + '.value'),
    /https:|1000|guide|Voyage|[\\/]/
  );
  await click('#cancel');
  console.log('Panneau 1.2 · Instagram et reprise après reconnexion');
  await page.goto('https://www.instagram.com/stories/nom/');
  await activateTab();
  await waitFor('!!document.querySelector("#media-story30-1")');
  await click('#media-story30-1');
  await click('#media-story20-2');
  await evaluate('window.mode="login"');
  await click('#refresh');
  await waitFor('!!document.querySelector(".row[data-state=instagram]")');
  assert.equal(await get('#connection'), 'Kava connecté');
  assert.match(await get('.open-kava'), /Connecter Instagram/);
  await fit(320, 568);
  await shot('instagram-reconnect-320');
  await click('.open-kava');
  assert.deepEqual(await last('instagram'), { action: 'instagram' });
  await click('.row .retry');
  await waitFor('!!document.querySelector("#media-story30-2")');
  assert.equal(await count('.row input:checked'), 1);
  assert.ok(await evaluate(q('#media-story30-2') + '.checked'));
  assert.match(await get('#receipt'), /1.*indisponible/);
  console.log('Panneau 1.2 · sources génériques et listes');
  await page.goto('https://atelier.example/stable');
  await page.setContent(
    '<title>Cours</title><video title="Piste 1" src="blob:https://atelier.example/one"></video><video title="Piste 2" src="blob:https://atelier.example/two"></video><script>document.body.append(document.querySelector("video"))</script>'
  );
  const initialRequests = await data('analyze');
  await activateTab();
  await waitFor(
    'document.querySelector("#page").title==="Cours"&&document.querySelector("#manual:enabled")&&document.querySelectorAll(".row[data-state=manual]").length===2'
  );
  await click('#manual');
  await waitFor(
    'document.querySelectorAll(".row[data-state=ambiguous]").length===2'
  );
  assert.equal(
    await data('analyze'),
    initialRequests,
    'a temporary player number cannot safely identify a track'
  );
  assert.equal(await count('.row input:enabled'), 0);
  assert.match(
    await get('.row[data-state=ambiguous]'),
    /Analyser cette page dans Kava/
  );
  await click('#save-page');
  await waitFor('window.requests.some(r=>r.action==="savepage")');
  assert.deepEqual(await last('savepage'), {
    action: 'savepage',
    url: 'https://atelier.example/stable',
    title: 'Cours',
    kind: 'video'
  });
  assert.equal(await count('#mobile-page:not([hidden]):enabled'), 1);
  await evaluate('document.getElementById("capture").open=true');
  await click('#mobile-page');
  await waitFor('document.querySelector("#history").value==="mobilepage"');
  assert.deepEqual(await last('savepage'), {
    action: 'savepage',
    url: 'https://atelier.example/stable',
    title: 'Cours',
    kind: 'video',
    mobile: true
  });
  assert.equal(await data('savepage'), 2);
  assert.equal(await data('queue'), 3);
  assert.match(await get('#receipt'), /Page ajoutée.*PC/);
  await waitFor(
    'document.querySelector("#tracking").textContent.includes("En attente")'
  );
  assert.doesNotMatch(await get('#tracking'), /1 \/ 3/);
  assert.equal(await evaluate(q('#download') + '.getClientRects().length'), 0);
  assert.equal(await evaluate(q('#actions') + '.getClientRects().length'), 0);
  await shot('modern-mobile-page');
  await click('.row[data-state=ambiguous] .retry');
  await waitFor(
    'document.querySelectorAll(".row[data-state=ready]").length===2'
  );
  assert.deepEqual(await last('analyze'), {
    action: 'analyze',
    url: 'https://atelier.example/stable',
    players: 0
  });
  assert.equal(await count('.row .audition'), 2);
  assert.equal(await count('.row input:checked'), 0);
  assert.equal(await count('#download:enabled'), 0);
  await click('#analyze-page');
  assert.equal(
    await data('analyze'),
    initialRequests + 1,
    'a page already listed should not be added twice'
  );
  await click('#media-media201-2');
  assert.equal(await count('.row input:checked'), 1);
  assert.equal(await count('#download:enabled'), 1);
  await click('#media-media201-2');
  await click('#options');
  await click('#open-list');
  const lines = [
    ...Array.from(
      { length: 54 },
      (_, i) => 'https://studio.example/' + (2000 + i)
    ),
    'invalide',
    'https://studio.example/2000',
    'https://studio.example/3?sig=test'
  ];
  await input('#paste', lines.join('\n'));
  await click('#parse');
  assert.match(await get('#import-status'), /54.*2 groupes.*3/);
  assert.doesNotMatch(await get('#issues'), /https:|sig|studio/);
  await click('#review');
  await waitFor('document.querySelectorAll(".row .format").length===50');
  assert.equal(await count('.row input:checked'), 50);
  assert.match(await get('#group'), /1 sur 2/);
  await click('#download');
  await waitFor('!document.querySelector("#next").disabled');
  assert.equal((await last('queue')).items.length, 50);
  await click('#next');
  await waitFor('document.querySelectorAll(".row .format").length===4');
  assert.equal(await count('.row input:checked'), 4);
  assert.equal((await last('queue')).items.length, 50);
  await click('#download');
  await waitFor(
    'window.requests.findLast(r=>r.action==="queue").items.length===4'
  );
  await fit(600);
  await shot('modern-import');
  await evaluate('window.desktop="1.1.1"');
  await activateTab();
  await waitFor('!document.querySelector("#compat").hidden');
  assert.match(await get('#compat'), /Mode limité/);
  assert.ok(await evaluate(q('#intent') + '.disabled'));
  await sleep(100);
  console.log('Chrome 1.2 · Parcours avancés vérifiés avec PC simulé.');
}
