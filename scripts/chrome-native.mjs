// Isolated Windows debug integration. No HKCU registration, no personal
// profiles, no opening a desktop window. Exercise the real framed stdio path
// through a Playwright binding in the disposable extension target only.
import assert from 'node:assert/strict';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
  writeFileSync,
  unlinkSync
} from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const chromeOrigin = 'chrome-extension://lggmppheocpgaofkknaoaaioiegmpgcn/';
const unsafeForTests = new Set([
  'play',
  'instagram',
  'show',
  'wake',
  'transfers'
]);
function verifyDebug(exe) {
  const fd = openSync(exe, 'r');
  const block = Buffer.alloc(1024 * 256);
  const markers = new Set([
    'KAVA_CHROME_ISOLATED_BRIDGE',
    'KAVA_TEST_DATA_DIR'
  ]);
  let tail = Buffer.alloc(0);
  try {
    while (markers.size) {
      const size = readSync(fd, block, 0, block.length, null);
      if (!size) break;
      const part = Buffer.concat([tail, block.subarray(0, size)]);
      for (const marker of markers)
        if (part.includes(marker)) markers.delete(marker);
      tail = part.subarray(-40);
    }
  } finally {
    closeSync(fd);
  }
  assert.equal(
    markers.size,
    0,
    'Recompile Kava en mode debug avec le pont de test isolé.'
  );
}

// No arbitrary data directory can be passed to this runner. Only the interop
// test's temporary profile, created by Rust, can be reused across processes.
function labProfile(folder) {
  const lab = realpathSync(folder);
  assert.equal(path.dirname(lab), realpathSync('target'));
  assert.match(path.basename(lab), /^nearby-lab-[a-f0-9]{32}$/);
  const avd = readFileSync(path.join(lab, 'isolated.emulator'), 'utf8').trim();
  assert.match(avd, /^KavaNearbyQA5[012]$/);
  const part = readFileSync(path.join(lab, 'chrome.profile'), 'utf8');
  assert.match(part, /^native-[A-Za-z0-9_-]+$/);
  const data = path.join(lab, part);
  assert.equal(realpathSync(data), data);
  assert.equal(
    realpathSync(path.join(data, 'kava.db')),
    path.join(data, 'kava.db')
  );
  assert.ok(!existsSync(path.join(data, 'Chrome')));
  return data;
}

