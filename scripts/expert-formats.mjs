import { previewXFormats } from '../src/lib/previewXFormats.ts';
import assert from 'node:assert/strict';
// Reproduce an X post with direct MP4s, unlabelled HLS audio and
// separate video. Only format metadata is used, never a real post or token.
export async function exerciseExpertDownloads({
  page,
  dialog,
  jump,
  button,
  snap
}) {
  const formats = previewXFormats();
  const open = async (id, list) => {
    await page.evaluate((data) => {
      window.formatCase = data;
      window.sent = [];
    }, list);
    await page
      .locator('#media-link')
      .fill('https://x.com/example/status/' + id + '/video/1');
    await jump(550);
    await dialog.locator('.expert-list').first().waitFor();
  };
  const sent = () =>
    page.evaluate(() =>
      window.sent.map((x) => [x.target, x.videoFmt, x.formatId])
    );
  const group = (kind) =>
    dialog.locator('.expert-list[data-kind=' + kind + ']');
  const first = (kind) => group(kind).locator('.expert-row').first();
  await button('Mode expert').click();
  await open(123456789, formats);
  assert.equal(await group('progressive').getByRole('checkbox').count(), 5);
  assert.equal(await group('adaptive').getByRole('checkbox').count(), 5);
  assert.equal(await group('audio').getByRole('checkbox').count(), 4);
  assert.equal(await dialog.locator('.expert-row input:disabled').count(), 0);
  assert.equal(await dialog.getByRole('alert').count(), 0);
  const primary = first('progressive'),
    adaptive = first('adaptive');
  await page.evaluate(() => { window.freeSpace = 100; });
  await primary.locator('strong').click();
  await dialog.getByText(/Espace insuffisant/).first().waitFor();
  assert.ok(await button('Télécharger la sélection').isDisabled());
  assert.deepEqual(await sent(), []);
  await page.evaluate(() => { delete window.freeSpace; });
  await primary.locator('strong').click();
  await primary.locator('strong').click();
  await dialog.getByText(/Espace insuffisant/).first().waitFor({state:'hidden'});
  assert.equal(await primary.getByRole('checkbox').isChecked(), true);
  await snap('expert-direct');
  assert.equal(
    await adaptive.locator('select').inputValue(),
    'hls-audio-128000-Audio'
  );
  await adaptive.locator('strong').click();
  await snap('expert-paired');
  await button('Télécharger la sélection').click();
  await dialog.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.sent.length === 2);
  assert.deepEqual(await sent(), [
    ['video', 'mp4', 'http-25128'],
    ['video', 'mp4', 'hls-9916+hls-audio-128000-Audio']
  ]);
  await open(123456790, formats);
  await first('adaptive')
    .locator('select')
    .selectOption('hls-audio-64000-Audio');
  await first('adaptive')
    .getByRole('button', { name: 'Télécharger', exact: true })
    .click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await sent(), [
    ['video', 'mp4', 'hls-9916+hls-audio-64000-Audio']
  ]);
  const silent = [
    formats.find((v) => v.formatId === 'hls-9916'),
    { ...formats[2], isDrm: true }
  ];
  await open(123456791, silent);
  assert.equal(await dialog.getByRole('checkbox').count(), 1);
  await dialog.getByText(/La vidéo sera téléchargée sans son/).waitFor();
  await first('adaptive').getByRole('checkbox').check();
  await snap('expert-silent');
  await button('Télécharger la sélection').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await sent(), [['video', 'mp4', 'hls-9916']]);
  await button('Mode standard').click();
  await page
    .locator('#media-link')
    .fill('https://x.com/example/status/123456792/video/1');
  await jump(550);
  await dialog
    .locator('.standard-options')
    .getByText(/Vidéo sans son/)
    .first()
    .waitFor();
  await page.keyboard.press('Escape');
  console.log(
    'OK X direct and adaptive MP4, best compatible audio, custom soundtrack, silent source, no DRM selection'
  );
}
