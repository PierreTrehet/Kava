// Run only with the isolated debug build. No synthetic keystrokes or real shortcuts
// are sent to the Windows desktop. Probe a collision using two test processes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { startLab, until } from './windows-lab.mjs';

const lab = await startLab();
const probe = async (key, work) => {
  const hold = spawn(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      String.raw`
  Add-Type -Name KavaTest -Namespace Desktop -MemberDefinition '
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    public static extern bool RegisterHotKey(System.IntPtr w,int id,uint mods,uint key);
    [System.Runtime.InteropServices.DllImport("user32.dll")]
    public static extern bool UnregisterHotKey(System.IntPtr w,int id);
  '
  if(-not [Desktop.KavaTest]::RegisterHotKey([IntPtr]::Zero,215,7,${key})){
    [Console]::WriteLine("unavailable")
    exit 0
  }
  try {
    [Console]::WriteLine("reserved")
    [void][Console]::ReadLine()
  } finally {
    [void][Desktop.KavaTest]::UnregisterHotKey([IntPtr]::Zero,215)
  }
 `
    ],
    { windowsHide: true, cwd: lab.dir }
  );
  let reply = '';
  hold.stdout.on('data', (c) => {
    reply += c.toString();
  });
  hold.stdin.on('error', () => {});
  try {
    await until(
      () => reply.includes('\n'),
      'Windows did not reply to the shortcut probe',
      8000
    );
    await work(reply.trim() === 'reserved');
  } finally {
    hold.stdin.end('\n');
    if (hold.exitCode === null) await once(hold, 'exit');
  }
};
try {
  let page = await lab.start();
  const status = async (options = null) =>
    page.evaluate(
      (options) =>
        window.__TAURI_INTERNALS__.invoke('desktop_options', { options }),
      options
    );
  const disabled = { preset: 'off', quick: false };
  const enabled = { preset: 'function', quick: false };
  assert.deepEqual(await status(), {
    options: { preset: 'off', quick: true },
    tray: false,
    conflict: null
  });
  assert.deepEqual((await status(disabled)).options, disabled);
  await assert.rejects(status({ preset: 'unsupported', quick: true }));
  assert.deepEqual((await status()).options, disabled);
  await lab.stop();
  page = await lab.start();
  assert.deepEqual((await status()).options, disabled);
  console.log(
    'OK opt-in only, invalid setting ignored, preference restored, normal launch has no tray'
  );
  await probe(118, async (held) => {
    // F7
    assert.ok(held, 'Ctrl Alt Shift F7 is already in use on this test PC');
    const collision = await status(enabled);
    assert.equal(collision.conflict, 'Ctrl+Alt+Shift+F7');
    assert.equal(collision.options.preset, 'off');
    await probe(116, (free) =>
      assert.ok(free, 'F5 remained registered after collision')
    );
  });
  console.log(
    'OK conflict after two successful reservations releases the entire preset'
  );
  try {
    const success = await status(enabled);
    assert.equal(success.conflict, null);
    assert.deepEqual(success.options, enabled);
    await probe(118, (free) => assert.equal(free, false));
  } finally {
    await status(disabled);
  }
  await probe(118, (free) => assert.ok(free));
  console.log(
    'OK registration after conflict, verified ownership and release on disable'
  );
} finally {
  await lab.dispose();
}