export async function isolatedDesktop(nearbyLab) {
  assert.equal(process.platform, 'win32', 'Windows x64 requis');
  const source = path.resolve(
    process.env.CARGO_TARGET_DIR || 'src-tauri/target',
    'debug/kava.exe'
  );
  verifyDebug(source);
  const parent = path.resolve('target/livraisons/test-chrome-natif');
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(path.join(parent, 'run-'));
  const exe = path.join(root, 'Kava.exe');
  const data = nearbyLab ? labProfile(nearbyLab) : path.join(root, 'data');
  const dir = path.join(data, 'Chrome');
  const temp = path.join(root, 'temp');
  const profile = path.join(root, 'profil');
  const media = path.resolve('src-tauri/resources/bin/win-x64');
  const clip = path.join(root, 'clip.mp4');
  for (const path of [dir, temp, profile]) mkdirSync(path, { recursive: true });
  copyFileSync(source, exe);
  const loader = path.join(path.dirname(source), 'WebView2Loader.dll');
  if (existsSync(loader))
    copyFileSync(loader, path.join(root, 'WebView2Loader.dll'));
  const host = path.join(dir, 'host.json');
  writeFileSync(
    host,
    JSON.stringify({
      name: 'com.kava.desktop',
      path: exe,
      type: 'stdio',
      allowed_origins: [chromeOrigin]
    })
  );
  writeFileSync(path.join(dir, 'bridge.id'), randomUUID());
  writeFileSync(path.join(dir, 'registry.fixture'), host);
  const env = {
    ...process.env,
    KAVA_TEST_DATA_DIR: data,
    KAVA_CHROME_ISOLATED_BRIDGE: '1',
    WEBVIEW2_USER_DATA_FOLDER: path.join(root, 'webview2'),
    TMP: temp,
    TEMP: temp,
    USERPROFILE: profile,
    HOME: profile,
    LOCALAPPDATA: profile,
    APPDATA: profile,
    NO_PROXY: 'localhost,127.0.0.1'
  };
  const options = { cwd: root, windowsHide: true, env };
  const visual = [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=10',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=420:sample_rate=44100',
    '-t',
    '2',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac'
  ];
  const ffmpeg = (args, cwd = root) =>
    execFileSync(path.join(media, 'ffmpeg.exe'), [...visual, ...args], {
      ...options,
      cwd
    });
  ffmpeg(['-movflags', '+faststart', clip]);
  mkdirSync(path.join(root, 'dash'));
  ffmpeg(
    ['-f', 'dash', '-use_template', '1', '-use_timeline', '0', 'film.mpd'],
    path.join(root, 'dash')
  );
  assert.ok(
    readdirSync(path.join(root, 'dash')).filter((name) => name.endsWith('.m4s'))
      .length >= 4
  );

  function fixtures(streams) {
    for (const name of readdirSync(path.join(root, 'dash'))) {
      const mime = name.endsWith('.mpd') ? 'application/dash+xml' : 'video/mp4';
      streams.set('/dash/' + name, [
        mime,
        readFileSync(path.join(root, 'dash', name))
      ]);
    }
    const mime = 'application/vnd.apple.mpegurl';
    streams.set('/private.m3u8', [
      mime,
      '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="unused"\n#EXTINF:2,\n360.ts\n#EXT-X-ENDLIST\n'
    ]);
    streams.set('/live.m3u8', [
      mime,
      '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\n360.ts\n'
    ]);
    streams.set('/master-locked.m3u8', [
      mime,
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=340000\nnested/level.m3u8\n'
    ]);
    streams.set('/nested/level.m3u8', [
      mime,
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=340000\n../private.m3u8\n'
    ]);
    streams.set('/master-live.m3u8', [
      mime,
      '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Essai, français",URI="live.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=340000,AUDIO="audio"\n360.m3u8\n'
    ]);
  }
  function send(message, origin = chromeOrigin) {
    assert.ok(
      !unsafeForTests.has(message.action),
      'Cette commande pourrait ouvrir Kava.'
    );
    const body = Buffer.from(JSON.stringify(message));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(body.length);
    return new Promise((resolve, reject) => {
      const request = execFile(
        exe,
        [origin],
        {
          ...options,
          encoding: 'buffer',
          timeout: 160000,
          maxBuffer: 1024 * 1024
        },
        (err, out) => {
          if (err) return reject(err);
          try {
            if (origin !== chromeOrigin) {
              assert.equal(out.length, 0, 'Origine inconnue');
              return resolve(null);
            }
            assert.ok(out.length > 4);
            assert.equal(out.readUInt32LE(), out.length - 4);
            resolve(JSON.parse(out.subarray(4)));
          } catch (error) {
            reject(error);
          }
        }
      );
      request.stdin.on('error', reject);
      request.stdin.end(Buffer.concat([header, body]));
    });
  }
  let processHandle;
  async function start() {
    processHandle = spawn(exe, ['--chrome-background'], {
      ...options,
      stdio: 'ignore'
    });
    await once(processHandle, 'spawn');
    for (let i = 0; i < 50; i++) {
      assert.equal(
        processHandle.exitCode,
        null,
        'Kava a quitté le mode arrière-plan'
      );
      const result = await send({ action: 'ping' });
      if (result.ok) {
        assert.equal(result.protocol, 2);
        assert.equal(result.tray, true);
        return result.session;
      }
      await delay(150);
    }
    assert.fail('Le pont isolé ne répond pas');
  }
  async function stop() {
    const child = processHandle;
    processHandle = null;
    if (child && child.exitCode === null) {
      const closed = once(child, 'exit');
      child.kill();
      await closed;
    }
  }
  try {
    assert.deepEqual(await send({ action: 'ping' }), { error: 'offline' });
    assert.equal(
      await send(
        { action: 'ping' },
        'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/'
      ),
      null
    );
    const session = await start();
    console.log(
      'Kava debug · Démarrage masqué, protocole et origine vérifiés.'
    );
    return {
      data,
      clip,
      send,
      fixtures,
      async restart() {
        await stop();
        const newSession = await start();
        assert.notEqual(newSession, session);
      },
      async close() {
        await stop();
        if (
          path.dirname(root) === parent &&
          path.dirname(exe) === root &&
          existsSync(exe)
        )
          unlinkSync(exe);
      }
    };
  } catch (error) {
    await stop();
    if (
      path.dirname(root) === parent &&
      path.dirname(exe) === root &&
      existsSync(exe)
    )
      unlinkSync(exe);
    throw error;
  }
}

