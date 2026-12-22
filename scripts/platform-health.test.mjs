import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import catalog from '../src/data/platforms.json' with { type: 'json' };
import {
  SERVICES,
  serviceForUrl,
  serviceForExtractor,
  extractorForUrl,
  serviceForSource,
  restrictionForUrl
} from '../src/data/platformIndex.ts';
import { MAJOR_PLATFORMS } from '../src/data/platforms.ts';
import {
  directoryReport,
  serviceIssue,
  serviceSignal,
  readCatalogue
} from '../src/lib/platformHealth.ts';
import { inspectLinks } from '../src/pages/Downloads/links.ts';
import { isAbsoluteFolderPath } from '../src/utils/folderPath.ts';

const now = Date.UTC(2026, 11, 21, 22);
const catalogState = () => ({
  ...readCatalogue(catalog.entries),
  localTime: now,
  publisher: new Set(),
  observed: {}
});
const signal = (url, data = catalogState(), when = now) => {
  const s = serviceForUrl(url);
  return serviceSignal(s, data, when, extractorForUrl(s, url));
};
test('the local logo index preserves official aliases and never loads names from pasted text', () => {
  for (const id of ['twitter', 'x', 'x.com', 'twitter.com', 'Twitter:spaces'])
    assert.equal(serviceForSource(id).domain, 'x.com');
  for (const id of ['youtube', 'youtu.be', 'youtube:tab', 'm.youtube.com'])
    assert.equal(serviceForSource(id).name, 'YouTube');
  for (const input of [
    'https://x.com.example/a',
    'https://example.org/x.com?q=instagram.com',
    'https://user@facebook.com/a',
    'javascript:youtube.com',
    'https://youtube.com@x.com/'
  ])
    assert.equal(serviceForUrl(input), undefined);
  assert.equal(
    serviceForUrl('https://music.youtube.com./a').domain,
    'youtube.com'
  );
  assert.equal(serviceForUrl('https://u.bandcamp.com/').domain, 'bandcamp.com');
  for (const { id } of MAJOR_PLATFORMS)
    assert.ok(serviceForSource(id)?.logo, id);
  assert.equal(
    new Set(MAJOR_PLATFORMS.map(({ id }) => serviceForSource(id).domain)).size,
    MAJOR_PLATFORMS.length
  );
});

