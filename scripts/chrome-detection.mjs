// Synthetic pages only. Test the actual isolated-world detector, including
// cross-origin boundaries. No service, account or browser profile is required.
import assert from 'node:assert/strict';

export async function testDetection(context, inspect) {
  const page = await context.newPage();
  const site = 'https://atelier.example';
  await page.route('**/*', (request) => {
    const url = new URL(request.request().url());
    return request.fulfill({
      contentType: 'text/html; charset=utf-8',
      body:
        url.pathname === '/embed'
          ? '<video controls src="/cours.mp4"></video>'
          : '<title>Atelier</title>'
    });
  });
  const scan = () => page.evaluate(inspect);
  try {
    await page.goto(site + '/page');
    await page.setContent(
      '<video controls title="Premier" src="blob:https://atelier.example/a"></video>' +
        '<video controls title="Second" src="blob:https://atelier.example/b"></video>'
    );
    const blobs = (await scan()).items;
    assert.equal(
      blobs.length,
      2,
      'Deux lecteurs blob doivent rester distincts'
    );
    assert.equal(new Set(blobs.map((it) => it.key)).size, 2);
    assert.deepEqual(
      blobs.map((it) => it.player),
      [1, 2]
    );
    assert.deepEqual(
      blobs.map((it) => it.label),
      ['Premier', 'Second']
    );
    assert.ok(
      blobs.every((it) => it.url === site + '/page' && !it.auto && it.temporary)
    );
    assert.ok(!JSON.stringify(blobs).includes('blob:'));
    assert.deepEqual(
      (await scan()).items.map((it) => it.key),
      blobs.map((it) => it.key)
    );

    await page.setContent(
      '<video controls preload="none"><source src="/v.webm" type="video/webm">' +
        '<source src="/v.mp4" type="video/mp4"></video>' +
        '<audio controls src="/ecouter?id=41"></audio>' +
        '<a href="/ecouter?id=42">Lien ordinaire</a>' +
        '<a href="/v.mp4#t=4">Même film</a><a href="/v.mp4#t=10">Suite</a>' +
        '<div id="late"></div><div id="shadow"></div>'
    );
    await page.locator('#shadow').evaluate((el) => {
      el.attachShadow({ mode: 'open' }).innerHTML =
        '<video controls src="/ombre.mp4"></video>';
    });
    const sources = (await scan()).items;
    assert.deepEqual(sources.map((it) => it.url.slice(site.length)).sort(), [
      '/ecouter?id=41',
      '/ombre.mp4',
      '/v.mp4',
      '/v.webm'
    ]);
    assert.equal(sources.find((it) => it.url.endsWith('v.mp4')).player, 1);
    assert.equal(sources.find((it) => it.url.endsWith('v.mp4')).alternative, 2);
    assert.equal(
      sources.find((it) => it.url.endsWith('v.webm')).alternative,
      1
    );
    assert.equal(sources.find((it) => it.url.endsWith('v.webm')).player, 1);
    assert.equal(
      sources.find((it) => it.url.includes('ecouter')).kind,
      'audio'
    );
    assert.ok(sources.every((it) => !it.auto));
    await page.locator('#late').evaluate((el) => {
      el.innerHTML =
        '<video controls preload="none" title="Second" src="/v.mp4"></video>';
    });
    const repeated = (await scan()).items.filter((it) =>
      it.url.endsWith('/v.mp4')
    );
    assert.equal(repeated.length, 1);
    assert.deepEqual(repeated[0].alsoAt, [3]);
    await page.locator('#late').evaluate((el) => {
      el.innerHTML = '<audio controls src="/tardif.wav"></audio>';
    });
    assert.ok(
      (await scan()).items.some((it) => it.url === site + '/tardif.wav')
    );

    await page.setContent(
      '<iframe src="/embed"></iframe>' +
        '<iframe src="https://lecteur.example/embed?token=private"></iframe>' +
        '<iframe src="https://www.youtube.com/embed/abcdefghijk"></iframe>' +
        '<iframe hidden src="https://invisible.example/embed"></iframe>'
    );
    const frames = await scan();
    assert.deepEqual(frames.items.map((it) => it.url).sort(), [
      site + '/cours.mp4',
      'https://www.youtube.com/watch?v=abcdefghijk'
    ]);
    assert.deepEqual(frames.frames, ['https://lecteur.example']);
    assert.ok(!JSON.stringify(frames).includes('private'));

    await page.setContent(
      '<meta property="og:video" content="/presentation.mp4">' +
        '<meta property="og:audio" content="/musique.m4a">' +
        '<script type="application/ld+json">{"@graph":[{"@type":"VideoObject","contentUrl":"/film.m3u8","name":"Film"},' +
        '{"@type":"AudioObject","contentUrl":"/audio.mp3"}]}</script>' +
        '<script type="application/ld+json">invalid</script>' +
        '<a href="/clip.mp4?Signature=secret">Adresse privée</a>' +
        '<a href="/film.mpd">Manifest</a>'
    );
    const metadata = (await scan()).items;
    assert.deepEqual(metadata.map((it) => it.url.slice(site.length)).sort(), [
      '/audio.mp3',
      '/film.m3u8',
      '/film.mpd',
      '/musique.m4a',
      '/presentation.mp4'
    ]);
    assert.ok(
      metadata
        .filter((it) => !it.url.endsWith('.mpd'))
        .every((it) => it.suggestion && !it.auto)
    );
    assert.equal(metadata.find((it) => it.url.endsWith('.m3u8')).stream, 'hls');
    assert.equal(metadata.find((it) => it.url.endsWith('.mpd')).stream, 'dash');

    await page.setContent(
      '<video controls src="/expire.mp4?X-Amz-Signature=secret"></video>' +
        '<audio controls src="https://user:pw@atelier.example/voix.mp3"></audio>' +
        '<video controls src="https://video.twimg.com/session.mp4"></video>' +
        '<video controls src="/%74oken/secret/clip.mp4"></video>' +
        '<a href="/clip.mp4?AWSAccessKeyId=secret">Copie</a>'
    );
    const temporary = (await scan()).items;
    assert.ok(
      temporary.length >= 1 &&
        temporary.every((it) => it.temporary && it.url === site + '/page')
    );
    assert.doesNotMatch(
      JSON.stringify(temporary),
      /secret|expire\.mp4|pw@|session\.mp4/
    );

    await page.goto('https://x.com/carnet/status/122');
    await page.setContent(
      '<article><a href="/carnet/status/122"><time>1</time></a><video></video><video></video></article>' +
        '<article><a href="/carnet/status/123"><time>2</time></a><video></video></article>' +
        '<article><a href="/ami/status/124"><time>3</time></a><video></video></article>' +
        '<article><a href="/i/web/status/125"><time>4</time></a><video></video></article>' +
        '<aside><a href="/autre/status/126/video/1">Suggestion</a></aside>' +
        '<button aria-expanded="false">Réponses</button>'
    );
    const thread = await scan();
    assert.equal(thread.currentPost, '122');
    assert.equal(thread.currentAuthor, 'carnet');
    assert.deepEqual(
      thread.items.map((it) => [it.post, it.author || '', !!it.suggestion]),
      [
        ['122', 'carnet', false],
        ['123', 'carnet', false],
        ['124', 'ami', false],
        ['125', '', false],
        ['126', 'autre', true]
      ]
    );
    assert.ok(thread.collapsed);
    assert.equal(await page.evaluate(() => scrollY), 0);
    console.log(
      'Chrome · Lecteurs multiples, cadres, racine ouverte, variantes, suggestions, métadonnées et provenances X vérifiés.'
    );
  } finally {
    await page.close();
  }
}