export async function attachBridge({
  call,
  evaluate,
  root,
  sessionId,
  desktop
}) {
  const binding = 'kavaFixture';
  await call('Runtime.addBinding', { name: binding });
  await call('Runtime.enable', {});
  root.on('Target.receivedMessageFromTarget', (event) => {
    if (event.sessionId !== sessionId) return;
    const { method, params } = JSON.parse(event.message);
    if (method !== 'Runtime.bindingCalled' || params.name !== binding) return;
    const { id, message } = JSON.parse(params.payload);
    void desktop
      .send(message)
      .then(async (result) => {
        await evaluate(
          'window.resolveFixture(' + id + ',' + JSON.stringify(result) + ')'
        );
      })
      .catch((error) => {
        console.error(error);
        process.exitCode = 1;
      });
  });
  await evaluate(
    '(' +
      function () {
        const pending = new Map();
        let count = 0;
        window.resolveFixture = (id, result) => {
          pending.get(id)?.(result);
          pending.delete(id);
        };
        chrome.runtime.sendNativeMessage = (_host, message) =>
          new Promise((resolve) => {
            const id = ++count;
            pending.set(id, resolve);
            window.kavaFixture(JSON.stringify({ id, message }));
          });
        document.getElementById('retry').click();
      } +
      ')()'
  );
}