test('each bundled image has a matching source record, is local and is intact', () => {
  const folder = new URL('../public/platforms/', import.meta.url);
  const provenance = readFileSync(
    new URL('../docs/platform-logos.csv', import.meta.url),
    'utf8'
  );
  const files = new Set(readdirSync(folder));
  for (const service of SERVICES) {
    if (!service.logo) continue;
    const file = service.logo.slice('./platforms/'.length);
    assert.match(file, /^[a-z0-9.-]+\.(ico|png|webp|gif|jpg|svg)$/);
    assert.ok(files.delete(file), file);
    const data = readFileSync(new URL(file, folder));
    const digest = createHash('sha256').update(data).digest('hex');
    const row = provenance
      .split('\n')
      .find((line) => line.includes(',' + file + ','));
    assert.ok(row?.includes('https://') && row.trim().endsWith(digest), file);
    if (file.endsWith('.svg'))
      assert.doesNotMatch(
        data.toString(),
        /<!DOCTYPE|<script|<foreignObject|href\s*=|\bon\w+\s*=|@import|url\((?!#)/i
      );
  }
  assert.equal(files.size, 0);
});
test('directory covers the engine, excluding protocol handlers, invalid links and rejected services', () => {
  const exceptions = new Set([
    'drm',
    'liability',
    'piracy',
    'href.li',
    'youtube:truncated_id',
    'youtube:truncated_url',
    'blob',
    'commonmistakes',
    'html5',
    'generic:quoted-html',
    'rtmp',
    'testurl',
    'unicodebom',
    'viewsource',
    'generic'
  ]);
  const ids = new Set();
  for (const service of SERVICES)
    for (const id of service.extractors) {
      assert.equal(serviceForExtractor(id), service);
      assert.ok(!ids.has(id));
      ids.add(id);
    }
  const { supported } = readCatalogue(catalog.entries);
  for (const id of supported)
    if (!exceptions.has(id)) assert.ok(ids.has(id), id);
  for (const id of ids) assert.ok(supported.has(id), id);
});

test('a broken profile is not a broken post, and a playlist or a short link is not a profile', () => {
  const instagram = serviceForSource('instagram');
  assert.equal(serviceSignal(instagram, catalogState(), now).reason, 'partial');
  assert.equal(
    signal('https://www.instagram.com/reel/abc/').status,
    'supported'
  );
  assert.equal(signal('https://www.instagram.com/profile/').status, 'down');
  assert.equal(
    signal('https://www.instagram.com/stories/foo').status,
    'supported'
  );
  assert.equal(signal('https://www.tiktok.com/tag/mauna').status, 'down');
  assert.equal(
    signal('https://www.tiktok.com/@test/video/123').status,
    'supported'
  );
  const yt = serviceForUrl('https://youtu.be/a');
  assert.equal(
    extractorForUrl(
      yt,
      'https://www.youtube.com/watch?v=a&list=RDa&start_radio=1'
    ),
    'youtube'
  );
  assert.equal(
    extractorForUrl(yt, 'https://youtube.com/playlist?list=abc'),
    'youtube:playlist'
  );
});
test('analysis, download, failure, publisher and expiry yield distinct evidence', () => {
  const x = 'https://x.com/example/status/10';
  const data = catalogState();
  assert.equal(signal(x, data).status, 'supported');
  data.observed.twitter = { probe: now - 4000 };
  assert.equal(signal(x, data).reason, 'probe');
  assert.equal(signal(x, data, now + 25 * 3600000).status, 'supported');
  data.observed.twitter = { transferFailure: now - 3500, analysis: now - 3000 };
  assert.equal(signal(x, data).reason, 'failure');
  data.observed.twitter = { analysis: now - 3000 };
  assert.equal(signal(x, data).reason, 'analysis');
  data.observed.twitter.download = now - 2000;
  assert.equal(signal(x, data).reason, 'download');
  data.observed.twitter.failure = now - 1000;
  assert.equal(signal(x, data).reason, 'failure');
  assert.equal(signal(x, data, now + 7 * 3600000).reason, 'download');
  data.publisherTime = now;
  data.publisher.add('twitter');
  assert.equal(signal(x, data).status, 'down');
  assert.equal(signal(x, data, now + 49 * 3600000).status, 'supported');
  data.supported.delete('twitter');
  assert.equal(signal(x, data).reason, 'missing');
  assert.equal(serviceIssue('HTTP Error 503: service unavailable'), true);
  assert.equal(serviceIssue('Unable to extract formats'), true);
  for (const reason of [
    'Sign in',
    'private content',
    'Only for members',
    'HTTP Error 403: Forbidden',
    'HTTP Error 404: service unavailable',
    'Connection timed out',
    'video removed',
    'This region is not available'
  ])
    assert.equal(serviceIssue(reason), false, reason);
});

test('a working video cannot clear an alert for a playlist on the same site', () => {
  const data = catalogState();
  const service = serviceForSource('youtube');
  const playlist = 'https://youtube.com/playlist?list=test';
  data.observed['youtube:playlist'] = {
    transferFailure: now - 4000,
    analysis: now - 2000
  };
  data.observed.youtube = { download: now - 1000 };
  assert.equal(serviceSignal(service, data, now).status, 'watch');
  assert.equal(signal(playlist, data).reason, 'failure');
  assert.equal(signal('https://youtu.be/ok', data).reason, 'download');
  data.observed['youtube:playlist'].download = now;
  assert.equal(signal(playlist, data).reason, 'download');
  assert.equal(serviceSignal(service, data, now).status, 'tested');
});

test('all partially affected providers distinguish the relevant link types', () => {
  const cases = [
    ['https://office.adobeconnect.com/meet', 'https://video.tv.adobe.com/v/1'],
    ['https://instagram.com/name/', 'https://instagram.com/name/reel/post/'],
    ['https://loom.com/share/folder/123', 'https://loom.com/share/123'],
    ['https://murrtube.net/user', 'https://murrtube.net/v/abcd'],
    [
      'https://stream.nbcolympics.com/event',
      'https://www.nbcolympics.com/video/archive'
    ],
    [
      'https://watch.thechosen.tv/group/34',
      'https://watch.thechosen.tv/watch/show'
    ],
    ['https://tiktok.com/sticker/example-5', 'https://vt.tiktok.com/sample'],
    ['https://yappy.media/video/abc', 'https://yappy.media/profile/abc']
  ];
  for (const [problem, normal] of cases) {
    assert.equal(signal(problem).status, 'down', problem);
    assert.equal(signal(normal).status, 'supported', normal);
    assert.equal(serviceForUrl(problem), serviceForUrl(normal));
  }
});
test('secondary and international hostnames share the correct logo and signal', () => {
  for (const [url, id] of [
    ['https://amp.twimg.com/v/example', 'twitter:amplify'],
    ['https://x.com/i/broadcasts/123', 'twitter:broadcast'],
    ['https://www.tiktokv.com/@author/video/123', 'tiktok'],
    ['https://m.tiktok.com/@author/collection/List-123', 'tiktok:collection'],
    ['https://www.tiktok.com/t/example', 'vm.tiktok'],
    ['https://www.youtubekids.com/watch?v=abc', 'youtube'],
    ['https://www.twitch.tv/collections/a', 'twitch:collection'],
    ['https://www.twitch.tv/Kava/videos?filter=clips', 'twitch:videos:clips'],
    ['https://www.dailymotion.fr/video/xyz', 'dailymotion'],
    ['https://soundcloud.com/profile/sets', 'soundcloud:user'],
    ['https://soundcloud.com/profile/sets/example', 'soundcloud:set'],
    ['https://artist.bandcamp.com/music', 'bandcamp:user'],
    ['https://vimeo.com/showcase/example', 'vimeo:album'],
    ['https://suite.icareus.com/test/player/', 'icareus'],
    ['https://www.discoveryplus.se/featured/test/video', 'dplay'],
    ['https://voca.ro/abc', 'vocaroo']
  ]) {
    const service = serviceForUrl(url);
    assert.ok(service?.logo, url);
    assert.equal(extractorForUrl(service, url), id, url);
    assert.equal(service, serviceForExtractor(id), url);
  }
});

test('batch review uses textarea positions and reports the right exclusion', () => {
  const rows = [
    '  https://youtu.be/test  ',
    '',
    'wrong',
    'https://youtube.com/watch?v=test&list=RDtest',
    'https://youtube.com/playlist?list=L',
    'https://x.com/old',
    'https://a:b@x.com/'
  ];
  const { links, problems } = inspectLinks(rows.join('\r\n'), [
    'https://x.com/old'
  ]);
  assert.deepEqual(links, ['https://youtu.be/test']);
  assert.deepEqual(
    problems.map((p) => [p.line, p.reason]),
    [
      [3, 'invalid'],
      [4, 'duplicate'],
      [5, 'playlist'],
      [6, 'queued'],
      [7, 'invalid']
    ]
  );
  for (const p of problems)
    assert.equal(rows.join('\n').slice(p.start, p.end), rows[p.line - 1]);
});
test('creation and association only accept a complete, unambiguous folder path', () => {
  for (const base of [
    'D:\\Test',
    'C:\\',
    '/home/example/Audio',
    '\\\\storage\\media\\Music',
    'D:/Été'
  ])
    assert.ok(isAbsoluteFolderPath(base), base);
  for (const base of [
    '',
    'C:relative',
    'relative',
    'C:\\test\\NUL',
    'C:\\bad?',
    'https://example.com',
    '\\\\server',
    'D:\\..\\other'
  ])
    assert.equal(isAbsoluteFolderPath(base), false, base);
});
test('rejection handlers cannot become supported services, and platform restrictions are scoped to real hosts', () => {
  for (const key of ['drm', 'liability', 'piracy'])
    assert.equal(serviceForExtractor(key), undefined);
  for (const url of [
    'https://open.spotify.com/track/a',
    'https://tv.apple.com/us/test',
    'https://www.amazon.fr/gp/video/detail/abc'
  ])
    assert.equal(restrictionForUrl(url), 'protected');
  assert.equal(restrictionForUrl('https://suno.com/song/test'), 'unsupported');
  for (const url of [
    'https://amazon.fr/books/',
    'https://youtube.com/?q=primevideo.com',
    'https://deezer.com.example',
    'file://tv.apple.com/test',
    'https://fake@open.spotify.com'
  ])
    assert.equal(restrictionForUrl(url), undefined);
  for (const [url, id] of Object.entries({
    'https://fb.watch/abc/': 'facebook.com',
    'https://youtu.be/abc': 'youtube.com',
    'https://www.dai.ly/abc': 'dailymotion.com',
    'https://redd.it/abc': 'reddit.com'
  }))
    assert.equal(serviceForUrl(url).domain, id);
});

test('all services get one compatibility result independently of successful video probes', () => {
  const data = catalogState();
  const before = directoryReport(SERVICES, data, now);
  assert.deepEqual(before.counts, {
    all: 1031,
    supported: 925,
    watch: 8,
    down: 98,
    tested: 0
  });
  for (const id of ['youtube', 'twitter', 'instagram'])
    data.observed[id] = { probe: now };
  const result = directoryReport(SERVICES, data, now);
  assert.deepEqual(result.counts, { ...before.counts, tested: 3 });
  const instagram = result.checks.get(serviceForSource('instagram'));
  assert.equal(instagram.availability, 'watch');
  assert.equal(instagram.success.reason, 'probe');
  assert.equal(signal('https://instagram.com/p/test', data).status, 'tested');
  assert.equal(signal('https://instagram.com/example/', data).status, 'down');
  assert.deepEqual(
    directoryReport(SERVICES, data, now + 25 * 3600000).counts,
    before.counts
  );
});
test('a changed pattern is a warning and a failed transfer is not a successful test', () => {
  const data = catalogState();
  data.unmatched = new Set(['youtube']);
  const youtube = serviceForSource('youtube');
  assert.equal(signal('https://youtu.be/kava', data).reason, 'patternChanged');
  data.observed.youtube = { probe: now - 1000, transferFailure: now };
  assert.equal(directoryReport([youtube], data, now).counts.tested, 0);
  assert.equal(signal('https://youtu.be/kava', data).reason, 'failure');
  data.observed.youtube.download = now + 500;
  assert.equal(directoryReport([youtube], data, now + 600).counts.tested, 1);
});
