import identities from './platform-identities.json' with { type: 'json' };

// Keep extractors distinct from hosts. Arbitrary pasted paths, credentials
// and query values must never supply a service key or an image URL.
export interface Service {
  domain: string;
  name: string;
  logo?: string;
  extractors: string[];
}
const byLabel = new Map<string, Service>();
const byHost = new Map<string, Service>();
const byExtractor = new Map<string, Service>();
const records: Record<string, (string | string[])[]> = identities;
export const SERVICES: Service[] = Object.entries(records).map(
  ([domain, [name, ext, extractors]]) => {
    const service: Service = {
      domain,
      name: String(name),
      logo: ext ? './platforms/' + domain + '.' + ext : undefined,
      extractors: extractors as string[]
    };
    byHost.set(domain, service);
    byLabel.set(service.name.toLowerCase(), service);
    for (const key of service.extractors) byExtractor.set(key, service);
    return service;
  }
);
// Only documented service domains, alternate country domains and known
// players. An article embedding someone else's video is not a service alias.
const aliases: Record<string, string[]> = {
  'adobe.com': ['adobeconnect.com'],
  'aol.com': ['aol.ca', 'aol.co.uk', 'aol.de', 'aol.jp'],
  'bilibili.com': ['b23.tv'],
  'brightcove.com': ['brightcove.net'],
  'canalplus.com': ['mycanal.fr'],
  'canalc2.tv': ['archives-canalc2.u-strasbg.fr'],
  'cloudycdn.services': ['embed.backscreen.com'],
  'dailymotion.com': ['dai.ly', 'dailymotion.fr'],
  'dplay.se': [
    'dplay.dk',
    'dplay.no',
    'dplay.fi',
    'dplay.jp',
    'it.dplay.com',
    'es.dplay.com',
    'discoveryplus.dk',
    'discoveryplus.es',
    'discoveryplus.fi',
    'discoveryplus.no',
    'discoveryplus.se'
  ],
  'espn.com': ['espn.go.com', 'espnfc.com', 'espnfc.us'],
  'eurosport.com': [
    'eurosport.com.tr',
    'eurosport.de',
    'eurosport.dk',
    'eurosport.es',
    'eurosport.fr',
    'eurosport.hu',
    'eurosport.it',
    'eurosport.nl',
    'eurosport.no',
    'eurosport.ro'
  ],
  'facebook.com': ['fb.com', 'fb.watch'],
  'francetvinfo.fr': ['franceinfo.fr'],
  'gbnews.com': ['gbnews.uk'],
  'helsinkikanava.fi': [
    'asahitv.fi',
    'hyvinvointitv.fi',
    'inez.fi',
    'permanto.fi',
    'suite.icareus.com',
    'videos.minifiddlers.org'
  ],
  'huffpost.com': ['huffingtonpost.com'],
  'iheart.com': ['iheartpodcastnetwork.com'],
  'instagram.com': ['instagr.am'],
  'jiosaavn.com': ['saavn.com'],
  'jwplatform.com': ['cdn.jwplayer.com'],
  'nebula.tv': ['watchnebula.com'],
  'nfb.ca': ['onf.ca'],
  'nfl.com': ['buffalobills.com', 'chiefs.com', 'raiders.com'],
  'nicovideo.jp': ['nico.ms'],
  'oc-video1.ruhr-uni-bochum.de': [
    'opencast.informatik.kit.edu',
    'electures.uni-muenster.de',
    'oc-presentation.ltcc.tuwien.ac.at',
    'medien.ph-noe.ac.at',
    'oc-video.ruhr-uni-bochum.de',
    'opencast.informatik.uni-goettingen.de',
    'heicast.uni-heidelberg.de',
    'opencast.hawk.de',
    'opencast.hs-osnabrueck.de',
    'opencast.uni-koeln.de',
    'media.opencast.hochschule-rhein-waal.de',
    'matterhorn.dce.harvard.edu',
    'hs-harz.opencast.uni-halle.de',
    'videocampus.urz.uni-leipzig.de',
    'media.uct.ac.za',
    'vid.igb.illinois.edu',
    'cursosabertos.c3sl.ufpr.br',
    'mcmedia.missioncollege.org',
    'clases.odon.edu.uy',
    'oc-p.uni-jena.de'
  ],
  'palcomp3.com.br': ['palcomp3.com'],
  'pinterest.com': ['pinterest.ca'],
  'redbull.com': ['redbull.tv'],
  'reddit.com': ['redd.it', 'redditmedia.com'],
  'skaties.lv': ['tv3play.ee', 'tv3play.tv3.ee', 'tvplay.lv'],
  'soundcloud.com': ['snd.sc'],
  'southpark.de': [
    'southpark.cc.com',
    'southparkstudios.co.uk',
    'southparkstudios.com',
    'southpark.lat'
  ],
  'taptap.io': ['taptap.cn'],
  'telegram.org': ['t.me'],
  'tiktok.com': ['tiktokv.com'],
  'tunein.com': ['tun.in'],
  'unity.com': ['unity3d.com'],
  'videolectures.net': [
    'flexilearn.viidea.net',
    'kpk.viidea.com',
    'inside.viidea.net'
  ],
  'vimeo.com': ['vimeopro.com'],
  'vk.com': ['vk.ru', 'vkvideo.ru'],
  'vkplay.live': ['live.vkplay.ru', 'live.vkvideo.ru'],
  'vocaroo.com': ['voca.ro'],
  'weibo.com': ['weibo.cn'],
  'wistia.com': ['wistia.net'],
  'x.com': ['twitter.com', 't.co', 'amp.twimg.com'],
  'youtube.com': ['youtube-nocookie.com', 'youtu.be', 'youtubekids.com'],
  'zingmp3.vn': ['mp3.zing.vn']
};
for (const [primary, domains] of Object.entries(aliases)) {
  const service = byHost.get(primary);
  if (service) for (const domain of domains) byHost.set(domain, service);
}

