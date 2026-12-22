import assert from 'node:assert/strict';
import { SUPPORTED_LANGUAGE_CODES } from '../src/data/languages.ts';

// Use the built UI and a deterministic event channel. No installer is created or executed.
export async function checkSettings(page, shot) {
  await page.setViewportSize({ width: 1024, height: 690 });
  const button = (name, root = page) =>
    root.getByRole('button', { name, exact: true });
  const click = (name, root) => button(name, root).click();
  const dialog = page.getByRole('dialog');
  await page.goto(new URL('/#settings', page.url()).href);
  await page.reload({ waitUntil: 'networkidle' });
  await click('Langue');
  for (const code of [...SUPPORTED_LANGUAGE_CODES.slice(1), 'fr']) {
    await page.locator('input[name=language][value="' + code + '"]').check();
    await page.waitForFunction(
      ({ code, dir }) =>
        document.documentElement.lang === code &&
        document.documentElement.dir === dir,
      { code, dir: code === 'ar' ? 'rtl' : 'ltr' }
    );
    if (code === 'ar' || code === 'de') await shot('language-' + code);
    const overflow = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '.preferences-page, .preferences-page nav, .preferences-page .k-scroll'
        )
      ]
        .filter((el) => el.scrollWidth > el.clientWidth + 2)
        .map((el) => [el.className, el.scrollWidth, el.clientWidth])
    );
    assert.deepEqual(
      overflow,
      [],
      code + ' layout ' + JSON.stringify(overflow)
    );
  }
  console.log('OK language switching, ten languages, RTL and return to French');
  await page.setViewportSize({ width: 1487, height: 1058 });
  await click('Système et diagnostics');
  await button('Rechercher une mise à jour').waitFor();
  await page.evaluate(() => {
    const tool = {
      present: true,
      source: 'bundled',
      status: 'ok',
      localVersion: '9.1'
    };
    const snapshot = (updateAvailable) => ({
      checkedAt: new Date().toISOString(),
      remoteChecked: true,
      ytDlp: {
        ...tool,
        status: updateAvailable ? 'update_available' : 'ok',
        localVersion: updateAvailable ? '2026.11.01' : '2026.12.12',
        latestVersion: '2026.12.12',
        updateAvailable
      },
      ffmpeg: tool,
      ffprobe: tool,
      mpv: { ...tool, localVersion: '0.42.0' }
    });
    let next = 0;
    let yt = true,
      complete = false;
    const appUpdate = {
      currentVersion: '0.1.1',
      availableVersion: '0.2.0',
      status: 'update_available',
      canDownload: true
    };
    const report = () => ({
      appUpdate,
      packages: {
        ytDlp: { latest: '2026.12.12', available: yt },
        ffmpeg: { latest: '9.2', available: !complete },
        mpv: { latest: '20261222', available: !complete },
        kava: { latest: '0.2.0', available: true }
      },
      pendingVersion: complete ? '0.2.0' : null,
      installFailed: false,
      updated: complete ? ['ffmpeg', 'mpv'] : [],
      checked: ['ytDlp', 'ffmpeg', 'mpv', 'kava'],
      nextCheckAt: Math.floor(Date.now() / 1000) + 604800
    });
    window.isTauri = true;
    window.commands = [];
    window.maintenanceModes = [];
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => ++next,
      unregisterCallback: () => {},
      async invoke(cmd, args) {
        window.commands.push(cmd);
        switch (cmd) {
          case 'system_check_platforms':
            return { installed: null, incidents: [] };
          case 'system_check_runtime':
            return snapshot(yt);
          case 'directory_exists':
            return true;
          case 'prefs_set':
            return {
              audioDir: 'C:/Test/Audio',
              videoDir: 'C:/Test/Video',
              audioDefault: 'mp3',
              downloadQuality: 'high',
              language: 'fr',
              languageAuto: false,
              parallelDownloads: 2,
              systemLanguage: 'fr',
              ...args.payload
            };
          case 'system_maintenance':
            window.maintenanceModes.push(args.mode);
            if (args.mode === 'automatic')
              return { ...report(), updated: [], checked: [] };
            if (['status', 'check'].includes(args.mode)) return report();
            if (args.mode !== 'install')
              throw new Error('unknown maintenance mode');
            return new Promise((resolve, reject) => {
              const progress = (group, bytes, verifying = false) =>
                args.onProgress.onmessage({
                  group,
                  phase: verifying ? 'verifying' : 'downloading',
                  progress: { bytes, total: 1000, verifying }
                });
              const finish = () => {
                complete = true;
                resolve(report());
              };
              window.transfer = { finish, reject, progress };
              progress('ffmpeg', 430);
            });
          case 'system_check_update':
            return {
              currentVersion: '0.1.1',
              availableVersion: '0.2.0-test.2',
              status: 'update_available',
              canDownload: true
            };
          case 'system_update_ytdlp':
            yt = false;
          case 'system_download_update':
            return new Promise((resolve, reject) => {
              const finish = () =>
                resolve(
                  cmd === 'system_download_update'
                    ? 'C:\\Test\\Kava-test.exe'
                    : snapshot(false)
                );
              const progress = (bytes, verifying = false) =>
                args.onProgress.onmessage({
                  bytes,
                  total: 10000000,
                  verifying
                });
              window.transfer = { finish, reject, progress };
              progress(2400000);
            });
          case 'system_cancel_update':
            window.transfer.reject('UPDATE_CANCELLED');
            return true;
          case 'shell_open_path':
            window.lastFolder = args.path;
            return { ok: true };
          case 'media_thumbnail':
            return null;
          default:
            throw new Error('Unexpected command ' + cmd);
        }
      }
    };
  });
  const install = 'Télécharger l’installateur';
  await click('Rechercher une mise à jour');
  await button(install).waitFor();
  await shot('update-available');
  await click(install);
  await dialog.getByText('24 %').waitFor();
  await shot('update-transfer');
  await click('Continuer en arrière-plan', dialog);
  await dialog.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.transfer.progress(5700000));
  await page.getByRole('button', { name: /Kava\s*57 %/ }).click();
  await click('Annuler', dialog);
  await dialog.waitFor({ state: 'hidden' });
  await click(install);
  await dialog.getByText('24 %').waitFor();
  await page.evaluate(() => window.transfer.reject('CHECKSUM_FAILED'));
  await dialog.getByText(/L’empreinte du fichier reçu/).waitFor();
  assert.equal(await button('Ouvrir le dossier', dialog).count(), 0);
  await shot('update-rejected');
  await page.keyboard.press('Escape');
  await click(install);
  await dialog.getByText('24 %').waitFor();
  await page.evaluate(() => window.transfer.progress(10000000, true));
  await dialog.getByText(/Vérification de l’intégrité/).waitFor();
  assert.ok(await button('Annuler', dialog).isDisabled());
  await page.evaluate(() => window.transfer.finish());
  await dialog.getByText('Installateur vérifié', { exact: true }).waitFor();
  await shot('update-verified');
  await click('Ouvrir le dossier', dialog);
  assert.equal(await page.evaluate(() => window.lastFolder), 'C:\\Test');
  await page.keyboard.press('Escape');
  await click('Mettre à jour yt-dlp');
  await dialog.getByText('24 %').waitFor();
  await shot('update-ytdlp');
  await page.evaluate(() => window.transfer.finish());
  await dialog.getByText(/yt-dlp a été mis à jour/).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await button('Mettre à jour yt-dlp').count(), 0);
  await click('Mettre à jour maintenant');
  await page.getByText(/FFmpeg \+ FFprobe · Téléchargement/).waitFor();
  await page.getByText(/43 %/).first().waitFor();
  await shot('update-auto');
  await click('Annuler');
  await button('Mettre à jour maintenant').waitFor();
  await click('Mettre à jour maintenant');
  await page.getByText(/FFmpeg \+ FFprobe · Téléchargement/).waitFor();
  await page.evaluate(() => window.transfer.progress('mpv', 780));
  await page.getByText(/mpv · Téléchargement/).waitFor();
  await page.evaluate(() => window.transfer.finish());
  await page.getByText(/Kava 0.2.0 est prêt/).waitFor();
  await page.getByText(/Prochain contrôle à partir/).waitFor();
  await page
    .getByText('Outils mis à jour · FFmpeg + FFprobe, mpv', { exact: true })
    .waitFor();
  assert.equal(await button('Télécharger l’installateur').count(), 0);
  await shot('update-staged');
  const toggle = page.getByRole('switch', {
    name: 'Mettre à jour automatiquement en arrière-plan'
  });
  assert.ok(await toggle.isChecked());
  await toggle.uncheck();
  await page
    .getByText(/Kava 0.2.0 est prêt. L’installation automatique est désactivée/)
    .waitFor();
  await page.waitForFunction(() => window.maintenanceModes.at(-1) === 'status');
  assert.equal(
    await page.evaluate(() => window.maintenanceModes.includes('automatic')),
    false
  );
  await toggle.check();
  const probes = await page.evaluate(
    () => window.commands.filter((c) => c === 'system_check_runtime').length
  );
  await page.waitForFunction(
    () => window.maintenanceModes.includes('automatic'),
    null,
    { timeout: 8000 }
  );
  assert.equal(
    await page.evaluate(
      () => window.maintenanceModes.filter((m) => m === 'automatic').length
    ),
    1
  );
  assert.equal(
    await page.evaluate(
      () => window.commands.filter((c) => c === 'system_check_runtime').length
    ),
    probes
  );
  assert.equal(await dialog.count(), 0);
  console.log(
    'OK persisted opt-out, one silent maintenance IPC after reactivation, no redundant local probes or modal'
  );
  assert.deepEqual(
    await page.evaluate(() =>
      window.commands.filter(
        (x) =>
          ![
            'prefs_set',
            'directory_exists',
            'system_maintenance',
            'system_check_runtime',
            'system_check_platforms',
            'system_check_update',
            'system_cancel_update',
            'system_download_update',
            'system_update_ytdlp',
            'shell_open_path',
            'media_thumbnail'
          ].includes(x)
      )
    ),
    []
  );
  console.log(
    'OK simulated Kava and yt-dlp updates, background, cancel, rejected integrity, verification and folder only'
  );
}
