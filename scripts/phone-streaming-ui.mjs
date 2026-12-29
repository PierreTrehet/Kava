// Both real readers and the sharing panel, on an isolated Tauri transport.
// Run with node scripts/phone-streaming-ui.mjs. No PC or phone data is used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { build } from 'vite';
import { SUPPORTED_LANGUAGE_CODES } from '../src/data/languages.ts';

const dir = resolve(
  process.env.KAVA_PHONE_TEST_OUTPUT || 'target/phone-streaming-ui'
);
await mkdir(dir, { recursive: true });
const ffmpeg =
  process.env.KAVA_FFMPEG ||
  (process.platform === 'win32'
    ? resolve('src-tauri/resources/bin/win-x64/ffmpeg.exe')
    : 'ffmpeg');
const media = {};
for (const kind of ['audio', 'video']) {
  const name = kind === 'audio' ? 'test.wav' : 'test.mp4';
  execFileSync(
    ffmpeg,
    [
      '-y',
      '-nostdin',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=26',
      ...(kind === 'video'
        ? [
            '-f',
            'lavfi',
            '-i',
            'testsrc2=duration=26:rate=10:size=320x180',
            '-c:v',
            'libx264',
            '-threads',
            '2',
            '-g',
            '10',
            '-pix_fmt',
            'yuv420p',
            '-c:a',
            'aac',
            '-movflags',
            '+faststart'
          ]
        : []),
      name
    ],
    { cwd: dir, windowsHide: true }
  );
  media[kind] = (await readFile(resolve(dir, name))).toString('base64');
}

execFileSync(
  ffmpeg,
  [
    '-y',
    '-nostdin',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=240x135',
    '-frames:v',
    '1',
    'cover.jpg'
  ],
  { cwd: dir, windowsHide: true }
);
const cover = await readFile(resolve(dir, 'cover.jpg'));
const artRequests = [];
const requested = Promise.withResolvers();
const delayed = Promise.withResolvers();
const { output } = await build({
  logLevel: 'error',
  cacheDir: dir + '/vite-cache',
  build: {
    write: false,
    copyPublicDir: false,
    emptyOutDir: false,
    rolldownOptions: { input: '/phone-fixture.js' }
  },
  plugins: [
    {
      name: 'phone-streaming-fixture',
      resolveId(id) {
        if (id === '/phone-fixture.js') return id;
      },
      load(id) {
        if (id === '/phone-fixture.js')
          return `
import {createElement as h, Fragment, useState} from 'react';
import {createRoot} from 'react-dom/client';
import '@fontsource-variable/manrope';
import '/src/styles/tailwind.css';
import '/src/styles/workspace.css';
import '/src/components/layout/shell.css';
import {keepOffline} from '/src/lib/onlineMedia.ts';
import {usePhoneStreams} from '/src/store/phoneStreams.ts';
import {setAppLanguage} from '/src/lib/i18n.ts';
import {LibraryPage} from '/src/pages/Library/LibraryPage.tsx';
import {NearbyHost} from '/src/components/nearby/NearbyHost.tsx';
import {openNearby} from '/src/components/nearby/open.ts';
import {PlaybackBar} from '/src/components/player/PlaybackBar.tsx';
import VideoPlayer from '/src/components/player/VideoPlayer.tsx';
import {mapLibraryItemDtoToEntry,useLibraryStore} from '/src/store/libraryStore.ts';
import {useOrganizer} from '/src/store/organizerStore.ts';
import {useLibraryNavigation} from '/src/store/libraryNavigation.ts';
import {usePlaylistStore} from '/src/store/playlistStore.ts';
import {usePlayerStore} from '/src/store/playerStore.ts';
import {useVideoStore} from '/src/store/videoStore.ts';
import {trackListening,useDesk} from '/src/store/deskStore.ts';
window.desk=useDesk;
window.lang=setAppLanguage;
window.openNearby=openNearby;
window.player=usePlayerStore;
window.tryCopy = ()=>keepOffline(usePhoneStreams.getState().items[0]).then(()=>false,()=>true);
window.videoStore=useVideoStore;
window.library=useLibraryStore;
window.organizer=useOrganizer;
window.reindex=items=>useLibraryStore.getState().applySnapshot(items.map(mapLibraryItemDtoToEntry));
window.reindex(window.local);
await usePlaylistStore.getState().hydrate();
trackListening();
const noop=()=>{};
function App(){
  const [preferredSelection, onPrimarySelectionChange] = useState(null);
  return h(Fragment,null,
  h('main',{className:'flex min-h-0 flex-1 flex-col',style:{container:'workspace / inline-size'}},h(LibraryPage,{onPrimarySelectionChange,onOpenQueue:noop,onDownloads:noop,onMiniPlayer:noop})),
  h('footer',null,h(PlaybackBar,{preferredSelection,onOpenQueue:noop,onListen:()=>useLibraryNavigation.getState().go({type:'listening'}),onToggleMiniMode:noop,onToggleMiniPlayerAlwaysOnTop:noop})),
  h(VideoPlayer), h(NearbyHost));
}
createRoot(document.getElementById('root')).render(h(App));
`;
      }
    }
  ]
});
const origin = 'https://kava.example';
const browser = await chromium.launch({
  headless: true,
  channel:
    process.env.KAVA_BROWSER ||
    (process.platform === 'win32' ? 'msedge' : undefined),
  args: ['--mute-audio']
});
const page = await browser.newPage({
  viewport: { width: 1180, height: 810 },
  locale: 'fr-FR',
  reducedMotion: 'reduce'
});
const errors = [];
page.on('pageerror', (e) => {
  errors.push(e.message);
  console.error(e);
});
page.on('console', (m) => {
  if (m.type() === 'error') {
    // Deliberately unavailable thumbnail responses exercised below.
    if (
      /\/phone-art-(?:e{32}|f{32}|9{32})$/.test(m.location().url) &&
      /Failed to load resource.*(429|504)/.test(m.text())
    )
      return;
    console.error(m.text());
    errors.push(m.text());
  }
});
page.setDefaultTimeout(6500);
const shot = (name) =>
  page.screenshot({
    path: resolve(dir, name + '.png'),
    animations: 'disabled'
  });
