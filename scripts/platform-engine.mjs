// Real, local checks shared by the opt-in loopback preview and CI. These
// functions do not accept a URL, executable path, CLI argument or user input.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import cases from '../src-tauri/src/runtime/platform-cases.json' with { type: 'json' };
import { media } from './public-samples.mjs';

const cli =
  process.platform === 'win32'
    ? resolve(
        import.meta.dirname,
        '../src-tauri/resources/bin/win-x64/yt-dlp.exe'
      )
    : 'yt-dlp';
const flags = [
  '--ignore-config',
  '--no-plugin-dirs',
  '--no-cache-dir',
  '--encoding',
  'utf-8'
];
const run = async (list) => {
  const { stdout } = await promisify(execFile)(cli, [...flags, ...list], {
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 1024 * 1024,
    encoding: 'buffer'
  });
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(stdout);
  } catch {
    return new TextDecoder('windows-1252').decode(stdout);
  }
};

export function parseExtractionReport(text) {
  const installed = [],
    recognized = new Set(),
    present = new Set();
  let key = '';
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('  ')) {
      if (cases[key] === line.slice(2)) recognized.add(key);
      continue;
    }
    key = '';
    if (!line || line.length >= 160 || /[\u0000-\u001f]/.test(line)) continue;
    const name = line.trim().toLowerCase();
    key = name.replace(/\s+\(currently broken\)$/, '');
    installed.push(name);
    present.add(key);
  }
  if (
    !present.has('youtube') ||
    !present.has('generic') ||
    recognized.size < 500
  )
    throw new Error('Incomplete local yt-dlp result');
  const recognition = { matched: recognized.size, embedded: 0, unmatched: [] };
  for (const [id, example] of Object.entries(cases)) {
    if (!present.has(id)) continue;
    if (example === null) recognition.embedded++;
    else if (!recognized.has(id)) recognition.unmatched.push(id);
  }
  return { installed: [...new Set(installed)], recognition };
}
async function engineCheck() {
  const dir = await mkdtemp(join(tmpdir(), 'kava-check-'));
  const file = join(dir, 'cases.txt');
  try {
    const inputs = Object.values(cases).filter((x) => x !== null);
    if (inputs.some((x) => !x || x.length > 255 || /[\r\n\0]/.test(x)))
      throw new Error('Invalid input in offline fixtures');
    await writeFile(file, inputs.join('\n') + '\n', { flag: 'wx' });
    return parseExtractionReport(
      await run(['--list-extractors', '--batch-file', file])
    );
  } finally {
    await unlink(file).catch(() => {});
    await rmdir(dir).catch(() => {});
  }
}
async function publisherIssues() {
  const response = await fetch(
    'https://raw.githubusercontent.com/yt-dlp/yt-dlp/master/supportedsites.md',
    { signal: AbortSignal.timeout(8000), redirect: 'error' }
  );
  if (!response.ok) throw new Error('Public report unavailable');
  const records = [
    ...(await response.text()).matchAll(/^[ \t]*- \*\*(.+?)\*\*(.*)$/gm)
  ];
  if (
    records.length < 500 ||
    !records.some(([, key]) => key.toLowerCase() === 'youtube')
  )
    throw new Error('Incomplete public report');
  return records
    .filter(([, , detail]) => /\*\*currently broken\*\*/i.test(detail))
    .map(([, id]) => id.toLowerCase());
}
export async function inspectDirectory(remote = false) {
  const [engine, incidents] = await Promise.all([
    engineCheck().catch(() => ({ installed: null, recognition: null })),
    remote ? publisherIssues().catch(() => null) : null
  ]);
  return { ...engine, incidents };
}
export async function inspectSamples() {
  const urls = [...new Set(media.map((item) => item.url))];
  const args = [
    '--no-warnings',
    '--socket-timeout',
    '6',
    '--retries',
    '0',
    '--extractor-retries',
    '0',
    '--simulate',
    '--skip-download',
    '--no-playlist',
    '--ignore-errors',
    '--print',
    '%(extractor_key)s:%(format_id)s',
    '--',
    ...urls
  ];
  const output = await run(args).catch((e) => e.stdout?.toString('utf8') ?? '');
  const passed = new Set();
  for (const line of output.split(/\r?\n/)) {
    const [key, id] = line.split(':');
    if (
      ['Youtube', 'Instagram', 'Twitter'].includes(key) &&
      id &&
      id !== 'NA' &&
      id !== 'None'
    )
      passed.add(key.toLowerCase());
  }
  return [...passed];
}
