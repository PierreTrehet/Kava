// Exercise the genuine React players in StrictMode. The bridge only accepts
// synthetic fixtures, never launches Chrome or starts a sharing service.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import tailwindcss from '@tailwindcss/vite';

const cacheDir = resolve('target/windows-tests/cast-vite');
execFileSync('git', ['check-ignore', '-q', cacheDir + '/probe'], {
  windowsHide: true
});
const fixture = resolve('src/main.tsx').replaceAll('\\', '/');
const jsx = `
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from 'sonner';
import '@/styles/tailwind.css';
import '@/styles/workspace.css';
import '@/components/layout/shell.css';
import '@/components/nearby/nearby.css';
import { setAppLanguage } from '@/lib/i18n';
import { PlaybackBar } from '@/components/player/PlaybackBar';
import VideoPlayer from '@/components/player/VideoPlayer';
import { useLibraryStore } from '@/store/libraryStore';
import { usePlayerStore } from '@/store/playerStore';
import { useVideoStore,startMedia } from '@/store/videoStore';
import { useDesk } from '@/store/deskStore';
const entry={id:'recording',videoId:'one',source:'unknown',sourceLabel:'Local',kind:'audio',
  path:'C:/test/item.MP3',durationSec:180,title:'Océan & Lune',createdAt:'2026-01-01',uploader:'Studio'};
const other={...entry,id:'next',path:'C:/test/next.mp3',title:'Piste suivante'};
const root=createRoot(document.querySelector('#root'));
function App(){
 const [mini,setMini]=useState(false);
 const viewing=useVideoStore(s=>Boolean(s.current)&&s.mode==='viewer');
 return <div className="kava-shell" style={{display:'flex',height:'100dvh',flexDirection:'column',justifyContent:'end'}}>
   <footer hidden={viewing} inert={viewing}><PlaybackBar onOpenQueue={()=>{}} onListen={()=>{}} miniMode={mini} onToggleMiniPlayerAlwaysOnTop={()=>{}} onToggleMiniMode={()=>setMini(!mini)}/></footer>
   <VideoPlayer/><Toaster position="top-right" richColors closeButton/>
 </div>;
}
window.app={player:usePlayerStore,video:useVideoStore,library:useLibraryStore,desk:useDesk,language:setAppLanguage,
  load(overrides={},engine='mpv'){
    const item={...entry,...overrides};
    useLibraryStore.setState({items:[item,other],hydrated:true});
    if(item.kind==='video')return startMedia(item,[item.id,other.id]);
    useVideoStore.getState().close();
    usePlayerStore.setState({currentId:item.id,engine,progressSec:12.25,durationSec:180,status:'playing',queue:[item.id,other.id]});
  }};
app.load();
usePlayerStore.subscribe((s,p)=>{if(s.status!==p.status)bridge.events.push(s.status)});
root.render(<StrictMode><App/></StrictMode>);
`;
const server = await createServer({
  configFile: false,
  cacheDir,
  appType: 'custom',
  resolve: { alias: { '@': resolve('src') } },
  server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
  optimizeDeps: { entries: ['src/main.tsx'] },
  plugins: [
    tailwindcss(),
    {
      name: 'cast-player-lab',
      enforce: 'pre',
      load(id) {
        if (id === fixture) return jsx;
      }
    }
  ]
});
let browser;
// A silent local timeline lets Chromium exercise actual pause/seek events
// without shipping any media or requiring a codec pack.
const wav = Buffer.alloc(44 + 8000 * 2 * 180);
wav.write('RIFF');
wav.writeUInt32LE(wav.length - 8, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24);
wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(wav.length - 44, 40);
try {
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch({
    headless: true,
    channel: 'chromium',
    args: [
      '--mute-audio',
      '--disable-background-networking',
      '--disable-features=MediaRouter,DialMediaRouteProvider,CastMediaRouteProvider',
      '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1'
    ]
  });
  const page = await browser.newPage({
    locale: 'fr-FR',
    viewport: { width: 960, height: 660 },
    serviceWorkers: 'block'
  });
  const errors = [];
  page.on('response', (r) => {
    if (r.status() >= 400) console.error(r.status(), r.url());
  });
  page.on('pageerror', (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
  await page.routeWebSocket('**/*', () => {});
  page.on('console', (message) => {
    if (message.type() === 'error') console.error(message.text().slice(0, 250));
  });
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url === origin + '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module" src="/src/main.tsx"></script>'
      });
    if (url === origin + '/sample-tone.wav') {
      const range = route.request().headers().range;
      const first = Number(range?.match(/^bytes=(\d+)-/)?.[1] ?? 0);
      return route.fulfill({
        status: range ? 206 : 200,
        body: wav.subarray(first),
        contentType: 'audio/wav',
        headers: {
          'Accept-Ranges': 'bytes',
          ...(range
            ? {
                'Content-Range':
                  'bytes ' + first + '-' + (wav.length - 1) + '/' + wav.length
              }
            : {})
        }
      });
    }
    if (url.startsWith(origin + '/')) return route.continue();
    errors.push('Unexpected network request');
    return route.abort();
  });
  await page.addInitScript(() => {
    const bridge = (window.bridge = {
      calls: [],
      events: [],
      phase: 'waiting',
      position: null,
      reason: null,
      audio: {
        engine: 'mpv',
        kind: 'audio',
        path: 'C:/test/item.MP3',
        state: 'playing',
        positionMs: 12250,
        durationMs: 180000,
        volume: 80
      },
      interfaces: [
        { address: '192.168.1.3', name: 'Sans fil', kind: 'wifi' },
        { address: '10.2.0.9', name: 'Réseau filaire', kind: 'ethernet' },
        { address: '172.24.0.1', name: 'VM', kind: 'virtual' }
      ]
    });
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      unregisterCallback() {},
      convertFileSrc: () => location.origin + '/sample-tone.wav',
      async invoke(name, args) {
        if (name === 'nearby_status') {
          bridge.calls.push({ network: args.network });
          return { interfaces: bridge.interfaces };
        }
        if (name === 'desktop_cast') {
          bridge.calls.push(args.action);
          const { type } = args.action;
          if (bridge.hold === type)
            await new Promise((resolve) => {
              bridge.release = resolve;
            });
          if (bridge.reject === type) throw 'chrome';
          if (type === 'ready') bridge.phase = 'loading';
          if (type === 'stop') {
            bridge.phase = 'ended';
            bridge.reason = 'stopped';
          }
          return {
            session: 'test-session',
            id: 'recording',
            phase: bridge.phase,
            reason: bridge.reason,
            position: bridge.position
          };
        }
        if (
          name === 'player_pause' ||
          name === 'player_seek' ||
          name === 'player_play'
        ) {
          bridge.calls.push({ type: name, ...args?.payload });
          if (name === bridge.reject) throw 'Native command failed';
          if (name === bridge.hold)
            await new Promise((resolve) => {
              bridge.release = resolve;
            });
          if (name === 'player_pause') bridge.audio.state = 'paused';
          if (name === 'player_play') bridge.audio.state = 'playing';
          if (name === 'player_seek')
            bridge.audio.positionMs = args.payload.positionMs;
          return { ...bridge.audio };
        }
        if (name === 'player_state') {
          bridge.events.push('native ' + bridge.audio.state);
          return { ...bridge.audio };
        }
        if (name === 'video_prepare')
          return { path: args.path, durationSec: 180, streams: [] };
        if (name.startsWith('nearby_')) {
          bridge.calls.push({ unexpected: name });
          throw Error('Sharing must stay off');
        }
        return null;
      }
    };
  });
  await page.goto(origin + '/');
  await page.locator('.k-main-play').first().waitFor({ timeout: 20000 });
  page.setDefaultTimeout(3500);
  const bar = page.locator('.k-player .desktop-cast');
  const panel = page.locator('.desktop-cast-panel');
  const button = (re) => panel.getByRole('button', { name: re });
  const calls = () => page.evaluate(() => window.bridge.calls);
  const wait = (type) =>
    page
      .waitForFunction(
        (type) => bridge.calls.some((c) => c.type === type),
        type
      )
      .catch(async (error) => {
        console.error(
          'Missing ' + type,
          await calls(),
          await state(),
          await panel.allInnerTexts(),
          await page.evaluate(() => bridge.events)
        );
        throw error;
      });
  const snapshot = (phase, position = null, reason = null) =>
    page.evaluate((s) => Object.assign(bridge, s), { phase, position, reason });
  const state = () =>
    page.evaluate(() => {
      const s = app.player.getState();
      return [s.currentId, s.status, s.progressSec];
    });
  const reset = () =>
    page.evaluate(() => {
      Object.assign(bridge, {
        phase: 'waiting',
        position: null,
        reason: null,
        calls: [],
        reject: null,
        hold: null,
        release: null
      });
      Object.assign(bridge.audio, {
        state: 'playing',
        positionMs: 12250,
        path: 'C:/test/item.MP3'
      });
      app.load();
    });
  const start = async (trigger = bar) => {
    await trigger.click();
    await button(/Chrome/).click();
    await wait('start');
  };
  assert.deepEqual(await calls(), []);
  assert.equal(await bar.count(), 1, 'The audio player needs one Cast trigger');
  await bar.press('Enter');
  const select = panel.getByRole('combobox');
  assert.equal(await select.inputValue(), '192.168.1.3');
  assert.deepEqual(await calls(), [{ network: true }]);
  assert.match(await panel.innerText(), /HTTP/);
  await select.selectOption('172.24.0.1');
  const warning = await panel.locator('.nearby-warning').innerText();
  assert.match(warning, /Wi-Fi/);
  assert.doesNotMatch(warning, /téléphone/);
  await select.selectOption('10.2.0.9');
  await button(/Chrome/).click();
  assert.deepEqual((await calls()).slice(0, 2), [
    { network: true },
    {
      type: 'start',
      id: 'recording',
      address: '10.2.0.9',
      language: 'fr',
      discreet: false
    }
  ]);
  await wait('status');
  assert.deepEqual(await state(), ['recording', 'playing', 12.25]);
  assert.equal(
    (await calls()).some((c) => c.type === 'player_pause'),
    false
  );
  await snapshot('preparing');
  await wait('ready');
  const actions = (await calls()).filter(
    (c) => c.type === 'player_pause' || c.type === 'ready'
  );
  assert.deepEqual(actions, [
    { type: 'player_pause' },
    { type: 'ready', session: 'test-session', position: 12.25 }
  ]);
  assert.deepEqual(await state(), ['recording', 'paused', 12.25]);
  await snapshot('playing', 42.5);
  await panel.getByText('0:42', { exact: true }).waitFor();
  await button(/Arrêter/).click();
  await wait('player_seek');
  assert.deepEqual(await state(), ['recording', 'paused', 42.5]);
  assert.equal((await calls()).filter((c) => c.type === 'stop').length, 1);
  await panel.waitFor({ state: 'hidden' });

  await reset();
  await start();
  await snapshot('ended', 0, 'cancelled');
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(await state(), ['recording', 'playing', 12.25]);
  assert.equal(
    (await calls()).some((c) => c.type === 'player_seek'),
    false
  );

  await reset();
  await page.evaluate(() => {
    bridge.saved = bridge.interfaces;
    bridge.interfaces = [];
  });
  await bar.click();
  assert.equal(await button(/Chrome/).isDisabled(), true);
  await page.evaluate(() => {
    bridge.interfaces = bridge.saved;
  });
  await panel.locator('.cast-network button').click();
  await select.waitFor();
  assert.equal(await select.inputValue(), '192.168.1.3');
  assert.deepEqual(await calls(), [{ network: true }, { network: true }]);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });

  // The Windows decoder returns canonical paths even for a portable library.
  await reset();
  await page.evaluate(() => {
    Object.assign(bridge.audio, {
      state: 'paused',
      path: 'C:\\test\\item.MP3'
    });
    app.player.getState().pause();
  });
  await start();
  await snapshot('preparing');
  await wait('ready');
  assert.equal(
    (await calls()).some((c) => c.type === 'player_pause'),
    false
  );
  await snapshot('preparing');
  await wait('status');
  await page.waitForFunction(
    () => bridge.calls.filter((c) => c.type === 'status').length >= 2
  );
  assert.equal((await calls()).filter((c) => c.type === 'ready').length, 1);
  await snapshot('playing', 53.5);
  await panel.getByText('0:53', { exact: true }).waitFor();
  await snapshot('ended', null, 'finished');
  await wait('player_seek');
  assert.deepEqual(await state(), ['recording', 'paused', 53.5]);

  // Never grant a receiver access if the verified decoder playing this item
  // has changed or failed to acknowledge the pause.
  await reset();
  await page.evaluate(() => {
    bridge.audio.path = 'C:/test/next.mp3';
  });
  await start();
  await snapshot('preparing');
  await wait('stop');
  await panel.getByRole('alert').waitFor();
  assert.equal(
    (await calls()).some((c) => c.type === 'player_pause'),
    false
  );
  assert.equal(
    (await calls()).some((c) => c.type === 'ready'),
    false
  );
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await reset();
  await page.evaluate(() => {
    bridge.reject = 'player_pause';
  });
  await start();
  await snapshot('preparing');
  await wait('stop');
  await page.locator('[data-sonner-toast]').waitFor();
  assert.equal(await panel.getByRole('alert').count(), 0);
  assert.deepEqual(await state(), ['recording', 'playing', 12.25]);
  assert.equal(
    (await calls()).some((c) => c.type === 'ready'),
    false
  );
  await panel.waitFor({ state: 'hidden' });

  // Stopping while either ticket creation or native pause is pending cannot
  // leave a transfer running, nor send a late readiness acknowledgement.
  for (const hold of ['start', 'player_pause']) {
    await reset();
    await page.evaluate((hold) => {
      bridge.hold = hold;
    }, hold);
    await start();
    if (hold === 'player_pause') {
      await snapshot('preparing');
      await wait('player_pause');
    }
    await button(/Arrêter/).click();
    await page.evaluate(() => bridge.release());
    await wait('stop');
    await panel.waitFor({ state: 'hidden' });
    assert.equal((await calls()).filter((c) => c.type === 'stop').length, 1);
    assert.equal(
      (await calls()).some((c) => c.type === 'ready'),
      false
    );
  }

  await reset();
  await start();
  await snapshot('preparing');
  await wait('ready');
  await snapshot('ended', 0, 'error');
  await panel.getByRole('alert').waitFor();
  assert.deepEqual(await state(), ['recording', 'paused', 12.25]);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });

  await reset();
  await start();
  await snapshot('preparing');
  await wait('ready');
  await snapshot('playing', 66);
  await panel.getByText('1:06', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await page.locator('.k-player-options button').last().click();
  await page.setViewportSize({ width: 315, height: 82 });
  const compact = page.locator('.k-player-mini');
  await compact.getByRole('button', { name: /Arrêter la diffusion/ }).click();
  await wait('player_seek');
  assert.deepEqual(await state(), ['recording', 'paused', 66]);
  assert.equal((await calls()).filter((c) => c.type === 'stop').length, 1);
  await compact.locator('.k-player-buttons button').last().click();
  await page.setViewportSize({ width: 960, height: 660 });

  await reset();
  await start();
  await snapshot('preparing');
  await wait('ready');
  await snapshot('playing', 74);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  const timeline = page.locator('.k-player-timeline input[type=range]');
  await timeline.press('ArrowRight');
  await wait('stop');
  await wait('player_seek');
  assert.ok((await state())[2] < 14);
  assert.equal(
    (await calls()).filter((c) => c.type === 'player_seek').length,
    1
  );

  await reset();
  await start();
  await snapshot('preparing');
  await wait('ready');
  await snapshot('paused', 94.75);
  await page.evaluate(() => {
    bridge.audio.state = 'playing';
    app.player.getState().play();
  });
  await wait('stop');
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(await state(), ['recording', 'playing', 12.25]);
  assert.equal(
    (await calls()).some((c) => c.type === 'player_seek'),
    false
  );

  await reset();
  await start();
  await snapshot('preparing');
  await wait('ready');
  await snapshot('playing', 85);
  await page.evaluate(() => {
    Object.assign(bridge.audio, {
      state: 'paused',
      positionMs: 3000,
      path: 'C:/test/next.mp3'
    });
    app.player.setState({
      currentId: 'next',
      progressSec: 3,
      status: 'paused'
    });
  });
  await wait('stop');
  assert.deepEqual(await state(), ['next', 'paused', 3]);
  assert.equal(
    (await calls()).some((c) => c.type === 'player_seek'),
    false
  );

  await reset();
  await page.evaluate(() => {
    bridge.reject = 'start';
  });
  await start();
  await panel.getByRole('alert').waitFor();
  assert.match(await panel.getByRole('alert').innerText(), /Chrome/);
  assert.deepEqual(await state(), ['recording', 'playing', 12.25]);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });

  for (const item of [
    { preview: true },
    { path: 'C:/test/archive.mkv' },
    { path: 'C:/test/movie.mp4' },
    { path: 'https://example.invalid/not-a-file.mp4' }
  ]) {
    await reset();
    await page.evaluate((item) => app.load(item), item);
    await bar.click();
    await panel.getByText(/bibliothèque/).waitFor();
    assert.deepEqual(await calls(), []);
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
  }
  await reset();
  await page.evaluate(() =>
    app.load({ path: 'C:/test/music.wav' }, 'mediaElement')
  );
  await page.waitForFunction(() => !document.querySelector('audio')?.paused);
  await start();
  await snapshot('preparing');
  await wait('ready');
  assert.equal(await page.locator('audio').evaluate((el) => el.paused), true);
  assert.equal(
    (await calls()).some((c) => c.type === 'player_pause'),
    false
  );
  await snapshot('ended', 48.2, 'stopped');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(
    await page.locator('audio').evaluate((el) => el.currentTime),
    48.2
  );

  await reset();
  await page.evaluate(() =>
    app.load({ kind: 'video', path: 'C:/test/movie.mp4' })
  );
  const video = page.locator('video.kava-video');
  await page.waitForFunction(
    () =>
      app.player.getState().engine === 'video' &&
      app.player.getState().status === 'playing'
  );
  await video.evaluate((el) => (el.currentTime = 25));
  const screen = page.locator('.video-header .desktop-cast');
  await page.setViewportSize({ width: 800, height: 560 });
  await start(screen);
  const area = await page.locator('.video-screen').boundingBox();
  const popup = await panel.boundingBox();
  assert.ok(popup.x >= area.x && popup.x + popup.width <= area.x + area.width);
  await snapshot('preparing');
  await wait('ready');
  assert.ok((await calls()).find((c) => c.type === 'ready').position >= 25);
  assert.equal(await video.evaluate((el) => el.paused), true);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => app.video.getState().mode), 'viewer');
  await page.evaluate(() => app.video.getState().setMode('bar'));
  await snapshot('playing', 71.25);
  await bar.click();
  await panel.getByText('1:11', { exact: true }).waitFor();
  assert.equal((await calls()).filter((c) => c.type === 'ready').length, 1);
  assert.equal((await calls()).filter((c) => c.network).length, 1);
  await button(/Arrêter/).click();
  await panel.waitFor({ state: 'hidden' });
  await page.waitForFunction(
    () => document.querySelector('video').currentTime === 71.25
  );
  assert.equal(await video.evaluate((el) => el.paused), true);
  await page.evaluate(() => {
    Object.assign(bridge, {
      calls: [],
      phase: 'waiting',
      reason: null,
      position: null
    });
  });
  await start();
  await snapshot('preparing');
  await wait('ready');
  await page.evaluate(() => app.video.getState().close());
  await wait('stop');
  assert.equal((await state())[1], 'idle');

  await reset();
  await bar.click();
  await panel.getByText('Océan & Lune', { exact: true }).waitFor();
  await page.evaluate(() => app.desk.setState({ discreet: true }));
  await panel.getByText('Titre masqué', { exact: true }).waitFor();
  assert.ok(!(await panel.innerText()).includes('Océan'));
  await button(/Chrome/).click();
  assert.equal((await calls()).find((c) => c.type === 'start').discreet, true);
  await button(/Arrêter/).click();
  await panel.waitFor({ state: 'hidden' });
  await page.evaluate(() => app.desk.setState({ discreet: false }));
  for (const language of [
    'fr',
    'en',
    'de',
    'it',
    'es',
    'pt-BR',
    'id',
    'ar',
    'zh-Hans',
    'tr'
  ]) {
    await page.evaluate((language) => app.language(language), language);
    await page.setViewportSize({ width: 420, height: 500 });
    await bar.click();
    await select.waitFor();
    const labels = await panel.innerText();
    assert.match(labels, /HTTP/);
    assert.doesNotMatch(labels, /cast\.[a-z]/);
    assert.equal(
      await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 2),
      true,
      language
    );
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
  }
  assert.deepEqual(errors, []);
  console.log('Desktop Cast UI passed.');
} finally {
  await browser?.close();
  await server.close();
}
