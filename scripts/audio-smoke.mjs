// Exercise the same Windows named pipe protocol as the Rust audio controller.
// Silence is intentional. This test never changes system volume or plays to a device.
import { strict as assert } from 'node:assert';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createConnection } from 'node:net';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const tools = resolve('src-tauri/resources/bin/win-x64');
const pipe = '\\\\.\\pipe\\kava-mpv-test-' + randomUUID();
const mpv = spawn(
  join(tools, 'mpv.exe'),
  [
    '--no-terminal',
    '--no-config',
    '--no-ytdl',
    '--load-scripts=no',
    '--access-references=no',
    '--quiet',
    '--idle=yes',
    '--keep-open=yes',
    '--force-window=no',
    '--no-video',
    '--pause',
    '--ao=null',
    '--input-ipc-server=' + pipe
  ],
  { windowsHide: true, cwd: tools, stdio: 'ignore' }
);
let error;
mpv.on('error', (e) => {
  error = e;
});
let connection;
try {
  for (let i = 0; i < 80; i++) {
    if (error) throw error;
    assert.equal(mpv.exitCode, null, 'mpv failed to start');
    const socket = createConnection(pipe);
    try {
      await once(socket, 'connect');
      connection = socket;
      break;
    } catch {
      socket.destroy();
      await delay(50);
    }
  }
  assert(connection, 'mpv did not open the test pipe');
  const pending = new Map();
  const lines = createInterface({ input: connection, crlfDelay: Infinity });
  lines.on('line', (line) => {
    const msg = JSON.parse(line);
    const complete = pending.get(msg.request_id);
    if (complete) {
      pending.delete(msg.request_id);
      complete(msg);
    }
  });
  let id = 0;
  const batch = async (...commands) => {
    const messages = commands.map((command) => ({ command, request_id: ++id }));
    const requests = messages.map(
      (msg) =>
        new Promise((ok, fail) => {
          const timer = setTimeout(() => fail(new Error('No reply to ' + JSON.stringify(msg.command))), 3000);
          pending.set(msg.request_id, (res) => {
            clearTimeout(timer);
            ok(res);
          });
        })
    );
    connection.write(messages.map((m) => JSON.stringify(m) + '\n').join(''));
    return Promise.all(requests);
  };
  const ok = async (...cmd) => {
    for (const reply of await batch(...cmd)) assert.equal(reply.error, 'success', JSON.stringify(reply));
  };
  const state = async () =>
    (
      await batch(
        ...['time-pos', 'duration', 'pause', 'eof-reached', 'seeking'].map((key) => ['get_property', key])
      )
    ).map((r) => r.data);
  const until = async (test) => {
    for (let i = 0; i < 75; i++) {
      const values = await state();
      if (test(values)) return values;
      await delay(40);
    }
    assert.fail('Unexpected state ' + JSON.stringify(await state()));
  };
  const sample = resolve('public/sample-tone.wav');
  for (let i = 0; i < 2; i++) {
    await ok(
      ['loadfile', sample, 'replace'],
      ['set_property', 'pause', true],
      ['set_property', 'volume', 22]
    );
    await until(([, duration, paused, ended]) => duration === 1 && paused && !ended);
    await ok(['set_property', 'pause', false]);
    await until(([position, , paused]) => position > 0.05 && !paused);
    await ok(['set_property', 'pause', true]);
    await ok(['seek', 0.55, 'absolute+exact']);
    // The null output holds up to 200 ms of queued audio. The Rust test
    // checks the paused cursor, this one checks the actual resumed clock.
    await until(([, , paused, , seeking]) => paused && seeking === false);
    const seekStart = performance.now();
    await ok(['set_property', 'pause', false]);
    await until(([position, , paused]) => position >= 0.55 && position < 0.8 && !paused);
    assert(performance.now() - seekStart < 350, 'seek resumed from the wrong position');
    await until(([, , paused, ended]) => paused && ended);
  }
  await ok(['stop']);
  await until(([pos]) => pos == null);
  // A file-local start avoids racing a seek against asynchronous loading.
  await ok(['loadfile', sample, 'replace', -1, { start: '0.500' }], ['set_property', 'pause', true]);
  await until(([, duration, paused, ended, seeking]) => duration === 1 && paused && !ended && !seeking);
  const resumeStart = performance.now();
  await ok(['set_property', 'pause', false]);
  const [resumeTime] = await until(([pos, , paused]) => pos != null && !paused && pos >= 0.49);
  assert(performance.now() - resumeStart < 350 && resumeTime < 0.8, 'wrong playback position after resume');
  await ok(['set_property', 'pause', true]);
  await ok(['loadfile', sample, 'replace']);
  await until(
    ([pos, duration, paused, ended]) => pos != null && pos < 0.05 && duration === 1 && paused && !ended
  );
  await ok(['stop']);
  console.log('OK resume from a bookmark, next load starts at zero');
  const fixtures = await mkdtemp(join(tmpdir(), 'kava-audio-'));
  const formats = {
    wav: [],
    mp3: [],
    flac: [],
    opus: [],
    ogg: [],
    m4a: [],
    aac: [],
    wma: [],
    aiff: [],
    aif: [],
    oga: ['-c:a', 'libvorbis'],
    mka: ['-c:a', 'flac'],
    m4b: ['-c:a', 'aac', '-f', 'ipod'],
    alac: ['-c:a', 'alac', '-f', 'ipod']
  };
  try {
    for (const [ext, args] of Object.entries(formats)) {
      const path = join(fixtures, 'Été à Kaua’i.' + ext);
      execFileSync(join(tools, 'ffmpeg.exe'), ['-v', 'error', '-nostdin', '-i', sample, ...args, path], {
        windowsHide: true,
        cwd: fixtures,
        timeout: 10000
      });
      await ok(['loadfile', path, 'replace'], ['set_property', 'pause', false]);
      await until(
        ([pos, duration, paused, ended]) =>
          duration > 0.8 && duration < 1.3 && pos > 0.05 && !paused && !ended
      );
      const [current, codec] = await batch(['get_property', 'path'], ['get_property', 'audio-codec-name']);
      assert.equal(current.data, path, ext);
      assert.ok(codec.data, ext);
      await ok(['stop']);
      await until(([pos]) => pos == null);
      console.log('Decoded', ext, codec.data);
    }
  } finally {
    await rm(fixtures, { recursive: true, force: true, maxRetries: 3 });
  }
  console.log('OK mpv, batched IPC, play, pause, seek, EOF and next track with null audio output');
} finally {
  connection?.destroy();
  if (mpv.pid && mpv.exitCode === null) {
    const exited = once(mpv, 'exit');
    mpv.kill();
    await exited;
  }
}