export async function verifyLibrary({
  desktop,
  origin,
  db,
  evaluate,
  shot,
  until
}) {
  const { send, data } = desktop;
  const settings = await send({ action: 'settings' });
  assert.equal(settings.ok, true);
  assert.deepEqual(settings.folders, []);
  assert.deepEqual(settings.playlists, []);
  const versions = await send({ action: 'versions' });
  assert.equal(versions.supported, '1.2.1');
  for (const key of ['ytDlp', 'ffmpeg', 'ffprobe', 'app'])
    assert.match(versions[key], /^\d[\d.]+$/);
  const output = path.join(data, 'test-video');
  mkdirSync(output);
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO library_playlists(id,name,item_ids,created_at,updated_at) VALUES(?,?,?,?,?)'
  ).run('list-private', 'Parcours', '[]', now, now);
  db.prepare(
    'INSERT INTO library_folders(id,name,kind,path,created_at,updated_at) VALUES(?,?,?,?,?,?)'
  ).run('folder-private', 'Essais', 'video', output, now, now);
  const profile = {
    id: 'pc-only',
    name: 'Séjour',
    kind: 'video',
    height: 360,
    bitrate: null,
    format: 'mp4',
    playlistId: 'list-private',
    folderId: 'folder-private',
    fallback: 'lower'
  };
  db.prepare(
    'INSERT OR REPLACE INTO library_options(key,value) VALUES(?,?)'
  ).run('profiles', JSON.stringify([profile]));
  const prefs = await send({ action: 'settings' });
  assert.doesNotMatch(
    JSON.stringify(prefs),
    /private|pc-only|test-video|[A-Z]:[\\/]/i
  );
  const { playlist, folder } = prefs.profiles[0];
  assert.equal(folder, prefs.folders[0].id);
  assert.equal(playlist, prefs.playlists[0].id);
  const pick = await evaluate(
    'document.querySelector(".row input").id.slice(6)'
  );
  assert.ok(pick.length > 10);
  const item = { ticket: pick, target: 'video' };
  assert.deepEqual(
    await send({
      action: 'queue',
      items: [item],
      destination: { video: 'folder-private' }
    }),
    { error: 'destination' }
  );
  assert.deepEqual(
    await send({
      action: 'queue',
      items: [item],
      destination: { audio: folder }
    }),
    { error: 'destination' }
  );
  assert.deepEqual(
    await send({
      action: 'savepage',
      url: origin + '/clip.mp4?access_token=secret',
      title: 'Test',
      kind: 'video'
    }),
    { error: 'address' }
  );
  for (const [name, error] of [
    ['private', 'protected'],
    ['live', 'live'],
    ['master-locked', 'protected'],
    ['master-live', 'live']
  ]) {
    assert.deepEqual(
      await send({ action: 'analyze', url: origin + '/' + name + '.m3u8' }),
      { error }
    );
  }
  const dash = await send({
    action: 'analyze',
    url: origin + '/dash/film.mpd'
  });
  assert.equal(dash.items?.[0]?.stream, 'dash', JSON.stringify(dash));
  assert.equal(dash.items[0].audio, true);
  assert.equal(dash.items[0].video, true);
  assert.deepEqual(dash.items[0].heights, [360]);
  for (const key of ['formats', 'url', 'videoId', 'path', 'selector']) {
    assert.ok(!Object.hasOwn(dash.items[0], key));
  }
  const before = await send({
    action: 'analyze',
    url: origin + '/post',
    player: 1,
    players: 3
  });
  assert.equal(before.error, 'ambiguous');
  const ordinal = await send({
    action: 'analyze',
    url: origin + '/post',
    player: 2,
    players: 2
  });
  assert.deepEqual(ordinal, { error: 'ambiguous' });
  assert.deepEqual(
    await send({
      action: 'analyze',
      url: origin + '/post',
      player: 1,
      players: 1
    }),
    { error: 'ambiguous' }
  );
  assert.equal(
    (
      await send({
        action: 'analyze',
        url: origin + '/clip.mp4',
        player: 1,
        players: 1
      })
    ).items?.length,
    1
  );
  const second = await send({
    action: 'analyze',
    url: origin + '/post',
    players: 0
  });
  assert.deepEqual(
    second.items.map((t) => t.part),
    [1, 2]
  );
  assert.ok(!Object.hasOwn(second.items[0], 'formats'));
  assert.ok(!Object.hasOwn(second.items[0], 'url'));
  await evaluate('document.querySelector(".row .audition").click()');
  await until(
    () =>
      evaluate(
        '!!document.querySelector("video.clip")?.muted && document.querySelector("video.clip").readyState>1'
      ),
    30000
  );
  assert.ok(
    await evaluate(
      'document.querySelector("video.clip").src.startsWith("data:video/webm;base64,")'
    )
  );
  await shot('natif-apercu');
  await evaluate('document.querySelector(".row .audition").click()');
  assert.equal(await evaluate('document.querySelector("video.clip")'), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM downloads').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM saved_links').get().n, 0);
  assert.deepEqual(
    (await send({ action: 'save', playlist, items: [item] })).results,
    ['saved']
  );
  const saved = db.prepare('SELECT id,url FROM saved_links').get();
  assert.equal(saved.url, origin + '/clip.mp4');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM downloads').get().n, 0);
  assert.deepEqual(
    JSON.parse(
      db.prepare('SELECT item_ids FROM library_playlists').get().item_ids
    ),
    [saved.id]
  );
  await evaluate('document.querySelector("#options").click()');
  await until(() =>
    evaluate('document.querySelector("#profile").options.length===2')
  );
  await evaluate(
    '(()=>{const field=document.querySelector("#folder-video");field.selectedIndex=1;field.dispatchEvent(new Event("change",{bubbles:true}));document.querySelector("#apply").click()})()'
  );
  console.log(
    'Kava debug · Profil, playlist, dossier, lien seul, aperçu muet, lecteurs multiples, HLS protégé, direct et DASH vérifiés.'
  );
  return { playlist, folder, saved, item, output, dash: dash.items[0] };
}

