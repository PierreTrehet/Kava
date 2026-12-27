// Injected into Chrome's isolated world. No page scripts, cookies or network access.
export function inspectPage(expected, move = false) {
  const found = new Map();
  const site = (host, root) => host === root || host.endsWith('.' + root);
  const x = (host) => site(host, 'x.com') || site(host, 'twitter.com');
  const instagram = (host) => site(host, 'instagram.com');
  const currentX = x(location.hostname);
  const currentIg = instagram(location.hostname);
  if (expected && location.href !== expected)
    return {
      navigated: true,
      instagram: currentIg && new URL(expected).origin === location.origin
    };
  const thread = currentX && /\/status\/\d+/.test(location.pathname);
  const text = (node) =>
    (node?.getAttribute('aria-label') || node?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
  const visible = (node) =>
    node.getClientRects().length && !node.closest('[hidden],[inert]');
  function safe(raw) {
    if (!raw || raw.length > 8192) return;
    try {
      const u = new URL(raw, document.baseURI);
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password)
        return;
      u.hash = '';
      return u;
    } catch {
      return;
    }
  }
  function images(nodes) {
    const urls = new Set();
    for (const el of nodes) {
      const img = safe(
        el.tagName === 'IMG' ? el.currentSrc || el.src : el.poster || el.content
      );
      if (img?.protocol === 'https:' && !img.port && img.href.length <= 4096)
        urls.add(img.href);
      if (urls.size === 50) break;
    }
    return [...urls];
  }
  // The Instagram viewer keeps neighbouring stories and the profile in the
  // DOM. Only the open URL identifies the requested tray, even on a photo
  // or while a blob player is loading. Never expand trays found in the feed.
  if (currentIg) {
    const match = location.pathname.match(
      /^\/stories\/(?:highlights\/(\d+)|(?!highlights(?:\/|$))([\w.]+)(?:\/(\d+))?)\/?$/
    );
    if (match) {
      const [, highlight, account, story] = match;
      const url =
        'https://www.instagram.com' + location.pathname.replace(/\/?$/, '/');
      const label = highlight
        ? 'Stories à la une'
        : (story ? 'Story' : 'Stories') + ' de @' + account;
      const covers = story
        ? images(document.querySelectorAll('meta[property="og:image"]'))
        : [];
      return {
        page: location.href,
        title: label + ' · Instagram',
        items: [
          { key: url, url, label, auto: true, covers, collection: !story }
        ],
        viewer: true,
        top: scrollY,
        bottom: true
      };
    }
  }
  function record(url, label, auto, key, covers) {
    const existing = found.get(key);
    if (existing) {
      // A YouTube suggestion often links first from a duration overlay, then its title.
      const time = /^(?:\d+:){1,2}\d{2}$/;
      if (
        (existing.label === 'YouTube' || time.test(existing.label)) &&
        label &&
        !time.test(label)
      )
        existing.label = label;
      if (covers.length && !existing.covers?.length) existing.covers = covers;
    } else if (found.size < 300) {
      found.set(key, {
        url,
        label: label || new URL(url).hostname,
        auto,
        key,
        covers
      });
    }
  }
  function match(raw, label, evidence = false, covers = []) {
    const add = (url, name, auto = true, key = url) =>
      record(url, name, auto, key, covers);
    const u = safe(raw);
    if (!u) return false;
    const { hostname: h, pathname: p } = u;
    let m;
    if (
      x(h) &&
      (m = p.match(/^\/([\w]+|i\/web)\/status\/(\d+)(?:\/video\/\d+)?\/?$/))
    ) {
      if (currentX && !evidence && !p.includes('/video/')) return false;
      add(
        'https://x.com/' + m[1] + '/status/' + m[2],
        label || 'Publication X',
        true,
        'x:' + m[2]
      );
    } else if (
      instagram(h) &&
      (m = p.match(/^\/(?:[\w.]+\/)?(reels?|tv|p)\/([\w-]+)\/?$/))
    ) {
      const type = m[1] === 'reels' ? 'reel' : m[1];
      // A carousel may open on a photo and still contain playable clips.
      if (currentIg && type === 'p' && !evidence && raw !== location.href)
        return false;
      add(
        'https://www.instagram.com/' + type + '/' + m[2] + '/',
        label || 'Instagram',
        true,
        'ig:' + m[2]
      );
    } else if (
      instagram(h) &&
      /^\/stories\/(?!highlights\/)[\w.]+\/\d+\/?$/.test(p)
    ) {
      add(
        'https://www.instagram.com' + p.replace(/\/?$/, '/'),
        label || 'Story Instagram'
      );
    } else if (
      site(h, 'youtube.com') ||
      h === 'youtu.be' ||
      site(h, 'youtube-nocookie.com')
    ) {
      const id =
        h === 'youtu.be'
          ? p.slice(1)
          : p === '/watch'
            ? u.searchParams.get('v')
            : p.match(/^\/(?:shorts|embed|live)\/([\w-]+)/)?.[1];
      if (!id || !/^[\w-]{11}$/.test(id)) return false;
      add('https://www.youtube.com/watch?v=' + id, label || 'YouTube');
    } else if (site(h, 'tiktok.com') && /^\/@[\w.]+\/video\/\d+\/?$/.test(p)) {
      add('https://www.tiktok.com' + p, label || 'TikTok');
    } else if (
      site(h, 'soundcloud.com') &&
      /^\/(?!discover\/|you\/|search\/|charts\/|stations\/)[\w-]+\/(?!sets\/?$|likes\/?$|tracks\/?$|reposts\/?$|followers\/?$)[\w-]+\/?$/.test(
        p
      )
    ) {
      add(
        'https://soundcloud.com' + p.replace(/\/$/, ''),
        label || 'SoundCloud'
      );
    } else if (
      site(h, 'vimeo.com') &&
      (m = p.match(/^\/(?:video\/)?(\d+)\/?$/))
    ) {
      add('https://vimeo.com/' + m[1], label || 'Vimeo');
    } else if (
      site(h, 'dailymotion.com') &&
      (m = p.match(/^\/(?:embed\/)?video\/([a-z0-9]+)/i))
    ) {
      add('https://www.dailymotion.com/video/' + m[1], label || 'Dailymotion');
    } else if (site(h, 'bandcamp.com') && /^\/track\/[\w-]+\/?$/.test(p)) {
      add('https://' + h + p, label || 'Bandcamp');
    } else if (
      site(h, 'facebook.com') &&
      (m = p.match(/^\/(?:reel|[\w.]+\/videos)\/(\d+)\/?$/))
    ) {
      add(
        'https://www.facebook.com' + p,
        label || 'Facebook',
        true,
        'fb:' + m[1]
      );
    } else if (
      /\.(?:mp4|m4v|webm|mov|mp3|m4a|ogg|opus|wav|flac|aac|m3u8|mpd)$/i.test(p)
    ) {
      if (
        ['twimg.com', 'cdninstagram.com', 'fbcdn.net', 'googlevideo.com'].some(
          (s) => site(h, s)
        )
      )
        return false;
      add(u.href, label || p.split('/').pop(), false);
    } else return false;
    return true;
  }

  const articles = document.querySelectorAll('article,[data-testid="tweet"]');
  const videoSelector = [
    'video',
    'audio',
    '[data-testid="videoPlayer"]',
    '[data-testid="videoComponent"]',
    '[data-testid="videoPlayerContainer"]',
    'img[src*="twimg.com/ext_tw_video_thumb/"]',
    'img[src*="twimg.com/amplify_video_thumb/"]',
    '[aria-label="Reel"]',
    '[aria-label="Video"]',
    '[aria-label="Vidéo"]'
  ].join(',');
  for (const post of articles) {
    if (!visible(post) || post.closest('[data-testid="placementTracking"]'))
      continue;
    const video = post.querySelector(videoSelector);
    if (!video) continue;
    const time = post.querySelector('a[href] time')?.closest('a');
    const permalink =
      time ||
      post.querySelector(
        currentX
          ? 'a[href*="/status/"]'
          : 'a[href*="/reel/"],a[href*="/p/"],a[href*="/tv/"]'
      );
    const posters = images(
      post.querySelectorAll(
        'video[poster],img[src*="twimg.com/ext_tw_video_thumb/"],img[src*="twimg.com/amplify_video_thumb/"]'
      )
    );
    const matched = match(
      permalink?.href,
      text(post.querySelector('[data-testid="tweetText"],h1,h2')) || text(post),
      true,
      posters
    );
    if (!matched && (currentIg || thread) && !post.closest('aside'))
      match(location.href, document.title, true, posters);
  }
  // The root of a conversation is often text-only. A poster or player
  // provides evidence for it just like for any other reply.
  const here = match(
    location.href,
    document.title,
    (!currentX && !currentIg) ||
      (!articles.length &&
        !!document.querySelector('video,[data-testid="videoPlayer"]')),
    images(
      document.querySelectorAll(
        'meta[property="og:image"],meta[name="twitter:image"]'
      )
    )
  );
  for (const a of document.querySelectorAll('a[href],iframe[src]')) {
    if (!visible(a) || a.closest('[data-testid="placementTracking"]')) continue;
    if (thread && a.closest('aside,[data-testid="sidebarColumn"]')) continue;
    const player = a.querySelector(
      'video,audio,svg[aria-label="Reel"],svg[aria-label="Video"],svg[aria-label="Vidéo"]'
    );
    match(
      a.href || a.src,
      a.title || text(a),
      !!player,
      images(a.querySelectorAll('video[poster],img[src]'))
    );
  }
  if (!currentX && !currentIg && !here) {
    for (const el of document.querySelectorAll('video,audio')) {
      if (!visible(el)) continue;
      const u = safe(
        el.currentSrc ||
          el.getAttribute('src') ||
          el.querySelector('source')?.src
      );
      const label =
        el.title ||
        text(el.closest('figure')?.querySelector('figcaption')) ||
        document.title;
      if (!u) {
        const page = safe(location.href);
        if (page) record(page.href, label, false, page.href, images([el]));
      } else if (!match(u.href, label, false, images([el]))) {
        record(u.href, label, false, u.href, images([el]));
      }
    }
  }
  const top = scrollY,
    bottom = top + innerHeight >= document.documentElement.scrollHeight - 4;
  if (move && !bottom)
    window.scrollBy({
      top: Math.floor(innerHeight * 0.78),
      behavior: 'instant'
    });
  return {
    page: location.href,
    title: document.title.slice(0, 100),
    items: [...found.values()],
    top,
    bottom,
    thread
  };
}
