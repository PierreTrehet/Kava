import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(import.meta.dirname, '..');

// Validate configuration before preparing tools. Secrets never become CLI
// arguments, Vite variables, checked-in files, or values in the app config.
export function buildOptions(env, required = false) {
  const pubkey = env.KAVA_UPDATER_PUBLIC_KEY?.trim();
  const hasPrivate = Boolean(env.TAURI_SIGNING_PRIVATE_KEY?.trim());
  if (!pubkey && !hasPrivate && !required) return null;
  if (!pubkey || !hasPrivate)
    throw new Error(
      'Set both KAVA_UPDATER_PUBLIC_KEY and TAURI_SIGNING_PRIVATE_KEY to sign a release.'
    );
  const text = Buffer.from(pubkey, 'base64').toString('utf8').trim();
  if (
    !/^untrusted comment: minisign public key: [0-9A-F]+\r?\n[A-Za-z0-9+/]+=*$/i.test(
      text
    ) ||
    Buffer.from(pubkey, 'base64').toString('base64') !== pubkey
  ) {
    throw new Error(
      'KAVA_UPDATER_PUBLIC_KEY must be the contents of the Tauri .pub file.'
    );
  }
  return {
    bundle: { createUpdaterArtifacts: true },
    plugins: { updater: { pubkey } }
  };
}

function build() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('Build the x64 installer from Windows.');
  const config = buildOptions(process.env, process.argv.includes('--signed'));
  const args = ['build'];
  if (config) args.push('--config', JSON.stringify(config));
  else
    console.warn(
      'Unsigned local bundle. Automatic Kava installation is disabled for this build.'
    );
  args.push('--', '--locked');
  const options = { cwd: root, windowsHide: true, stdio: 'inherit' };
  const env = { ...process.env };
  delete env.TAURI_SIGNING_PRIVATE_KEY;
  delete env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
  execFileSync(
    process.execPath,
    [join(root, 'scripts', 'prepare-windows-runtime.mjs')],
    { ...options, env }
  );
  // Check the actual packaged yt-dlp against the catalogue and embedded
  // examples. A release must not depend on the availability of a live post.
  execFileSync(
    process.execPath,
    [join(root, 'scripts', 'verify-platforms.mjs'), '--offline'],
    { ...options, env }
  );
  execFileSync(
    process.execPath,
    [join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), ...args],
    options
  );
  if (config) {
    const { version } = JSON.parse(
      readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8')
    );
    const dest = resolve(
      root,
      process.env.CARGO_TARGET_DIR || 'src-tauri/target',
      'release/bundle/nsis'
    );
    const name = 'Kava_' + version + '_x64-setup.exe';
    const file = join(dest, name);
    const signature = file + '.sig';
    if (!existsSync(file) || !existsSync(signature))
      throw new Error('Missing NSIS installer or detached signature.');
    const trusted = Buffer.from(
      readFileSync(signature, 'utf8').trim(),
      'base64'
    )
      .toString('utf8')
      .split(/\r?\n/)[2];
    if (!trusted?.endsWith('\tfile:' + name + '\tversion:' + version))
      throw new Error(
        'The signature must bind the exact installer name and version.'
      );
    console.log('Signed NSIS assets ready', file, signature);
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  build();
