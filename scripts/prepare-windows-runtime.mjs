// Only the four pinned binaries are copied into the Windows package.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, createReadStream } from 'node:fs';
import { copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('Prepare the x64 runtime in a Windows x64 checkout.');
}
const root = resolve(import.meta.dirname, '..');
const cache = join(root, 'target', 'runtime-cache');
const stage = join(cache, 'win-x64');
const destination = join(root, 'src-tauri', 'resources', 'bin', 'win-x64');
const hashes = {
  'yt-dlp.exe':
    '4ecf269cf8d492df9a1e5c8b52658a2b531bb18cb7739045229707fa3d8c76b6',
  'ffmpeg.exe':
    'ed8f66cb877087a96f5bbb40a2944f0e764f2ad8870d5cb647360d912e62bc07',
  'ffprobe.exe':
    'df0199f606faa88e9ad192732a7c3987acfb647663534c297772e17730611a08',
  'mpv.exe': '96339a3869bdbaeb4dde87bd38bada73dfdd7ac36a9b8b3139a27d947e5dc1f0'
};
const options = { cwd: root, windowsHide: true, timeout: 320000 };
async function matches(file, digest) {
  if (!existsSync(file)) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex') === digest;
}
async function asset(name, url, digest) {
  const file = join(cache, name);
  if (!(await matches(file, digest))) {
    const temp = file + '.' + process.pid + '.part';
    try {
      execFileSync(
        'curl.exe',
        [
          '--fail',
          '--location',
          '--silent',
          '--show-error',
          '--proto',
          '=https',
          '--proto-redir',
          '=https',
          '--retry',
          '2',
          '--max-time',
          '300',
          '--output',
          temp,
          url
        ],
        options
      );
      if (!(await matches(temp, digest)))
        throw new Error('Incorrect SHA-256 for ' + name);
      await rename(temp, file);
    } finally {
      await rm(temp, { force: true });
    }
  }
  return file;
}

await mkdir(stage, { recursive: true });
await mkdir(destination, { recursive: true });
const needed = [];
for (const [name, digest] of Object.entries(hashes)) {
  const file = join(destination, name);
  if (await matches(file, digest)) continue;
  if (existsSync(file) && !process.argv.includes('--replace')) {
    throw new Error(
      name +
        ' differs from the pinned version. Review it before using --replace.'
    );
  }
  needed.push(name);
}

if (needed.length) {
  const yt = await asset(
    'yt-dlp-2026.12.12.exe',
    'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp.exe',
    hashes['yt-dlp.exe']
  );
  const ffmpeg = await asset(
    'ffmpeg-9.1-essentials_build.zip',
    'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip',
    'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd'
  );
  const mpv = await asset(
    'mpv-x86_64-20261210-git-afd386480c.7z',
    'https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/20261210/mpv-x86_64-20261210-git-afd386480c.7z',
    'f91b579ecbbf620c7dcd4de100e5a79589fb5ea224e9d2e95c78c792d5eea63a'
  );
  await copyFile(yt, join(stage, 'yt-dlp.exe'));
  execFileSync(
    'tar.exe',
    [
      '-xf',
      ffmpeg,
      '-C',
      stage,
      '--strip-components',
      '2',
      'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe',
      'ffmpeg-9.1-essentials_build/bin/ffprobe.exe'
    ],
    options
  );
  execFileSync('tar.exe', ['-xf', mpv, '-C', stage, 'mpv.exe'], options);
  for (const [name, digest] of Object.entries(hashes)) {
    if (!(await matches(join(stage, name), digest)))
      throw new Error('Invalid extracted file ' + name);
  }
  for (const name of needed)
    await copyFile(join(stage, name), join(destination, name));
}
for (const [name, digest] of Object.entries(hashes)) {
  const exe = join(destination, name);
  if (!(await matches(exe, digest))) throw new Error('Invalid file ' + name);
  const args =
    name === 'yt-dlp.exe'
      ? ['--ignore-config', '--no-plugin-dirs', '--version']
      : name === 'mpv.exe'
        ? ['--no-config', '--version']
        : ['-version'];
  const version = execFileSync(exe, args, {
    ...options,
    timeout: 15000,
    encoding: 'utf8'
  }).trim();
  if (!version) throw new Error(name + ' did not report a version');
  if (name === 'yt-dlp.exe' && process.argv.includes('--platforms')) {
    // The embedded console can still emit legacy Windows bytes when piped.
    const listing = execFileSync(
      exe,
      ['--ignore-config', '--no-plugin-dirs', '--list-extractors'],
      {
        ...options,
        timeout: 30000,
        encoding: 'buffer'
      }
    );
    let content;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(listing);
    } catch {
      content = new TextDecoder('windows-1252').decode(listing);
    }
    const entries = content.trim().split(/\r?\n/);
    if (!entries.includes('youtube') || !entries.includes('generic'))
      throw new Error('Incomplete platform catalogue');
    await writeFile(
      join(root, 'src', 'data', 'platforms.json'),
      JSON.stringify({ version, entries }, null, 2) + '\n'
    );
    console.log('Extractors exported', entries.length);
  }
  console.log(name, version.split(/\r?\n/)[0]);
}