export function serviceByHost(host: string) {
  let candidate = host.toLowerCase().replace(/\.$/, '');
  while (candidate.includes('.')) {
    const found = byHost.get(candidate);
    if (found) return found;
    candidate = candidate.slice(candidate.indexOf('.') + 1);
  }
}
export function serviceForUrl(text?: string | null) {
  if (!text || !/^https?:\/\//i.test(text.trim())) return;
  try {
    const url = new URL(text);
    if (url.username || url.password) return;
    return serviceByHost(url.hostname);
  } catch {
    return;
  }
}
export function serviceForSource(source?: string | null) {
  const value = source?.trim().toLowerCase();
  if (!value) return;
  return (
    byHost.get(value) ??
    byLabel.get(value) ??
    byExtractor.get(value) ??
    serviceByHost(value)
  );
}
export function serviceForExtractor(name: string) {
  return byExtractor.get(name.toLowerCase());
}

// Only return a specific extractor for a URL pattern we can identify.
// Other URLs retain the service-wide warning (a partial outage is possible).
export function extractorForUrl(service: Service, url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  const path = parsed.pathname;
  const host = parsed.hostname.replace(/\.$/, '');
  const [, first, second] = path.split('/');
  let id: string | undefined;
  switch (service.domain) {
    case 'adobe.com':
      if (host.endsWith('.adobeconnect.com')) id = 'adobeconnect';
      else if (host === 'video.tv.adobe.com' && first === 'v') id = 'adobetv';
      break;
    case 'loom.com':
      if (first === 'share' && second === 'folder') id = 'loom:folder';
      else if ((first === 'share' || first === 'embed') && second) id = 'loom';
      break;
    case 'murrtube.net':
      if (first === 'videos' || first === 'v') id = 'murrtube';
      else if (first && !second) id = 'murrtubeuser';
      break;
    case 'nbcolympics.com':
      if (host === 'stream.nbcolympics.com') id = 'nbcolympics:stream';
      else if (first === 'video' || first === 'videos') id = 'nbcolympics';
      break;
    case 'thechosen.tv':
      if (first === 'group') id = 'thechosengroup';
      else if (first === 'watch' || first === 'video') id = 'thechosen';
      break;
    case 'yappy.media':
      if (first === 'video') id = 'yappy';
      else if (first === 'profile') id = 'yappyprofile';
      break;
    case 'instagram.com':
      if (
        first !== 'share' &&
        /^\/(?:[^/]+\/)?(?:p|reels?|tv)\/(?!audio\/)[^/]+/.test(path)
      )
        id = 'instagram';
      else if (first === 'stories') id = 'instagram:story';
      else if (path.startsWith('/explore/tags/')) id = 'instagram:tag';
      else if (
        /^\/[A-Za-z0-9._]+\/?$/.test(path) &&
        ![
          'explore',
          'accounts',
          'direct',
          'about',
          'reels',
          'p',
          'tv',
          'reel'
        ].includes(first)
      )
        id = 'instagram:user';
      break;
    case 'tiktok.com':
      if (host === 'vm.tiktok.com' || host === 'vt.tiktok.com' || first === 't')
        id = 'vm.tiktok';
      else if (first === 'embed' || /^\/(?:@[^/]+|share)\/video\//.test(path))
        id = 'tiktok';
      else if (/^\/@[^/]+\/collection\//.test(path)) id = 'tiktok:collection';
      else if (/^\/@[^/]+\/live/.test(path)) id = 'tiktok:live';
      else if (/^\/@[^/]+\/?$/.test(path)) id = 'tiktok:user';
      else if (first === 'tag') id = 'tiktok:tag';
      else if (first === 'music') id = 'tiktok:sound';
      else if (first === 'sticker' || first === 'effect') id = 'tiktok:effect';
      break;
    case 'youtube.com':
      if (
        host === 'youtu.be' ||
        first === 'shorts' ||
        (first === 'watch' && parsed.searchParams.has('v'))
      )
        id = 'youtube';
      else if (first === 'playlist') id = 'youtube:playlist';
      else if (first === 'embed' || first === 'live') id = 'youtube';
      else if (first === 'results')
        id =
          host === 'music.youtube.com'
            ? 'youtube:music:search_url'
            : 'youtube:search_url';
      else if (first === 'clip') id = 'youtube:clip';
      else if (/^\/(@|channel\/|c\/)/.test(path)) id = 'youtube:tab';
      break;
    case 'x.com':
      if (host === 't.co') id = 'twitter:shortener';
      else if (host === 'amp.twimg.com') id = 'twitter:amplify';
      else if (first === 'i' && second === 'broadcasts')
        id = 'twitter:broadcast';
      else if (path.includes('/status/') || path.includes('/statuses/'))
        id = 'twitter';
      else if (path.includes('/spaces/')) id = 'twitter:spaces';
      break;
    case 'twitch.tv':
      if (path.includes('/clip/') || host === 'clips.twitch.tv')
        id = 'twitch:clips';
      else if (first === 'videos') id = 'twitch:vod';
      else if (first === 'collections') id = 'twitch:collection';
      else if (
        second === 'clips' ||
        (second === 'videos' && parsed.searchParams.get('filter') === 'clips')
      )
        id = 'twitch:videos:clips';
      else if (
        second === 'videos' &&
        parsed.searchParams.get('filter') === 'collections'
      )
        id = 'twitch:videos:collections';
      else if (second === 'videos' || second === 'profile')
        id = 'twitch:videos';
      else if (first && !second) id = 'twitch:stream';
      break;
    case 'soundcloud.com':
      if (first === 'player' && parsed.searchParams.has('url'))
        id = 'soundcloudembed';
      else if (first === 'playlists' && host.startsWith('api'))
        id = 'soundcloud:playlist';
      else if (first === 'users' && host === 'api.soundcloud.com')
        id = 'soundcloud:user:permalink';
      else if (/^\/[^/]+\/sets\/[^/]/.test(path)) id = 'soundcloud:set';
      else if (/^\/[^/]+\/[^/]+\/(albums|sets|recommended)\/?$/.test(path))
        id = 'soundcloud:related';
      else if (
        host !== 'snd.sc' &&
        /^\/[^/]+(?:\/(?:tracks|albums|sets|reposts|likes|spotlight|comments))?\/?$/.test(
          path
        )
      )
        id = 'soundcloud:user';
      else if (/^\/[^/]+\/[^/]+\/?$/.test(path)) id = 'soundcloud';
      break;
    case 'vimeo.com':
      if (
        /^\/\d+/.test(path) ||
        (host === 'player.vimeo.com' && first === 'video')
      )
        id = 'vimeo';
      else if (host.endsWith('vimeopro.com')) id = 'vimeo:pro';
      else if (first === 'showcase' || first === 'album') id = 'vimeo:album';
      else if (first === 'groups') id = 'vimeo:group';
      else if (first === 'ondemand') id = 'vimeo:ondemand';
      else if (first === 'channels') id = 'vimeo:channel';
      else if (first === 'event') id = 'vimeo:event';
      break;
    case 'facebook.com':
      if (first === 'reel') id = 'facebook:reel';
      else if (first === 'flx' && second === 'warn') id = 'facebookredirecturl';
      else if (first === 'ads' && second === 'library') id = 'facebook:ads';
      else if (first === 'watch' || path.includes('/videos/')) id = 'facebook';
      else if (first === 'plugins' && second === 'video.php')
        id = 'facebookpluginsvideo';
      break;
    case 'linkedin.com':
      if (first === 'learning')
        id =
          path.split('/').filter(Boolean).length >= 3
            ? 'linkedin:learning'
            : 'linkedin:learning:course';
      else if (first === 'events') id = 'linkedin:events';
      else if (first === 'posts' || first === 'feed') id = 'linkedin';
      break;
    case 'bandcamp.com':
      if (first === 'track') id = 'bandcamp';
      else if (first === 'album') id = 'bandcamp:album';
      else if (
        host !== 'www.bandcamp.com' &&
        host.endsWith('.bandcamp.com') &&
        (!first || first === 'music')
      )
        id = 'bandcamp:user';
      break;
    case 'dailymotion.com':
      if (first === 'video' || host === 'dai.ly') id = 'dailymotion';
      else if (first === 'playlist') id = 'dailymotion:playlist';
      else if (first === 'search') id = 'dailymotion:search';
      else if (first === 'user') id = 'dailymotion:user';
      break;
  }
  return id && service.extractors.includes(id)
    ? id
    : service.extractors.length === 1
      ? service.extractors[0]
      : undefined;
}

/** Services explicitly rejected by the bundled engine are not "compatible".
 * Keep this conservative. An unknown host may still use generic media links. */
const protectedHosts = new Set([
  'open.spotify.com',
  'deezer.com',
  'music.amazon.com',
  'disneyplus.com',
  'play.hbomax.com',
  'peacocktv.com',
  'channel4.com',
  'channel5.com',
  'tv.apple.com',
  'hulu.com',
  'primevideo.com',
  'paramountplus.com',
  'crunchyroll.com',
  'viki.com',
  'mubi.com',
  '6play.fr',
  'rtlplay.be',
  'tv5mondeplus.com',
  'tvnz.co.nz',
  'joyn.de',
  'tv.rakuten.co.jp',
  'plus.rtl.de',
  'crackle.com',
  'philo.com',
  'ctv.ca',
  'tsn.ca',
  'noovo.ca',
  'zee5.com'
]);
const unsupportedHosts = new Set([
  'suno.com',
  'udio.com',
  'motherless.com',
  'dood.to',
  'dood.watch',
  'filemoon.sx',
  'viewsb.com'
]);
export function restrictionForUrl(
  text: string
): 'protected' | 'unsupported' | undefined {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return;
  const host = url.hostname
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  if (unsupportedHosts.has(host)) return 'unsupported';
  if (
    protectedHosts.has(host) ||
    host.endsWith('.disneyplus.com') ||
    (/^amazon\.(?:[a-z]{2,3}\.)?[a-z]{2,3}$/.test(host) &&
      url.pathname.startsWith('/gp/video/')) ||
    /^music\.amazon\.(?:[a-z]{2,3}\.)?[a-z]{2,3}$/.test(host)
  )
    return 'protected';
}