try {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith('/phone-art-')) {
      artRequests.push(url.pathname);
      if (url.pathname === '/phone-art-' + 'f'.repeat(32)) {
        return route.fulfill({
          status: 429,
          headers: { 'Cache-Control': 'no-store' },
          body: ''
        });
      }
      if (
        ['e', '9'].some((c) => url.pathname === '/phone-art-' + c.repeat(32)) &&
        artRequests.filter((path) => path === url.pathname).length === 1
      ) {
        return route.fulfill({
          status: 504,
          headers: { 'Cache-Control': 'no-store' },
          body: ''
        });
      }
      if (url.pathname === '/phone-art-' + 'd'.repeat(32)) {
        requested.resolve();
        return delayed.promise
          .then(() =>
            route.fulfill({
              contentType: 'image/jpeg',
              headers: { 'Cache-Control': 'no-store' },
              body: cover
            })
          )
          .catch(() => {});
      }
      return route.fulfill({
        contentType: 'image/jpeg',
        headers: { 'Cache-Control': 'no-store' },
        body:
          url.pathname === '/phone-art-' + 'b'.repeat(32)
            ? Buffer.from('missing')
            : cover
      });
    }
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><html lang="fr"><head><meta charset="utf-8">' +
          output
            .filter((o) => o.fileName.endsWith('.css'))
            .map((o) => '<link rel="stylesheet" href="/' + o.fileName + '">')
            .join('') +
          '</head><body><div id="root" class="kava-shell"></div><script type="module" src="/' +
          output.find((o) => o.isEntry).fileName +
          '"></script></body></html>'
      });
    const resource = output.find((o) => '/' + o.fileName === url.pathname);
    if (!resource) return route.abort();
    const ext = resource.fileName.split('.').pop();
    return route.fulfill({
      contentType:
        { css: 'text/css', woff2: 'font/woff2', webp: 'image/webp' }[ext] ??
        'text/javascript',
      body: resource.code ?? Buffer.from(resource.source)
    });
  });
  await page.addInitScript((media) => {
    const urls = Object.fromEntries(
      Object.entries(media).map(([kind, bytes]) => [
        kind,
        URL.createObjectURL(
          new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], {
            type: kind === 'audio' ? 'audio/wav' : 'video/mp4'
          })
        )
      ])
    );
    const local = {
      kind: 'audio',
      title: 'Matin',
      uploader: 'Alice',
      source: 'unknown',
      sourceLabel: 'Local',
      videoId: 'local',
      sizeBytes: 4433,
      durationSec: 26,
      createdAt: '2026-01-01'
    };
    window.local = [
      { ...local, id: 'local', path: 'file.wav' },
      { ...local, title: 'Studio', id: 'other', path: 'other.wav' },
      {
        ...local,
        title: 'Page web',
        id: 'web',
        path: '',
        videoId: 'clip',
        sizeBytes: undefined,
        savedLink: true,
        streamPage: true,
        webpageUrl: 'https://example.org/'
      }
    ];
    const first = {
      id: 'preview-phone-a',
      artwork: 'phone-art-' + 'a'.repeat(32),
      title: 'Matin',
      kind: 'audio',
      creator: 'Élodie',
      seconds: 26,
      size: 4433,
      format: 'wav'
    };
    const second = {
      ...first,
      id: 'preview-phone-b',
      artwork: 'phone-art-' + 'b'.repeat(32),
      title: 'Rivage',
      creator: 'Alice',
      kind: 'video',
      format: 'mp4'
    };
    window.phone = {
      peer: 'p',
      name: 'Atelier',
      items: [
        first,
        second,
        {
          ...first,
          id: 'preview-phone-c',
          artwork: 'phone-art-' + 'c'.repeat(32),
          localId: 'local'
        }
      ]
    };
    window.phones = [];
    window.rev = '0';
    window.publish = (phones) => {
      window.phones = phones;
      window.rev = String(Number(window.rev) + 1);
    };
    const peer = {
      id: 'p',
      name: 'Atelier',
      created: Date.now(),
      temporary: false,
      selection: { ids: ['other'], playlistIds: [] },
      streaming: { ids: [], playlistIds: [] },
      policy: { stream: false, links: true, positions: false }
    };
    window.state = {
      time: Date.now(),
      autoStart: true,
      manualNetwork: false,
      live: {
        lastSeen: { p: Date.now() },
        address: '192.168.1.6',
        endpoint: 'local',
        discovery: false,
        invitation: null,
        cast: {}
      },
      interfaces: [],
      peers: [peer],
      incoming: [],
      outgoing: [],
      journal: []
    };
    window.actions = [];
    window.opened = [];
    window.webOpened = [];
    window.closedStreams = [];
    window.polls = 0;
    window.unexpected = [];
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    let callback = 0;
    const sessions = new Map();
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => ++callback,
      unregisterCallback: () => {},
      convertFileSrc(id, protocol) {
        if (protocol === 'kavastream' && id.startsWith('phone-art-'))
          return location.origin + '/' + id;
        if (protocol === 'kavastream') return urls[sessions.get(id)];
        return urls.audio;
      },
      async invoke(cmd, args) {
        if (cmd.startsWith('plugin:event|')) return 1;
        if (cmd === 'nearby_status') return structuredClone(window.state);
        if (cmd === 'nearby_control') {
          window.actions.push(args.action);
          if (args.action.type === 'streaming')
            peer.streaming = args.action.selection;
          if (args.action.type === 'stop') {
            window.state.live = null;
            window.state.autoStart = false;
          }
          if (args.action.type === 'autoStart')
            window.state.autoStart = args.action.enabled;
          return structuredClone(window.state);
        }
        if (cmd === 'nearby_phone_catalog') {
          window.polls++;
          return {
            revision: window.rev,
            phones:
              args.since === window.rev ? null : structuredClone(window.phones)
          };
        }
        if (cmd === 'online_open' || cmd === 'nearby_phone_open') {
          const track = window.phones
            .flatMap((p) => p.items)
            .find((i) => i.id === args.id);
          if (!track) throw new Error('Phone stopped');
          if ((cmd === 'online_open') !== !!track.webStream) {
            window.unexpected.push(cmd);
            throw new Error('Wrong playback route');
          }
          const id = track.webStream
            ? 'page-' + window.webOpened.length
            : 'session-' + window.opened.length;
          if (track.webStream) {
            window.webOpened.push(structuredClone(args));
            if (window.pendingPage) await window.pendingPage.promise;
          } else window.opened.push(args.id);
          sessions.set(id, track.kind);
          return {
            id,
            kind: 'direct',
            live: false,
            mime: track.kind === 'video' ? 'video/mp4' : 'audio/wav'
          };
        }
        if (cmd === 'online_close') {
          window.closedStreams.push(args.id);
          sessions.delete(args.id);
          return;
        }
        if (cmd === 'library_get_playlists')
          return [
            { id: 'list', name: 'Sélection', itemIds: ['other', 'web'] },
            ...(window.extraLists ?? [])
          ];
        if (cmd === 'library_sync')
          return { revision: '1', items: window.local };
        if (cmd === 'convert_list') return [];
        if (cmd === 'media_thumbnail') return null;
        if (cmd === 'listening_metadata' && args.id === 'local')
          return { durationSec: 26, streams: [], chapters: [], gain: {} };
        if (cmd === 'player_load' && args.payload?.path === 'file.wav')
          return { engine: 'mediaElement' };
        if (cmd === 'player_stop' || cmd === 'desktop_player') return;
        window.unexpected.push(cmd);
        throw new Error('Unmocked IPC ' + cmd);
      }
    };
  }, media);
  await page.goto(origin);
  const button = (name, root = page) =>
    root.getByRole('button', { name, exact: true });
  const remote = page.locator('[data-phone-stream]');
  const nav = page.locator('.nearby-nav');
  const modes = page.locator('.nearby-stream-modes');
  const wholeLibrary = button('Toute la bibliothèque', modes);
  const manualChoice = button('Ma sélection', modes);
  const locations = page.locator('.library-locations');
  const rows = page.locator('[data-media-id]');
  const waitCount = (selector, n) =>
    page.waitForFunction(
      ([s, n]) => document.querySelectorAll(s).length === n,
      [selector, n]
    );
  const waitPlaying = (tag) =>
    page.waitForFunction((tag) => {
      const el = document.querySelector(tag);
      return el && !el.paused && el.currentTime > 0.15;
    }, tag);
  await rows.first().waitFor();
  assert.equal(await locations.count(), 0);
  await page.evaluate(() => window.openNearby());
  await nav.waitFor();
  assert.equal(
    await button('Streaming', nav).count(),
    1,
    'Mes appareils needs a separate Streaming page'
  );
  await button('Envoyer', nav).click();
  await page.locator('.nearby-row[title="Matin"] input').check();
  await button('Lire sans copier').click();
  assert.equal(await manualChoice.getAttribute('aria-pressed'), 'true');
  assert.ok(await page.locator('.nearby-row[title="Matin"] input').isChecked());
  const webRow = page.locator('.nearby-row[title="Page web"]');
  const webChoice = webRow.locator('input');
  assert.match(await webRow.innerText(), /Lien enregistré/);
  assert.equal(await webChoice.isChecked(), false);
  await button('Playlists').click();
  const listChoice = page.locator('.nearby-row[title="Sélection"] input');
  const inherited = page.locator('.nearby-row[title="Studio"]');
  const summaryCount = page.locator('.nearby-totals strong');
  const chosenTitles = page
    .locator('.nearby-picker .nearby-toolbar .k-choices button')
    .first();
  const chosenLists = page
    .locator('.nearby-picker .nearby-toolbar .k-choices button')
    .last();
  await listChoice.check();
  assert.match(
    await chosenTitles.innerText(),
    /Titres\s*·\s*3/,
    'the direct track and both playlist entries must be counted'
  );
  assert.match(
    await page.locator('.nearby-totals').innerText(),
    /Fichiers \(2\) · Liens \(1\)/
  );
  assert.match(
    await page.locator('.nearby-options').innerText(),
    /Réglages → Mon PC → Streaming/
  );
  await button('Autoriser le streaming').click();
  await button('Mettre à jour le streaming').waitFor();
  assert.deepEqual(await page.evaluate(() => window.actions), [
    {
      type: 'streaming',
      peer: 'p',
      selection: { ids: ['local'], playlistIds: ['list'] }
    }
  ]);
  await shot('streaming-on');
  await button('Accès', nav).click();
  await page.locator('.nearby-picker').waitFor();
  assert.ok(
    await page.locator('.nearby-row[title="Studio"] input').isChecked()
  );
  await nav.locator('button').first().click();
  assert.match(
    await page.locator('.nearby-devices article').innerText(),
    /Streaming · Ma sélection · 1 playlist · 3 titres/
  );
  await button('Streaming', page.locator('.nearby-devices')).click();
  await page.locator('.nearby-picker').waitFor();
  assert.ok(await page.locator('.nearby-row[title="Matin"] input').isChecked());
  assert.ok(await inherited.locator('input').isChecked());
  assert.match(await inherited.innerText(), /Inclus par playlist/);
  await inherited.locator('input').uncheck();
  assert.match(await inherited.innerText(), /Exclu du streaming/);
  assert.equal(await summaryCount.innerText(), '2 titres');
  assert.match(await webRow.innerText(), /Inclus par playlist/);
  await webChoice.uncheck();
  assert.match(await webRow.innerText(), /Exclu du streaming/);
  assert.equal(await summaryCount.innerText(), '1 titre');
  assert.match(await chosenTitles.innerText(), /Titres\s*·\s*1/);
  await button('Sélection', page.locator('.nearby-picker')).click();
  await waitCount('.nearby-row', 1);
  assert.equal(
    await page.locator('.nearby-row').getAttribute('title'),
    'Matin'
  );
  await button('Mettre à jour le streaming').click();
  await page.waitForFunction(() => window.actions.length === 2);
  assert.deepEqual(await page.evaluate(() => window.actions.at(-1)), {
    type: 'streaming',
    peer: 'p',
    selection: {
      ids: ['local'],
      playlistIds: ['list'],
      excludedIds: ['other', 'web']
    }
  });
  await page.keyboard.press('Escape');
  await nav.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.openNearby());
  await button('Streaming', nav).click();
  await inherited.waitFor();
  assert.equal(await inherited.locator('input').isChecked(), false);
  assert.equal(await webChoice.isChecked(), false);
  await shot('streaming-exclusion');
  const directTitle = page.locator('.nearby-row[title="Matin"] input');
  await directTitle.uncheck();
  assert.ok(
    await button('Mettre à jour le streaming').isDisabled(),
    'an entirely excluded playlist has no playable stream'
  );
  assert.ok(await button('Arrêter le streaming').isEnabled());
  await directTitle.check();
  await button('Accès', nav).click();
  assert.ok(
    await inherited.locator('input').isChecked(),
    'streaming exclusions never change the Access grant'
  );
  await button('Envoyer', nav).click();
  assert.equal(await inherited.locator('input').isChecked(), false);
  await inherited.locator('input').check();
  await button('Lire sans copier').click();
  assert.ok(
    await inherited.locator('input').isChecked(),
    'an explicit Send draft wins over saved streaming exclusions'
  );
  assert.doesNotMatch(await inherited.innerText(), /Exclu du streaming/);
  await nav.locator('button').first().click();
  assert.match(
    await page.locator('.nearby-devices article').innerText(),
    /Streaming · Ma sélection · 1 playlist · 1 titre/
  );
  await button('Streaming', nav).click();
  await inherited.locator('input').check();
  assert.equal(await summaryCount.innerText(), '2 titres');
  await inherited.locator('input').uncheck();
  await chosenLists.click();
  await listChoice.uncheck();
  await listChoice.check();
  await chosenTitles.click();
  assert.ok(
    await inherited.locator('input').isChecked(),
    'removing the last selected playlist clears exclusions'
  );
  assert.ok(await webChoice.isChecked());
  await page.locator('.nearby-row[title="Matin"] input').uncheck();
  await button('Mettre à jour le streaming').click();
  await page.waitForFunction(() => window.actions.length === 3);
  assert.deepEqual(await page.evaluate(() => window.actions.at(-1)), {
    type: 'streaming',
    peer: 'p',
    selection: { ids: [], playlistIds: ['list'] }
  });
  await button('Arrêter le streaming').click();
  await button('Autoriser le streaming').waitFor();
  assert.deepEqual(await page.evaluate(() => window.state.peers[0].selection), {
    ids: ['other'],
    playlistIds: []
  });
  assert.deepEqual(await page.evaluate(() => window.actions.at(-1)), {
    type: 'streaming',
    peer: 'p',
    selection: { ids: [], playlistIds: [] }
  });
  // A saved empty grant is inactive. Choosing a scope only edits a draft.
  await nav.locator('button').first().click();
  await button('Streaming', page.locator('.nearby-devices')).click();
  await wholeLibrary.waitFor();
  assert.equal(await wholeLibrary.getAttribute('aria-pressed'), 'true');
  assert.equal(await summaryCount.innerText(), '3 titres');
  await waitCount('.nearby-row', 3);
  assert.equal(await page.locator('.nearby-row input:checked').count(), 3);
  await page.evaluate(() =>
    window.organizer.setState({ details: { web: { hideSource: true } } })
  );
  await waitCount('.nearby-row', 2);
  assert.equal(await webRow.count(), 0);
  await page.evaluate(() => {
    window.reindex(
      window.local.map((item) =>
        item.id === 'web' ? { ...item, streamPage: false } : item
      )
    );
    window.organizer.setState({ details: {} });
  });
  await waitCount('.nearby-row', 2);
  assert.equal(await webRow.count(), 0);
  await page.evaluate(() => window.reindex(window.local));
  assert.ok(await webChoice.isChecked());
  assert.equal(await button('Playlists').count(), 0);
  assert.doesNotMatch(await inherited.innerText(), /playlist/);
  assert.match(
    await page.locator('.nearby-picker').innerText(),
    /automatiquement/
  );
  await inherited.locator('input').uncheck();
  await webChoice.uncheck();
  assert.equal(await summaryCount.innerText(), '1 titre');
  await webChoice.check();
  assert.match(await inherited.innerText(), /Exclu du streaming/);
  await manualChoice.focus();
  await manualChoice.press('Space');
  assert.ok(
    await manualChoice.evaluate((el) => document.activeElement === el),
    'keyboard focus must stay on the chosen scope'
  );
  assert.equal(await summaryCount.innerText(), '0 titres');
  await inherited.locator('input').check();
  await wholeLibrary.click();
  assert.equal(await inherited.locator('input').isChecked(), false);
  assert.ok(await directTitle.isChecked());
  await manualChoice.click();
  assert.ok(await inherited.locator('input').isChecked());
  assert.equal(await directTitle.isChecked(), false);
  await wholeLibrary.click();
  assert.equal(await button('Arrêter le streaming').count(), 0);
  assert.equal(await page.evaluate(() => window.actions.length), 4);
  await button('Autoriser le streaming').click();
  await button('Arrêter le streaming').waitFor();
  const grant = { all: true, ids: [], playlistIds: [], excludedIds: ['other'] };
  assert.deepEqual(
    await page.evaluate(() => window.state.peers[0].streaming),
    grant
  );
  assert.match(
    await page.locator('.nearby-summary').innerText(),
    /Les autres accès restent inchangés/
  );
  assert.equal(
    await button('Arrêter', page.locator('.nearby-head')).getAttribute('title'),
    'Arrêter le partage local'
  );
  await shot('streaming-whole');
  await page.evaluate(() => {
    const added = {
      ...window.local[2],
      id: 'today',
      webpageUrl: 'https://example.org/new',
      title: 'Nouveau'
    };
    window.library.getState().applySnapshot([window.local[0], added]);
  });
  const added = page.locator('.nearby-row[title="Nouveau"] input');
  assert.ok(await added.isChecked());
  assert.equal(await summaryCount.innerText(), '2 titres');
  assert.equal(await inherited.count(), 0);
  await added.uncheck();
  await button('Mettre à jour le streaming').click();
  await page.waitForFunction(
    () => window.state.peers[0].streaming.excludedIds.length === 2
  );
  assert.deepEqual(await page.evaluate(() => window.state.peers[0].streaming), {
    ...grant,
    excludedIds: ['other', 'today']
  });
  await page.evaluate(() =>
    window.library.getState().applySnapshot(window.local)
  );
  assert.equal(await inherited.locator('input').isChecked(), false);
  await nav.locator('button').first().click();
  assert.match(
    await page.locator('.nearby-devices article').innerText(),
    /Streaming · Toute la bibliothèque · 2 titres/
  );
  await button('Streaming', nav).click();
  assert.equal(await wholeLibrary.getAttribute('aria-pressed'), 'true');
  assert.equal(await inherited.locator('input').isChecked(), false);
  await inherited.locator('input').check();
  await button('Mettre à jour le streaming').click();
  await page.waitForFunction(
    () => window.state.peers[0].streaming.excludedIds.length === 1
  );
  assert.deepEqual(await page.evaluate(() => window.state.peers[0].streaming), {
    ...grant,
    excludedIds: ['today']
  });
  await button('Envoyer', nav).click();
  await directTitle.check();
  await button('Lire sans copier').click();
  assert.equal(await manualChoice.getAttribute('aria-pressed'), 'true');
  assert.equal(await summaryCount.innerText(), '1 titre');
  assert.ok(await directTitle.isChecked());
  assert.equal(await inherited.locator('input').isChecked(), false);
  assert.equal(
    await page.evaluate(() => window.state.peers[0].streaming.all),
    true
  );
  await button('Arrêter le streaming').click();
  await button('Autoriser le streaming').waitFor();
  await button('Envoyer', nav).click();
  await button('Lire sans copier').click();
  assert.equal(await manualChoice.getAttribute('aria-pressed'), 'true');
  assert.equal(await summaryCount.innerText(), '0 titres');
  assert.ok(await button('Autoriser le streaming').isDisabled());
  // Navigating to the tab directly must never broaden an edited selection.
  for (const from of ['Envoyer', 'Accès']) {
    await button(from, nav).click();
    if (from === 'Accès')
      await button('Sélection', page.locator('.nearby-picker')).click();
    await directTitle.check();
    await button('Streaming', nav).click();
    assert.equal(await manualChoice.getAttribute('aria-pressed'), 'true', from);
    assert.ok(await directTitle.isChecked());
    assert.equal(await inherited.locator('input').isChecked(), false);
    assert.equal(await summaryCount.innerText(), '1 titre');
  }
  await button('Envoyer', nav).click();
  await webChoice.check();
  assert.ok(
    await button('Envoyer au téléphone').isDisabled(),
    'sending a public link still needs explicit permission'
  );
  await button('Streaming', nav).click();
  assert.equal(await manualChoice.getAttribute('aria-pressed'), 'true');
  assert.ok(await button('Autoriser le streaming').isEnabled());
  assert.equal(await summaryCount.innerText(), '1 titre');
  assert.ok(await webChoice.isChecked());
  await button('Autoriser le streaming').click();
  await button('Arrêter le streaming').waitFor();
  assert.deepEqual(await page.evaluate(() => window.actions.at(-1)), {
    type: 'streaming',
    peer: 'p',
    selection: { ids: ['web'], playlistIds: [] }
  });
  await button('Arrêter le streaming').click();
  await button('Autoriser le streaming').waitFor();
  assert.equal(await button('Retirer les éléments indisponibles').count(), 0);
  await page.keyboard.press('Escape');
  await nav.waitFor({ state: 'hidden' });
  await page.evaluate(() =>
    window.openNearby({ mode: 'share', ids: ['local'] })
  );
  await directTitle.waitFor();
  await button('Streaming', nav).click();
  assert.equal(await manualChoice.getAttribute('aria-pressed'), 'true');
  assert.ok(await directTitle.isChecked());
  assert.equal(
    await inherited.locator('input').isChecked(),
    false,
    'never import existing Access grants'
  );
  await page.keyboard.press('Escape');
  await nav.waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    window.library.getState().applySnapshot([]);
    window.openNearby();
  });
  await button('Streaming', nav).click();
  assert.equal(await wholeLibrary.getAttribute('aria-pressed'), 'true');
  assert.equal(await summaryCount.innerText(), '0 titres');
  assert.ok(await button('Autoriser le streaming').isEnabled());
  await button('Autoriser le streaming').click();
  await button('Arrêter le streaming').waitFor();
  assert.deepEqual(await page.evaluate(() => window.state.peers[0].streaming), {
    all: true,
    ids: [],
    playlistIds: []
  });
  await shot('streaming-empty');
  await nav.locator('button').first().click();
  assert.match(
    await page.locator('.nearby-devices article').innerText(),
    /Streaming · Toute la bibliothèque · 0 titre/
  );
  await page.evaluate(() =>
    window.library.getState().applySnapshot(window.local)
  );
  await button('Streaming', nav).click();
  await waitCount('.nearby-row', 3);
  assert.equal(await page.locator('.nearby-row input:checked').count(), 3);
  await button('Arrêter le streaming').click();
  await button('Autoriser le streaming').waitFor();
  assert.deepEqual(await page.evaluate(() => window.state.peers[0].streaming), {
    ids: [],
    playlistIds: []
  });
  assert.deepEqual(await page.evaluate(() => window.state.peers[0].selection), {
    ids: ['other'],
    playlistIds: []
  });
  await page.keyboard.press('Escape');
  await nav.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.publish([window.phone]));
  await waitCount('[data-phone-stream]', 2);
  assert.equal(await rows.count(), 5);
  const goodCover =
    '[data-media-id="preview-phone-a"] [data-artwork="wide"] img[alt="Matin"]';
  const missingCover =
    '[data-media-id="preview-phone-b"] [data-artwork="fallback"]';
  await page.locator(goodCover).waitFor();
  assert.equal(
    await page.locator(goodCover).evaluate((el) => el.naturalWidth),
    240
  );
  await page.locator(missingCover).waitFor();
  assert.ok(
    artRequests.includes('/phone-art-' + 'b'.repeat(32)),
    'an undecodable image must fall back'
  );
  assert.ok(
    !artRequests.includes('/phone-art-' + 'c'.repeat(32)),
    'never ask for a hidden matching copy'
  );
  assert.ok(await page.evaluate(() => window.tryCopy()));
  assert.deepEqual(
    await page.evaluate(() => window.unexpected),
    [],
    'a phone preview must never reach online_save or online_offline'
  );
  await page.locator('[data-media-id="preview-phone-b"] h3').click();
  await page.locator('.k-player-cover').click();
  assert.equal(
    await page.locator('.k-listening-meta h2').innerText(),
    'Rivage',
    'opening the player must keep the selected phone title'
  );
  assert.equal(await page.locator('.k-listening-meta .k-icon').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  await page.locator('.listening-page header button').first().click();
  await waitCount('[data-phone-stream]', 2);
  const layouts = page.locator('.layout-switch button');
  await layouts.first().click();
  await waitCount('.media-table-row[data-media-id]', 5);
  await page.locator('.media-table-head .media-check').click();
  assert.equal(await page.locator('[data-selected=true]').count(), 3);
  assert.equal(
    await page.locator('[data-phone-stream][data-selected=true]').count(),
    0
  );
  await page.locator('.media-table-head .media-check').click();
  await page.locator(goodCover).waitFor();
  await shot('phone-list');
  const drawer = page.locator('.library-filters');
  const drawerFormats = drawer.locator('select').nth(2);
  const saveView = button('Enregistrer cette vue', drawer);
  const openFilters = async () => {
    await page.locator('.library-filter').click();
    await drawer.waitFor();
  };
  const closeFilters = async () => {
    await page.keyboard.press('Escape');
    await drawer.waitFor({ state: 'hidden' });
  };
  await openFilters();
  assert.equal(
    await drawerFormats.locator('option[value="mp4"]').count(),
    1,
    'All should offer the phone video format'
  );
  await drawer.locator('select').nth(3).selectOption('Atelier');
  assert.equal(
    await saveView.count(),
    0,
    'a private phone name must not become a persistent rule'
  );
  await closeFilters();
  await button('Sur ce PC', locations).click();
  await waitCount('[data-media-id]', 2);
  await openFilters();
  assert.equal(await drawerFormats.locator('option[value="mp4"]').count(), 0);
  await saveView.click();
  assert.equal(
    await page.evaluate(() => window.desk.getState().request?.rule.location),
    'local'
  );
  await page.evaluate(() => window.desk.getState().show());
  await drawer.waitFor({ state: 'hidden' });
  assert.equal(await remote.count(), 0);
  await button('Téléphone uniquement', locations).click();
  await waitCount('[data-phone-stream]', 2);
  assert.equal(await rows.count(), 2);
  assert.equal(await remote.locator('.media-heart').count(), 0);
  assert.equal(await remote.locator('.media-check').count(), 0);
  await page.evaluate(() => window.library.getState().applySnapshot([]));
  await openFilters();
  assert.equal(
    await drawerFormats.locator('option[value="mp4"]').count(),
    1,
    'an empty PC must not hide available phone formats'
  );
  assert.equal(await saveView.count(), 0, 'phone-only views are ephemeral');
  await drawerFormats.selectOption('mp4');
  assert.match(await drawer.locator('footer .primary').innerText(), /\(1\)/);
  await drawer.locator('footer .primary').click();
  await waitCount('[data-phone-stream]', 1);
  assert.equal(await remote.getAttribute('data-media-id'), 'preview-phone-b');
  await openFilters();
  await drawerFormats.selectOption('all');
  await drawer.locator('footer .primary').click();
  await page.evaluate(() =>
    window.library.getState().applySnapshot(window.local)
  );
  await waitCount('[data-phone-stream]', 2);
  await layouts.nth(1).click();
  await waitCount('.media-table-row[data-phone-stream]', 2);
  await layouts.last().click();
  await waitCount('.media-tile[data-phone-stream]', 2);
  const kinds = page.locator('.library-controls .k-tabs');
  await button('Musique', kinds).click();
  await waitCount('[data-phone-stream]', 1);
  assert.equal(await remote.getAttribute('data-media-id'), 'preview-phone-a');
  await button('Vidéos', kinds).click();
  await waitCount('[data-phone-stream]', 1);
  assert.equal(await remote.getAttribute('data-media-id'), 'preview-phone-b');
  await kinds.locator('button').first().click();
  const search = page.locator('.library-search input');
  await search.fill('matin elo');
  await waitCount('[data-media-id]', 1);
  await search.fill('');
  await waitCount('[data-media-id]', 2);
  await page.locator('[data-media-id="preview-phone-a"] h3').click();
  await page.locator('.k-player .k-main-play').click();
  await waitPlaying('audio');
  assert.deepEqual(
    await page.evaluate(() => window.player.getState().queue),
    ['preview-phone-a'],
    'the bottom player must not append local rows or a duplicate stream to a phone-only view'
  );
  assert.equal(await button('Conserver hors connexion').count(), 0);
  await page
    .locator('.k-player [data-artwork="wide"] img[alt="Matin"]')
    .waitFor();
  assert.equal(await page.locator('.desktop-cast').count(), 0);
  async function checkNarrowPlayer(kind) {
    await page.setViewportSize({ width: 640, height: 625 });
    const overflow = await page
      .locator('.k-player .listen-ab')
      .evaluate((el) => el.getBoundingClientRect().bottom - window.innerHeight);
    await shot('narrow-' + kind);
    assert.ok(overflow <= 0, kind + ' transport clipped by ' + overflow + 'px');
    await page.setViewportSize({ width: 1180, height: 810 });
  }
  await shot('phone-library');
  await checkNarrowPlayer('audio');
  await page.locator('[data-media-id="preview-phone-b"] .media-more').click();
  assert.equal(
    await page.getByRole('menuitem').count(),
    3,
    'a phone row only offers Play and the two queue actions'
  );
  await page.getByRole('menuitem').last().click();
  await button('Suivant', page.locator('.k-player')).click();
  await waitPlaying('video');
  assert.equal(await button('Conserver hors connexion').count(), 0);
  assert.equal(await page.locator('.desktop-cast').count(), 0);
  await page.evaluate(() => {
    document.querySelector('video').currentTime = 9;
  });
  await page.waitForFunction(
    () => document.querySelector('video').currentTime > 9.2
  );
  await page.locator('.video-header button').first().click();
  await page.waitForFunction(
    () =>
      window.videoStore.getState().mode === 'bar' &&
      document.querySelector('video').currentTime > 9.4
  );
  await shot('phone-video-bar');
  await checkNarrowPlayer('video');
  await button('Précédent', page.locator('.k-player')).click();
  await waitPlaying('audio');
  await page.evaluate(() => window.publish([]));
  await locations.waitFor({ state: 'hidden' });
  await waitCount('[data-media-id]', 3);
  await page.waitForFunction(() => window.closedStreams.length === 3);
  assert.deepEqual(await page.evaluate(() => window.opened), [
    'preview-phone-a',
    'preview-phone-b',
    'preview-phone-a'
  ]);
  assert.equal(
    await page.evaluate(() => window.player.getState().currentId),
    null
  );
  assert.equal(
    await page.evaluate(() =>
      /preview-phone-|phone-art-/.test(JSON.stringify(localStorage))
    ),
    false
  );
  assert.equal(await page.locator('img[src*="phone-art-"]').count(), 0);
  await page.evaluate(() => window.publish([{ ...window.phone, items: [] }]));
  await locations.waitFor();
  assert.equal(
    await button('Tout', locations).getAttribute('aria-pressed'),
    'true'
  );
  await button('Téléphone uniquement', locations).click();
  await page
    .locator('.k-empty')
    .getByText(/Réglages → Mon PC → Streaming/)
    .waitFor();
  await page.evaluate(() => window.publish([window.phone]));
  await waitCount('[data-phone-stream]', 2);
  await button(
    'Lire',
    page.locator('[data-media-id="preview-phone-b"]')
  ).click();
  await waitPlaying('video');
  await page.evaluate(() =>
    window.publish([{ ...window.phone, items: [window.phone.items[0]] }])
  );
  await waitCount('video', 0);
  await waitCount('[data-phone-stream]', 1);
  await page.waitForFunction(() => window.closedStreams.length === 4);
  assert.equal(
    await page.evaluate(() => window.player.getState().currentId),
    null
  );
  await button('Tout', locations).click();
  const playRow = async (id) => {
    await button('Lire', page.locator('[data-media-id="' + id + '"]')).click();
    await page.waitForFunction(
      (id) => window.player.getState().currentId === id,
      id
    );
    await waitPlaying('audio');
  };
  const queue = () => page.evaluate(() => window.player.getState().queue);
  await playRow('preview-phone-a');
  assert.ok((await queue()).includes('local'));
  await search.fill('Alice');
  await waitCount('[data-phone-stream]', 0);
  await playRow('local');
  assert.ok(
    !(await queue()).includes('preview-phone-a'),
    'starting another title in filtered results must drop hidden streams from an automatic queue'
  );
  await search.fill('');
  await waitCount('[data-phone-stream]', 1);
  await playRow('preview-phone-a');
  await button('Sur ce PC', locations).click();
  await playRow('local');
  assert.deepEqual(
    (await queue()).sort(),
    ['local', 'other'],
    'PC-only playback must remove streams and links from an automatic queue'
  );
  await button('Tout', locations).click();
  await playRow('preview-phone-a');
  await page.locator('[data-media-id="local"] .media-more').click();
  await page.getByRole('menuitem').nth(2).click();
  assert.ok(await page.evaluate(() => window.player.getState().queueEdited));
  const manualQueue = await queue();
  await button('Sur ce PC', locations).click();
  await playRow('local');
  assert.deepEqual(
    await queue(),
    manualQueue,
    'a manually changed queue must keep its order'
  );
  await waitPlaying('audio');
  const position = await page.evaluate(() => {
    const audio = document.querySelector('audio');
    window.interruptions = [];
    for (const event of ['pause', 'emptied'])
      audio.addEventListener(event, () => window.interruptions.push(event), {
        once: true
      });
    window.publish([]);
    return audio.currentTime;
  });
  await locations.waitFor({ state: 'hidden' });
  // A poll can remove the phone within the same audio clock tick.
  await page.waitForFunction(
    (before) => document.querySelector('audio').currentTime > before,
    position
  );
  assert.deepEqual(await page.evaluate(() => window.interruptions), []);
  assert.ok(
    await page.evaluate(
      () =>
        window.player.getState().currentId === 'local' &&
        !document.querySelector('audio').paused
    ),
    'a disconnected phone must not pause local audio'
  );
  await page.locator('.k-player .k-main-play').click();
  const beforeHidden = artRequests.length;
  const polls = await page.evaluate(() => {
    document.querySelector('main').inert = true;
    window.publish([
      {
        ...window.phone,
        items: Array.from({ length: 160 }, (_, i) => ({
          ...window.phone.items[1],
          id: 'preview-phone-long-' + i,
          title: 'Frame ' + i,
          artwork: 'phone-art-' + i.toString(16).padStart(32, '0')
        }))
      }
    ]);
    return window.polls;
  });
  await page.waitForFunction((count) => window.polls >= count + 2, polls);
  assert.equal(
    artRequests.length,
    beforeHidden,
    'no thumbnails requested behind an inactive page'
  );
  await page.evaluate(() => {
    document.querySelector('main').inert = false;
  });
  await page
    .locator('[data-media-id="preview-phone-long-0"] img[alt="Frame 0"]')
    .waitFor();
  assert.ok(
    artRequests.length - beforeHidden < 30,
    'only visible thumbnails are loaded from a long catalogue'
  );
  assert.ok(
    !artRequests.includes('/phone-art-' + (159).toString(16).padStart(32, '0'))
  );
  await button('Téléphone uniquement', locations).click();
  await page
    .locator('[data-media-id="preview-phone-long-0"] [data-artwork="wide"]')
    .waitFor();
  await page
    .locator('.library-viewport [data-virtuoso-scroller]')
    .first()
    .evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
  await page
    .locator('[data-media-id="preview-phone-long-159"] [data-artwork="wide"]')
    .waitFor();
  await page.evaluate(() =>
    window.publish([
      {
        ...window.phone,
        items: [
          { ...window.phone.items[1], artwork: 'phone-art-' + 'd'.repeat(32) }
        ]
      }
    ])
  );
  await page
    .locator('[data-media-id="preview-phone-b"] img[src*="phone-art-dddd"]')
    .waitFor({ state: 'attached' });
  await Promise.race([
    requested.promise,
    page.waitForTimeout(6500).then(() => {
      throw Error('thumbnail request did not start');
    })
  ]);
  await page.evaluate(() => window.publish([{ ...window.phone, items: [] }]));
  await waitCount('[data-phone-stream]', 0);
  delayed.resolve();
  assert.equal(await page.locator('img[src*="phone-art-dddd"]').count(), 0);
  await page.evaluate(() => window.publish([window.phone]));
  await waitCount('[data-phone-stream]', 2);
  await page.locator(goodCover).waitFor();
  assert.equal(
    await button('Tout').count(),
    1,
    'the location button should not have a namesake among the type controls'
  );
  const sendArt = (symbols) =>
    page.evaluate(
      (chars) =>
        window.publish([
          {
            ...window.phone,
            items: chars.map((c, i) => ({
              ...window.phone.items[i],
              artwork: 'phone-art-' + c.repeat(32)
            }))
          }
        ]),
      symbols
    );
  const requestsFor = (char) =>
    artRequests.filter((path) => path === '/phone-art-' + char.repeat(32))
      .length;
  await sendArt(['e', 'f']);
  await page
    .locator('[data-artwork="wide"] img[src*="phone-art-eeee"]')
    .waitFor();
  assert.equal(
    requestsFor('e'),
    2,
    'recovering a transient error takes a single retry'
  );
  await page.waitForTimeout(1500);
  assert.equal(requestsFor('f'), 2, 'persistent errors have one retry at most');
  const revokedArt = page.waitForResponse((res) =>
    res.url().endsWith('/phone-art-' + '9'.repeat(32))
  );
  await sendArt(['9']);
  await revokedArt;
  await page.evaluate(() => {
    document.querySelector('main').inert = true;
    window.publish([window.phone]);
  });
  await waitCount('[data-phone-stream]', 2);
  await page.evaluate(() => {
    document.querySelector('main').inert = false;
  });
  await page.locator(goodCover).waitFor();
  assert.equal(
    requestsFor('9'),
    1,
    'revoked image capability must not be retried'
  );
  // The phone shares link identities, never a resolved media URL. The actual
  // PC reader must wait for Play and open the scoped ID on the online route.
  const webAudio = page.locator('[data-media-id="preview-phone-web-a"]');
  const webVideo = page.locator('[data-media-id="preview-phone-web-b"]');
  await page.evaluate(() => {
    const first = {
      ...window.phone.items[0],
      id: 'preview-phone-web-a',
      title: 'Émission',
      format: 'link',
      size: 0,
      artwork: 'phone-art-' + '8'.repeat(32),
      webStream: {
        url: 'https://reader.example/program',
        part: 2,
        videoId: 'segment'
      }
    };
    window.webFeed = {
      ...window.phone,
      items: [
        first,
        {
          ...first,
          id: 'preview-phone-web-b',
          title: 'Reportage',
          kind: 'video',
          artwork: 'phone-art-' + '6'.repeat(32)
        },
        {
          ...first,
          id: 'preview-phone-duplicate',
          title: 'Doublon',
          artwork: 'phone-art-' + '5'.repeat(32),
          webStream: { url: window.local[2].webpageUrl }
        }
      ]
    };
    window.publish([window.webFeed]);
  });
  await webAudio.locator('img[alt="Émission"]').waitFor();
  await webVideo.waitFor();
  assert.equal(await remote.count(), 2, 'a link already on the PC is hidden');
  assert.equal(requestsFor('5'), 0);
  assert.match(
    await webAudio.locator('.media-by').innerText(),
    /En ligne · Atelier/
  );
  assert.doesNotMatch(
    await page.locator('main').innerText(),
    /reader\.example/
  );
  await shot('phone-pages');
  await layouts.first().click();
  assert.equal(await webAudio.locator('.media-format').innerText(), 'En ligne');
  await openFilters();
  assert.equal(
    await drawerFormats.locator('option[value="en ligne"]').innerText(),
    'En ligne'
  );
  await closeFilters();
  await webAudio.locator('h3').click();
  assert.ok(await page.evaluate(() => window.tryCopy()));
  assert.deepEqual(await page.evaluate(() => window.webOpened), []);
  await shot('phone-pages-list');
  await playRow('preview-phone-web-a');
  assert.deepEqual(await page.evaluate(() => window.webOpened), [
    { id: 'preview-phone-web-a' }
  ]);
  assert.equal(await button('Conserver hors connexion').count(), 0);
  assert.equal(await page.locator('.desktop-cast').count(), 0);
  await page.evaluate(() => {
    window.webFeed.items[0].artwork = 'phone-art-' + '7'.repeat(32);
    window.publish([window.webFeed]);
  });
  await webAudio.locator('img[src*="phone-art-7777"]').waitFor();
  assert.equal(
    await page.evaluate(() => window.webOpened.length),
    1,
    'a new cover must not reopen the link'
  );
  await button('Lire', webVideo).click();
  await waitPlaying('video');
  assert.deepEqual(await page.evaluate(() => window.webOpened), [
    { id: 'preview-phone-web-a' },
    { id: 'preview-phone-web-b' }
  ]);
  await page.waitForFunction(() => window.closedStreams.includes('page-0'));
  await page.locator('.video-header button').first().click();
  await page.waitForFunction(() => window.videoStore.getState().mode === 'bar');
  await page.evaluate(() =>
    window.publish([
      { ...window.webFeed, items: window.webFeed.items.slice(0, 1) }
    ])
  );
  await waitCount('video', 0);
  await page.waitForFunction(() => window.closedStreams.includes('page-1'));
  assert.equal(
    await page.evaluate(() => window.player.getState().currentId),
    null
  );
  assert.ok(!(await queue()).includes('preview-phone-web-b'));
  // A late resolution after withdrawal must close without starting playback.
  await page.evaluate(() => {
    window.pendingPage = Promise.withResolvers();
  });
  await button('Lire', webAudio).click();
  await page.waitForFunction(() => window.webOpened.length === 3);
  await page.evaluate(() => window.publish([window.phone]));
  await webAudio.waitFor({ state: 'detached' });
  await page.evaluate(() => window.pendingPage.resolve());
  await page.waitForFunction(() => window.closedStreams.includes('page-2'));
  assert.equal(
    await page.evaluate(() => window.player.getState().currentId),
    null
  );
  assert.ok(await page.evaluate(() => document.querySelector('audio').paused));
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify(localStorage)),
    /reader\.example|preview-phone-|phone-art-/
  );
  assert.equal(
    await page.evaluate(() => window.library.getState().items.length),
    3
  );
  await layouts.last().click();
  await page.locator(goodCover).waitFor();
  for (const language of SUPPORTED_LANGUAGE_CODES) {
    await page.evaluate((code) => window.lang(code), language);
    await page.evaluate(() => window.openNearby());
    await nav.waitFor();
    await nav.locator('button').nth(2).click();
    await page.locator('.nearby-picker').waitFor();
    for (const [width, height] of [
      [1080, 760],
      [460, 625],
      [640, 625]
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready);
      await nav.locator('button').first().click();
      const option = page.locator('.nearby-devices .nearby-switch');
      await option.waitFor();
      assert.ok(await option.locator('input').isChecked());
      const overflow = await option.evaluate((el) =>
        [
          el,
          el.querySelector('span'),
          el.querySelector('strong'),
          el.querySelector('small')
        ].some(
          (line) =>
            line.scrollWidth > line.clientWidth + 2 ||
            /\blink\.[a-z]/.test(line.innerText)
        )
      );
      assert.ok(!overflow, language + ' / startup / ' + width);
      if (['fr', 'de', 'ar'].includes(language))
        await shot('startup-' + language + '-' + width);
      await nav.locator('button').nth(2).click();
      await page.locator('.nearby-picker').waitFor();
      for (const mode of [0, 1]) {
        await modes.locator('button').nth(mode).click();
        assert.equal(
          await modes.locator('button').nth(mode).getAttribute('aria-pressed'),
          'true'
        );
        const issues = await page.evaluate(() =>
          [
            ...document.querySelectorAll(
              '.nearby-panel,.nearby-summary,.nearby-picker,.nearby-stream-modes,.nearby-stream-modes button,.library-top,.library-locations,.nearby-collection'
            )
          ]
            .filter(
              (el) =>
                el.scrollWidth > el.clientWidth + 3 ||
                /\blink\.[a-z]/.test(el.innerText)
            )
            .map((el) => [el.className, el.clientWidth, el.scrollWidth])
        );
        assert.deepEqual(issues, [], language + ' / ' + width + ' / ' + mode);
        const room = await page
          .locator('.nearby-picker')
          .evaluate(
            (picker) =>
              picker.getBoundingClientRect().bottom -
              picker.querySelector('.nearby-rows').getBoundingClientRect()
                .bottom
          );
        assert.ok(
          room >= 0,
          'list overlaps next section ' +
            language +
            ' / ' +
            width +
            ' / ' +
            mode
        );
        if (['ar', 'fr', 'de'].includes(language))
          await shot((mode ? 'manual-' : 'stream-') + language + '-' + width);
      }
    }
    await page.keyboard.press('Escape');
    await nav.waitFor({ state: 'hidden' });
    await page.locator(goodCover).waitFor();
    if (['ar', 'fr', 'de'].includes(language))
      await shot('library-' + language + '-640');
  }
  await page.evaluate(() => window.lang('fr'));
  await page.setViewportSize({ width: 1180, height: 810 });
  await page.evaluate(() => {
    const file = window.local[0];
    const extras = [
      'song.wma',
      'song.aiff',
      'video.wmv',
      'no-extension',
      'huge.wav'
    ].map((path, i) => ({
      ...file,
      id: 'bad' + i,
      path,
      kind: i === 2 ? 'video' : 'audio',
      title: path,
      sizeBytes: i === 4 ? 128 * 1024 ** 3 + 1 : 100
    }));
    window.extraLists = [
      { id: 'empty', name: 'Empty', itemIds: [] },
      { id: 'unsupported', name: 'Legacy', itemIds: extras.map((e) => e.id) }
    ];
    window.library.getState().applySnapshot([...window.local, ...extras]);
    window.openNearby();
  });
  await button('Envoyer', nav).click();
  await page.locator('.nearby-picker .nearby-inline input').check();
  await chosenLists.click();
  await page.locator('.nearby-picker .nearby-inline input').check();
  await button('Lire sans copier').click();
  await page.locator('.nearby-picker').waitFor();
  assert.equal(
    await summaryCount.innerText(),
    '3 titres',
    'Send must pass only compatible files and eligible saved links to Streaming'
  );
  assert.match(await chosenLists.innerText(), /Playlists\s*·\s*1/);
  // Virtuoso mounts the visible rows after the picker reports its totals.
  const selectedRows = page.locator('.nearby-picker .nearby-row');
  await selectedRows.nth(2).waitFor({ state: 'visible' });
  assert.deepEqual(
    await selectedRows.evaluateAll((rows) =>
      rows.map((row) => [row.title, row.querySelector('input').checked]).sort()
    ),
    [
      ['Matin', true],
      ['Page web', true],
      ['Studio', true]
    ]
  );
  assert.ok(await button('Autoriser le streaming').isEnabled());
  await page.keyboard.press('Escape');
  await nav.waitFor({ state: 'hidden' });
  await page.evaluate(() => {
    window.state.peers[0].streaming = {
      ids: ['local', 'bad0', 'deleted'],
      playlistIds: ['list', 'empty', 'unsupported', 'gone'],
      excludedIds: ['other']
    };
    window.openNearby();
  });
  await page
    .locator('.nearby-devices article')
    .getByText(/Streaming · Ma sélection · 4 playlists/)
    .waitFor();
  await button('Streaming', nav).click();
  await page.locator('.nearby-picker').waitFor();
  assert.ok(await button('Mettre à jour le streaming').isDisabled());
  assert.ok(await button('Arrêter le streaming').isEnabled());
  await shot('streaming-stale');
  await button('Retirer les éléments indisponibles').click();
  assert.ok(await button('Mettre à jour le streaming').isEnabled());
  await button('Mettre à jour le streaming').click();
  await page.waitForFunction(
    () => window.state.peers[0].streaming.ids.length === 1
  );
  assert.deepEqual(await page.evaluate(() => window.state.peers[0].streaming), {
    ids: ['local'],
    playlistIds: ['list'],
    excludedIds: ['other']
  });
  await button('Arrêter le streaming').click();
  await button('Autoriser le streaming').waitFor();
  await page.evaluate(() =>
    window.library.getState().applySnapshot(window.local)
  );
  await button('Arrêter', page.locator('.nearby-head')).click();
  await page.keyboard.press('Escape');
  await locations.waitFor({ state: 'hidden' });
  const stopped = await page.evaluate(() => window.polls);
  await page.waitForTimeout(1750);
  assert.equal(
    await page.evaluate(() => window.polls),
    stopped,
    'catalog polling stops with the private listener'
  );
  assert.equal(
    await page.evaluate(() => window.library.getState().items.length),
    3
  );
  assert.deepEqual(await page.evaluate(() => window.unexpected), []);
  assert.deepEqual(errors, []);
  console.log(
    'OK dynamic whole-library grants, eligible saved links, hidden pages, link counts, scoped phone web playback, revocation during playback and opening, empty libraries, preserved exceptions and manual drafts, playlist exclusions, restored drafts, compatible files and stale grants, isolated Access/Send, listener and filters, saved PC scope, phone preview, filtered and manual queues, three layouts, audio/video/seek/reduced player, local continuity, disconnect, empty phone, lazy covers, 429/504 retry and revocation, ten languages and three widths'
  );
} catch (error) {
  await shot('failed');
  console.error(
    await page.evaluate(() => ({
      ipc: window.unexpected,
      open: window.opened,
      close: window.closedStreams,
      actions: window.actions,
      body: document.body.innerText.slice(0, 1400)
    }))
  );
  throw error;
} finally {
  delayed.resolve();
  await browser.close();
}