export async function verifyResults({
  desktop,
  origin,
  db,
  history,
  fixtures,
  until
}) {
  const { send, data } = desktop;
  const { item, playlist, folder, output, saved, dash } = fixtures;
  const job = db
    .prepare('SELECT id,path FROM downloads WHERE url=?')
    .get(saved.url);
  assert.equal(job.id, saved.id);
  assert.equal(path.dirname(job.path), output);
  assert.ok(history.length > 10);
  const receipt = await until(async () => {
    const result = await send({ action: 'receipt', id: history });
    return result.verified?.length === 3 && result;
  }, 30000);
  assert.equal(receipt.finished, 3);
  assert.equal(receipt.pending, 0);
  assert.equal(receipt.verified[2].file.height, 360);
  assert.equal(receipt.verified[2].file.audio, true);
  assert.ok(receipt.verified[1].file.bitrate > 180);
  db.prepare('UPDATE downloads SET queue_hidden=1 WHERE id=?').run(job.id);
  const track = (await send({ action: 'analyze', url: saved.url })).items[0];
  assert.deepEqual(track.copies, { audio: false, video: true });
  assert.deepEqual((await send({ action: 'queue', items: [item] })).results, [
    'duplicate'
  ]);
  assert.deepEqual(
    await send({
      action: 'classify',
      ticket: track.ticket,
      target: 'video',
      playlist
    }),
    { ok: true }
  );
  const catalog = await send({
    action: 'queue',
    items: [{ target: 'video', ticket: dash.ticket, quality: 360 }],
    destination: { video: folder, playlist }
  });
  assert.deepEqual(catalog.results, ['queued']);
  const dashJob = await until(() => {
    const job = db
      .prepare('SELECT id,status,path FROM downloads WHERE url=?')
      .get(origin + '/dash/film.mpd');
    return job && ['error', 'done'].includes(job.status) && job;
  }, 45000);
  assert.equal(dashJob.status, 'done');
  assert.ok(statSync(dashJob.path).size > 0);
  const dashReceipt = await send({ action: 'receipt', id: catalog.receipt });
  assert.equal(dashReceipt.verified[0].file.height, 360);
  assert.equal(dashReceipt.verified[0].file.audio, true);
  const getList = () =>
    JSON.parse(
      db.prepare('SELECT item_ids FROM library_playlists').get().item_ids
    );
  await until(() => getList().includes(dashJob.id));
  assert.ok(getList().includes(job.id));
  for (const row of db
    .prepare("SELECT path FROM downloads WHERE status='done'")
    .all()) {
    assert.ok(
      path.resolve(row.path).startsWith(data + path.sep),
      'Les médias doivent rester dans le profil de test'
    );
  }
  await desktop.restart();
  assert.deepEqual((await send({ action: 'queue', items: [item] })).results, [
    'expired'
  ]);
  assert.equal((await send({ action: 'receipt', id: history })).finished, 3);
  assert.equal(
    (await send({ action: 'receipt', id: catalog.receipt })).finished,
    1
  );
  assert.notEqual(
    (await send({ action: 'settings' })).profiles[0].folder,
    folder
  );
  console.log(
    'Kava debug · Réutilisation de fiche, reçus distincts, copie après nettoyage de l’historique, destination DASH, playlist, son et redémarrage vérifiés.'
  );
}
