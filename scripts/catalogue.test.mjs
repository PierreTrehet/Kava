import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { linkKey, splitLinks } from '../src/pages/Downloads/links.ts';
import { playlistPlan } from '../src/pages/Downloads/playlistPlan.ts';
import {
  librarySource,
  UNKNOWN_SOURCE_LABEL
} from '../src/lib/sourceLabels.ts';
import { searchPlatforms, MAJOR_PLATFORMS } from '../src/data/platforms.ts';
import { SUPPORTED_LANGUAGE_CODES } from '../src/data/languages.ts';

test('single videos remain single in a YouTube radio URL, including batches and aliases', () => {
  const id = 'b1M7sm3fKR4';
  const radio =
    'https://www.youtube.com/watch?v=' +
    id +
    '&list=RD' +
    id +
    '&start_radio=1';
  const short = 'https://youtu.be/' + id + '?feature=shared';
  const group = 'https://www.youtube.com/playlist?list=PLKava';
  assert.equal(linkKey(radio), linkKey(short));
  assert.equal(linkKey(radio), linkKey('https://youtube.com/shorts/' + id));
  assert.equal(linkKey(group), null);
  assert.deepEqual(splitLinks([radio, short, group].join('\n'), []), {
    links: [radio],
    skipped: [short, group]
  });
  assert.equal(splitLinks(radio, [short]).links.length, 0);
});

test('a flat playlist requests an individual format per entry at the selected quality', () => {
  for (const q of ['high', 'medium', 'low']) {
    const sound = playlistPlan('audio', q);
    assert.equal(sound.audioOutputFormat, 'mp3');
    assert.match(sound.formatSelector, /bestaudio\/best$/);
    const video = playlistPlan('video', q);
    assert.equal(video.format.displayExt, 'mp4');
    assert.match(video.formatSelector, /\[ext=mp4\]\+ba\[ext=m4a\]/);
    if (q === 'high') assert.ok(!video.formatSelector.includes('height'));
    else
      assert.ok(
        video.formatSelector.includes(
          '[height<=' + (q === 'medium' ? '720' : '480') + ']'
        )
      );
  }
});

test('media sources are inferred once and only from the provider or the URL host', () => {
  assert.deepEqual(
    librarySource(
      'unknown',
      'https://x.com/USGSVolcanoes/status/1600252502217211904',
      'Unknown'
    ),
    { source: 'twitter', sourceLabel: 'X' }
  );
  assert.equal(librarySource('twitter').sourceLabel, 'X');
  assert.equal(
    librarySource('generic', 'https://www.instagram.com/p/C6uUxusvGfe/').source,
    'instagram'
  );
  assert.equal(
    librarySource('unknown', 'https://media.example/?url=https://youtube.com')
      .sourceLabel,
    'media.example'
  );
  assert.equal(
    librarySource('unknown', 'https://youtube.com.example/video').source,
    'unknown'
  );
  assert.equal(librarySource('youtube', null, null).sourceLabel, 'YouTube');
  assert.equal(librarySource('', null, 'Local').sourceLabel, 'Local');
  assert.equal(
    librarySource('', null, 'Unknown').sourceLabel,
    UNKNOWN_SOURCE_LABEL
  );
});

test('the offline directory finds provider aliases and keeps the extractor status', () => {
  for (const platform of MAJOR_PLATFORMS)
    assert.ok(searchPlatforms(platform.id).length > 0, platform.id);
  assert.equal(searchPlatforms('X')[0].name, 'twitter');
  assert.equal(searchPlatforms('x.com')[0].name, 'twitter');
  assert.equal(
    searchPlatforms('https://www.instagram.com/p/C6uUxusvGfe/')[0].name,
    'Instagram'
  );
  assert.equal(searchPlatforms('youtu.be')[0].name, 'youtube');
  assert.equal(searchPlatforms('yotuube')[0].name, 'youtube');
  assert.ok(searchPlatforms('rss')[0].name.toLowerCase().includes('podcast'));
  assert.ok(!searchPlatforms('instagram')[0].broken);
  assert.ok(searchPlatforms('youtube', 3).length <= 3);
  assert.deepEqual(searchPlatforms('a'.repeat(100000)), []);
});

test('all supported languages include the full UI and preserve translation variables', () => {
  const dir = new URL('../src/locales/', import.meta.url);
  const flatten = (obj, prefix = '', map = {}) => {
    for (const [key, value] of Object.entries(obj)) {
      if (typeof value === 'string')
        map[prefix + key] = [...value.matchAll(/{{\s*[-\w.]+\s*}}/g)]
          .map((match) => match[0])
          .sort();
      else flatten(value, prefix + key + '.', map);
    }
    return map;
  };
  const expected = SUPPORTED_LANGUAGE_CODES.map((k) => k + '.json').sort();
  const base = JSON.parse(readFileSync(new URL('fr.json', dir), 'utf8'));
  const modules = readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isDirectory())
    .map((f) => f.name);
  assert.ok(modules.includes('desk'), 'desk translations');
  for (const name of modules)
    assert.ok(!(name in base), 'duplicate prefix ' + name);
  for (const folder of ['', ...modules.map((name) => name + '/')]) {
    const path = new URL(folder, dir);
    const keys = (code) =>
      flatten(JSON.parse(readFileSync(new URL(code + '.json', path), 'utf8')));
    const reference = keys('fr');
    assert.ok(Object.keys(reference).length > 0, 'empty catalogue ' + folder);
    assert.deepEqual(
      readdirSync(path)
        .filter((f) => f.endsWith('.json'))
        .sort(),
      expected,
      folder
    );
    for (const code of SUPPORTED_LANGUAGE_CODES)
      assert.deepEqual(keys(code), reference, folder + code);
  }
});
