// Exercised only with an isolated, muted debug profile. The voice fixture is
// generated locally. --install-tools also tests the opt-in pinned download.
import {
  mkdir,
  readFile,
  writeFile,
  copyFile,
  stat,
  readdir
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { startLab, until, generate } from './windows-lab.mjs';

const lab = await startLab();
const dir = lab.dir;
const output = resolve('output/playwright');
await mkdir(output, { recursive: true });
const clips = join(dir, 'test-exports');
const video = join(dir, 'video', 'Seance.mp4');
const audio = join(dir, 'audio', 'Dictee.wav');
const debug = [];
let page;
const invoke = (cmd, args = {}) =>
  page.evaluate(
    ([cmd, args]) => window.__TAURI_INTERNALS__.invoke(cmd, args),
    [cmd, args]
  );
const task = (action, token = randomUUID()) =>
  invoke('passage_work', { action, token });
const body = () => page.getByRole('dialog').last();
const button = (name, root = body()) =>
  root.getByRole('button', { name, exact: typeof name === 'string' });
const field = (name, root = body()) => root.getByLabel(name, { exact: true });
const click = async (name, root) => button(name, root).click();
const close = () => page.keyboard.press('Escape');
const shot = (name) =>
  page.screenshot({ path: join(output, 'read-' + name + '.png') });
const digest = async (path) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
function inspect(path) {
  return JSON.parse(
    execFileSync(
      resolve('src-tauri/resources/bin/win-x64/ffprobe.exe'),
      ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path],
      { cwd: dir, windowsHide: true, encoding: 'utf8' }
    )
  );
}
const fixture = async () => {
  await writeFile(
    join(dir, 'info.txt'),
    ';FFMETADATA1\ntitle=Seance\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=6500\ntitle=Départ du cours\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=6500\nEND=16500\ntitle=Travail pratique\n'
  );
  await writeFile(
    join(dir, 'video', 'Seance.fr.srt'),
    '1\n00:00:01,500 --> 00:00:06,300\nLe repère préféré\n\n2\n00:00:07,115 --> 00:00:14,305\nUne orange colorée\n'
  );
  await writeFile(
    join(dir, 'video', 'Seance.en.vtt'),
    'WEBVTT\n\n00:00:02.100 --> 00:00:07.100\nThe lesson\n'
  );
  await writeFile(join(dir, 'video', 'Exclu.fr.srt'), 'erreur');
  generate(dir, [
    '-f',
    'lavfi',
    '-i',
    'testsrc2=size=640x360:rate=25:duration=16.5',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=44100:cl=stereo:d=16.5',
    '-i',
    'video/Seance.en.vtt',
    '-f',
    'ffmetadata',
    '-i',
    'info.txt',
    '-map',
    '0:v',
    '-map',
    '1:a',
    '-map',
    '1:a',
    '-map',
    '2',
    '-map_metadata',
    '3',
    '-map_chapters',
    '3',
    '-metadata:s:a:0',
    'language=eng',
    '-metadata:s:a:1',
    'language=fra',
    '-metadata:s:s:0',
    'language=eng',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    '2',
    '-g',
    '50',
    '-c:a',
    'aac',
    '-c:s',
    'mov_text',
    '-movie_timescale',
    '1000',
    '-movflags',
    '+faststart',
    video
  ]);
  if (process.env.KAVA_SPEECH_SAMPLE) {
    const file = resolve(process.env.KAVA_SPEECH_SAMPLE);
    assert.ok(
      file === resolve('target/livraisons/speech/voix.wav'),
      'Use only the synthetic QA file'
    );
    await copyFile(file, audio);
  } else {
    execFileSync(
      'pwsh',
      [
        '-NoLogo',
        '-NoProfile',
        '-Command',
        [
          'Add-Type -AssemblyName System.Speech',
          '$s=New-Object System.Speech.Synthesis.SpeechSynthesizer',
          '$s.SelectVoice("Microsoft Hortense Desktop")',
          '$s.Rate=-1',
          '$s.SetOutputToWaveFile((Join-Path (Get-Location) "audio\\Dictee.wav"))',
          '$s.Speak("Bonjour et bienvenue. Nous allons ouvrir le livre à la page trente. Le quatrième chapitre présente les animaux de la forêt. La première question concerne la couleur du renard.")',
          '$s.Dispose()'
        ].join(';')
      ],
      { cwd: dir, windowsHide: true, timeout: 20000 }
    );
  }
  generate(dir, [
    '-i',
    audio,
    '-f',
    'lavfi',
    '-i',
    'anoisesrc=color=pink:duration=15:amplitude=0.07:r=16000:seed=42',
    '-filter_complex',
    '[0:a]volume=0.5[voice];[voice][1:a]amix=inputs=2:duration=first:normalize=0',
    '-ar',
    '16000',
    '-ac',
    '1',
    'audio/Ambiance.wav'
  ]);
};
async function start() {
  page = await lab.start();
  page.on('pageerror', (e) => debug.push(e.message));
  page.on('console', (m) => {
    if (['warning', 'error'].includes(m.type()))
      debug.push(m.text().slice(0, 230));
  });
  await page.locator('.kava-rail').waitFor();
  await invoke('library_rescan_items');
  return until(async () => {
    const rows = await invoke('library_get_items');
    return rows.length === 3 ? rows : null;
  }, 'Missing generated media');
}
async function speech(rows) {
  const requested = process.argv.includes('--install-tools');
  const voice = resolve('target/livraisons/speech');
  const folder = join(dir, 'speech-v1');
  if (!requested) {
    try {
      await stat(join(voice, 'whisper-x64.zip'));
      await stat(join(voice, 'ggml-base.bin'));
    } catch {
      console.log(
        'Speech skipped. Run once with --install-tools to test the pinned downloads.'
      );
      return;
    }
    await mkdir(folder, { recursive: true });
    await copyFile(
      join(voice, 'whisper-x64.zip'),
      join(folder, 'whisper-x64-b5907.zip')
    );
    await copyFile(join(voice, 'ggml-base.bin'), join(folder, 'ggml-base.bin'));
  } else await task({ type: 'install' });
  const status = await invoke('passage_status');
  assert.ok(status.ready);
  assert.equal(status.occupied, 157119893);
  const voiceRows = rows.filter((x) => x.kind === 'audio');
  const abort = randomUUID();
  const transient = task(
    { type: 'transcribe', id: voiceRows[0].id, language: 'fr' },
    abort
  );
  const cancelled = assert.rejects(transient, /annul/i);
  await delay(250);
  await invoke('passage_cancel', { token: abort });
  await cancelled;
  for (const row of voiceRows) {
    const { vtt, elapsed } = await task({
      type: 'transcribe',
      id: row.id,
      language: 'fr'
    });
    const text = vtt
      .split('\n')
      .filter((l) => !/^WEBVTT|\d+:\d+|\-\->/.test(l) && l.trim())
      .join(' ');
    const words = [
      'bonjour',
      'bienvenue',
      'ouvrir',
      'livre',
      'chapitre',
      'animaux',
      'forêt',
      'question',
      'couleur',
      'renard'
    ];
    const count = words.filter((w) => text.toLowerCase().includes(w)).length;
    console.log(
      'Speech',
      row.title,
      elapsed,
      'ms',
      count + '/10 key words',
      text.trim()
    );
    assert.ok(count >= 6);
    assert.match(vtt, /WEBVTT.*\n/s);
  }
  assert.deepEqual((await readdir(folder)).sort(), [
    'ggml-base.bin',
    'whisper-x64-b5907.zip'
  ]);
  assert.equal((await task({ type: 'uninstall' })).occupied, 0);
}
async function clipsAndCues(row) {
  const id = row.id;
  const info = await invoke('listening_metadata', { id });
  console.log(
    'Metadata',
    info.durationSec,
    info.chapters,
    info.streams.map((s) => [s.kind, s.language])
  );
  assert.equal(info.chapters.length, 2);
  assert.equal(info.chapters[1].start, 6.5);
  assert.deepEqual(
    info.streams.filter((s) => s.kind === 'audio').map((s) => s.language),
    ['eng', 'fra']
  );
  const track = await invoke('video_captions', { path: row.path, track: 0 });
  assert.match(track, /The lesson/);
  assert.deepEqual(
    await invoke('caption_library', { action: { type: 'nearby', id } }),
    ['Seance.en.vtt', 'Seance.fr.srt']
  );
  assert.match(
    await invoke('listening_picture', { id, at: 6.5 }),
    /^data:image\/jpeg;base64,\/9j/
  );
  const before = await digest(video);
  const used = join(clips, 'existing.mp4');
  await mkdir(clips, { recursive: true });
  await writeFile(used, 'Keep');
  const options = {
    id,
    type: 'clip',
    start: 3.25,
    end: 8.75,
    exact: true,
    name: 'existing.mp4'
  };
  await assert.rejects(task(options), /nouveau nom|existant/);
  assert.equal(await readFile(used, 'utf8'), 'Keep');
  for (const [name, exact] of [
    ['precis.mp4', true],
    ['rapide.mp4', false]
  ]) {
    await task({ ...options, exact, name });
    const probe = inspect(join(clips, name));
    assert.ok(
      probe.streams.some((s) => s.codec_type === 'video') &&
        probe.streams.some((s) => s.codec_type === 'audio')
    );
    const sec = Number(probe.format.duration);
    console.log(name, sec, 's');
    if (exact) assert.ok(Math.abs(sec - 5.5) < 0.15);
    else assert.ok(sec >= 5.4 && sec < 7.6);
  }
  const token = randomUUID();
  const cancelled = assert.rejects(
    task({ ...options, start: 0, end: 16, name: 'cancelled.mp4' }, token),
    /annul/i
  );
  await delay(75);
  await invoke('passage_cancel', { token });
  await cancelled;
  assert.deepEqual((await readdir(clips)).sort(), [
    'existing.mp4',
    'precis.mp4',
    'rapide.mp4'
  ]);
  assert.equal(await digest(video), before);
  console.log('Original untouched, no incomplete outputs');
}
async function play(title) {
  await page.keyboard.press('Control+k');
  await body().getByRole('searchbox').fill(title);
  await click('Lire · ' + title);
}
async function ui(movie) {
  await play(movie.title);
  const el = page.locator('video');
  await page.waitForFunction(
    () => document.querySelector('video')?.currentTime > 0.25
  );
  await el.evaluate((v) => v.pause());
  const time = await el.evaluate((v) => v.currentTime);
  const track = page.locator('.video-timeline input');
  await track.hover({ position: { x: 105, y: 3 } });
  await page.locator('.listen-preview img').waitFor();
  await shot('hover');
  assert.ok(Math.abs((await el.evaluate((v) => v.currentTime)) - time) < 0.1);
  const tools = () =>
    click('Repères et outils de lecture', page.locator('.video-header'));
  await tools();
  await body().getByText('Chapitres · 2').waitFor();
  await click('Indexer les chapitres');
  await button('Retirer les chapitres de l’index').waitFor();
  for (const [name, at] of [
    ['Test minute', '00:03.5'],
    ['Début du tutoriel', '00:07.1']
  ]) {
    await field('Nom du repère').fill(name);
    await field('Instant').fill(at);
    await click('Ajouter un repère');
  }
  await body().getByText('Mes repères · 2').waitFor();
  await shot('markers');
  await click('Sous-titres');
  await click('Seance.fr.srt');
  await click('Indexer localement');
  await field('Décalage en secondes').fill('0.4');
  await body()
    .getByRole('combobox', { name: /^Taille/ })
    .selectOption('125');
  await page.waitForFunction(
    () =>
      Math.abs(
        (document.querySelector('video').textTracks[0]?.cues?.[0]?.startTime ??
          0) - 1.9
      ) < 0.01
  );
  await shot('captions');
  await click('Lecture');
  await body()
    .getByRole('combobox', { name: /^Catégorie du titre/ })
    .selectOption('speech');
  await body()
    .getByRole('combobox', { name: /Vitesse ·/ })
    .selectOption('1.4');
  assert.equal(await el.evaluate((v) => v.playbackRate), 1.4);
  await click('Boucle et extrait');
  await field('Début A').fill('2.25');
  await field('Fin B').fill('3.55');
  await click(/^Répéter /);
  await delay(2200);
  const loop = await el.evaluate((v) => [v.currentTime, v.paused]);
  console.log('A-B after 2.2 s at 1.4x', loop);
  assert.ok(loop[0] >= 2.2 && loop[0] < 3.93 && !loop[1]);
  await click('Quitter la boucle');
  await click('Minuteur');
  await click(/Fin du chapitre/);
  await close();
  await page.waitForFunction(() => document.querySelector('video')?.paused);
  assert.ok(Math.abs((await el.evaluate((v) => v.currentTime)) - 6.5) < 0.45);
  await tools();
  await click('Minuteur');
  await click('15 min');
  await close();
  await click(/Ajouter 15 minutes/, page.locator('.video-header'));
  await tools();
  await click('Minuteur');
  await body()
    .getByText(/Temps restant · (29:|30:)/)
    .waitFor();
  await click('Désactiver le minuteur');
  await close();
  await click('Fermer', page.locator('.video-header'));
  await el.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+k');
  await body().getByRole('searchbox').fill('orange');
  await button(/00:07\.515 · Une orange/).waitFor();
  await body().getByRole('searchbox').fill('debut tutoriel');
  await click(/Début du tutoriel/);
  await page.waitForFunction(
    () => document.querySelector('video')?.currentTime >= 7
  );
  const restored = await el.evaluate((v) => [v.currentTime, v.playbackRate]);
  assert.ok(restored[0] < 9);
  assert.equal(restored[1], 1.4);
  await el.evaluate((v) => v.pause());
  await page.waitForFunction(
    () => document.querySelector('video')?.textTracks?.[0]?.cues?.length === 2
  );
  await shot('resumed');
  await click('Fermer', page.locator('.video-header'));
  await el.waitFor({ state: 'detached' });
}
try {
  await fixture();
  const rows = await start();
  console.log(
    'Synthetic library',
    rows.map((x) => [x.title, x.kind])
  );
  const media = rows.find((x) => x.kind === 'video');
  await clipsAndCues(media);
  if (!process.argv.includes('--skip-speech')) await speech(rows);
  await ui(media);
  await lab.stop();
  await start();
  await page.keyboard.press('Control+k');
  await body().getByRole('searchbox').fill('travail prati');
  await button(/Travail pratique/).waitFor();
  assert.equal(await button(/Travail pratique/).count(), 1);
  await click(/Travail pratique/);
  await page.waitForFunction(
    () => document.querySelector('video')?.currentTime > 6.45
  );
  assert.ok(await page.locator('video').evaluate((v) => v.currentTime < 9));
  console.log('PASS indexed chapter after restart and jump to 6.5s');
  await click('Fermer', page.locator('.video-header'));
  const action = (type) =>
    invoke('caption_library', {
      action: { type, id: media.id, query: 'orange' }
    });
  assert.equal((await action('search')).length, 1);
  await action('clear');
  assert.equal((await action('search')).length, 0);
  assert.equal(await action('chapterStatus'), false);
  assert.equal((await action('list')).length, 1);
  assert.deepEqual(
    debug.filter((m) => !/preloaded|Tracking Prevention/i.test(m)),
    []
  );
  console.log(
    'OK chapters, saved cues, marks, seek, timer, loop and restoration in WebView2'
  );
} catch (e) {
  console.error(
    (
      await page
        ?.locator('body')
        .innerText({ timeout: 1000 })
        .catch(() => '')
    )?.slice(-1080),
    debug
  );
  await shot('failed').catch(() => {});
  console.error(lab.logs.slice(-520));
  throw e;
} finally {
  await lab.dispose();
}
