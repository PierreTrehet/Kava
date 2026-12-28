// Test the manual helper on an isolated filesystem. Replace only its registry
// adapter and require that the resulting fixture cannot access HKCU.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import path from 'node:path';

const source = readFileSync(
  path.resolve(
    process.env.KAVA_TEST_CHROME_PACKAGE || '.',
    'scripts/connect-chrome.ps1'
  ),
  'utf8'
);
const fragment = /# BEGIN registry adapter[\s\S]*?# END registry adapter/;
assert.match(
  source,
  fragment,
  'Restore the previous owned registration when unlinking'
);
const script = source.replace(
  fragment,
  String.raw`
$fixturePath=Join-Path $dir 'registry.fixture'
function Read-KavaRegistration {
    if (Test-Path -LiteralPath $fixturePath) {
        return [System.IO.File]::ReadAllText($fixturePath)
    }
}
function Write-KavaRegistration([string]$path) {
    [System.IO.File]::WriteAllText($fixturePath,$path)
}
function Remove-KavaRegistration {
    if (Test-Path -LiteralPath $fixturePath) { Remove-Item -LiteralPath $fixturePath }
}
`
);
assert.doesNotMatch(
  script,
  /HKCU|HKEY_|registry::|nativeMessagingHosts|Microsoft\.Win32|reg\.exe/i
);
const parent = path.resolve(
  process.env.KAVA_CHROME_TEST_OUTPUT || 'target/chrome-tests'
);
mkdirSync(parent, { recursive: true });
const root = mkdtempSync(path.join(parent, 'manual-'));
const test = path.join(root, 'fixture.ps1');
writeFileSync(test, script);
const dir = path.join(root, 'Kava', 'Chrome');
const host = path.join(dir, 'host.json');
const previous = path.join(dir, 'previous.json');
const registry = path.join(dir, 'registry.fixture');
const read = () => JSON.parse(readFileSync(host, 'utf8'));
const fake = (name) => {
  const parent = path.join(root, name);
  mkdirSync(parent);
  const exe = path.join(parent, 'Kava.exe');
  writeFileSync(exe, 'application');
  return exe;
};
const first = fake('A');
const second = fake('B');
const execute = (...args) =>
  execFileSync(
    process.argv.includes('--windows-powershell') ? 'powershell.exe' : 'pwsh',
    ['-NoProfile', '-NonInteractive', '-File', test, ...args],
    {
      cwd: root,
      env: { ...process.env, LOCALAPPDATA: root },
      stdio: 'pipe',
      windowsHide: true
    }
  );
execute('-KavaExe', first);
assert.equal(read().path, first);
assert.equal(readFileSync(registry, 'utf8'), host);
// Kava 0.5.0 used join("Kava/Chrome") on Windows. The fallback must accept
// that exact host with mixed separators and rewrite it on an explicit link.
const legacyHost = path.join(root, 'Kava') + '/Chrome\\host.json';
writeFileSync(registry, legacyHost);
execute('-KavaExe', second);
assert.equal(readFileSync(registry, 'utf8'), host);
execute('-KavaExe', second);
assert.equal(read().path, second);
assert.equal(JSON.parse(readFileSync(previous, 'utf8')).path, first);
execute('-Disconnect');
assert.equal(read().path, first);
assert.equal(readFileSync(registry, 'utf8'), host);
assert.ok(!existsSync(previous));
writeFileSync(registry, legacyHost);
execute('-Disconnect');
assert.ok(!existsSync(host));
assert.ok(!existsSync(registry));
assert.ok(existsSync(first) && existsSync(second));
execute('-KavaExe', second);
writeFileSync(registry, path.join(root, 'unknown.json'));
assert.throws(() => execute('-Disconnect'));
assert.throws(() => execute('-KavaExe', first));
assert.equal(read().path, second);
writeFileSync(registry, host);
writeFileSync(
  host,
  JSON.stringify({
    name: 'different',
    type: 'stdio',
    allowed_origins: [],
    path: first
  })
);
assert.throws(() => execute('-Disconnect'));
assert.throws(() => execute('-KavaExe', second));
assert.equal(read().name, 'different');
console.log(
  'Kava · Enregistrement manuel, déplacement et restauration testés sur registre de substitution.'
);
