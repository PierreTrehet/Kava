// Chrome serialises this function into the isolated world. It must remain
// self-contained. It never executes page scripts or fetches a resource.
export function inspectPage(expected, move = false, options = {}) {
  if (!['http:', 'https:'].includes(location.protocol)) return;
  if (options.activation) {
    const check = globalThis.__kavaFirstInspection;
    if (!check?.(options.activation)) return;
    delete globalThis.__kavaFirstInspection;
  }
  // With allFrames Chrome can inject into more than one permitted origin.
  // Never inspect another document unless this particular origin was chosen.
  if (
    options.origin &&
    (window === window.top || options.origin !== location.origin)
  )
    return;
  const found = new Map();
  const frames = new Set();
  const resources = new Set();
  const point = options.focus;
  const focused =
    point &&
    document.querySelectorAll(point.media ? 'audio,video' : 'a[href]')[
      point.index
    ];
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
  const conversation =
    currentX && location.pathname.match(/^\/(\w+|i\/web)\/status\/(\d+)/);
  const thread = !!conversation;
  const author = (name) =>
    name && !['i/web', 'i'].includes(name.toLowerCase())
      ? name.toLowerCase()
      : '';
  const text = (node) =>
    (node?.getAttribute('aria-label') || node?.textContent || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
  const visible = (node) =>
    node.getClientRects().length &&
    !node.closest('[hidden],[inert]') &&
    node.ownerDocument.defaultView.getComputedStyle(node).visibility !==
      'hidden';
  function safe(raw, base = document.baseURI) {
    if (!raw || raw.length > 8192) return;
    try {
      const u = new URL(raw, base);
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password)
        return;
      u.hash = '';
      return u;
    } catch {
      return;
    }
  }
  function sensitive(url) {
    try {
      if (
        /\/(?:token|auth|session|signature|expires?|private|access_token)(?:[=/]|%2f)/i.test(
          decodeURIComponent(url.pathname)
        )
      )
        return true;
    } catch {
      return true;
    }
    for (const [key, value] of url.searchParams) {
      if (
        /token|sig(?:nature)?|expires?|expiry|credential|x-amz|x-goog|accesskey|apikey|sessionid|(?:^|[_-])(?:key|auth|jwt|hash|session|secret|policy|pass(?:word)?|ticket|csrf|hdnt[sl]|hmac|access|e|exp)(?:$|[_-])/i.test(
          key
        ) ||
        value.length > 160 ||
        /^eyJ[\w-]+\./.test(value)
      )
        return true;
    }
    return false;
  }
  function durable(url) {
    return (
      url &&
      !sensitive(url) &&
      !['twimg.com', 'cdninstagram.com', 'fbcdn.net', 'googlevideo.com'].some(
        (name) => site(url.hostname, name)
      )
    );
  }
  const pageUrl = safe(location.href);
  const stablePage = durable(pageUrl) ? pageUrl.href : null;
  function details(u) {
    return {
      stream: /\.m3u8$/i.test(u.pathname)
        ? 'hls'
        : /\.mpd$/i.test(u.pathname)
          ? 'dash'
          : 'direct',
      kind: /\.(?:mp3|m4a|ogg|oga|opus|wav|flac|aac|weba)$/i.test(u.pathname)
        ? 'audio'
        : 'video'
    };
  }
  function images(nodes) {
    const urls = new Set();
    for (const el of nodes) {
      const img = safe(
        el.tagName === 'IMG' ? el.currentSrc || el.src : el.poster || el.content
      );
      if (
        img?.protocol === 'https:' &&
        !img.port &&
        img.href.length <= 4096 &&
        !sensitive(img)
      ) {
        // The desktop supplies Instagram artwork through an opaque ticket.
        if (
          ['cdninstagram.com', 'fbcdn.net'].some((name) =>
            site(img.hostname, name)
          )
        )
          continue;
        img.search = '';
        urls.add(img.href);
      }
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
  function record(url, label, auto, key, covers, info = {}) {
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
      if (existing.post && info.focused) existing.focused = true;
      // The same public file can be present in several players. Keep a
      // single transfer choice and show every player that can use it.
      if (info.player && existing.player) {
        const players = new Set([
          existing.player,
          ...(existing.alsoAt || []),
          info.player
        ]);
        existing.protected ||= !!info.protected;
        if (
          !info.focused &&
          (existing.focused || existing.active || !info.active)
        ) {
          existing.alsoAt = [...players].filter((n) => n !== existing.player);
          return;
        }
        info = {
          ...info,
          protected: existing.protected,
          alsoAt: [...players].filter((n) => n !== info.player)
        };
      }
      if (info.player || (existing.suggestion && !info.suggestion))
        Object.assign(existing, info, {
          label: label || existing.label,
          auto,
          suggestion: false
        });
    } else if (found.size < 300) {
      found.set(key, {
        url,
        label: label || new URL(url).hostname,
        auto,
        key,
        covers,
        ...info
      });
    }
  }
  function match(raw, label, evidence = false, covers = [], info = {}) {
    const add = (url, name, auto = true, key = url, extra = {}) =>
      record(url, name, auto && !info.suggestion, key, covers, {
        ...extra,
        ...info
      });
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
        'x:' + m[2],
        { post: m[2], author: author(m[1]) }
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
      /\.(?:mp4|m4v|webm|mov|mkv|mp3|m4a|ogg|oga|opus|wav|flac|aac|weba|m3u8|mpd)$/i.test(
        p
      )
    ) {
      if (!durable(u)) return false;
      add(u.href, label || p.split('/').pop(), false, u.href, details(u));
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
      posters,
      {
        suggestion: !!post.closest('aside,[data-testid="sidebarColumn"]'),
        focused: !!(
          currentX &&
          point?.media &&
          focused &&
          post.contains(focused)
        )
      }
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
  const generic = !currentX && !currentIg && !here;
  let player = 0;
  function media(el) {
    const index = ++player;
    const label = (
      el.title ||
      el.getAttribute('aria-label') ||
      text(el.closest('figure')?.querySelector('figcaption')) ||
      el.ownerDocument.title ||
      'Lecteur ' + index
    ).slice(0, 120);
    const sources = new Set(
      [
        el.src,
        ...Array.from(el.querySelectorAll('source[src]'), (src) => src.src),
        el.currentSrc
      ].filter(Boolean)
    );
    const active = !el.paused && !el.ended;
    const kind = el.tagName === 'AUDIO' ? 'audio' : 'video';
    const info = {
      player: index,
      kind,
      active,
      via: 'player',
      protected: !!el.mediaKeys,
      focused: focused === el
    };
    const covers = images([el]);
    const choices = [...sources]
      .map((raw) => safe(raw, el.baseURI))
      .filter(durable)
      .slice(0, 16);
    for (const [position, u] of choices.entries()) {
      const source = {
        ...details(u),
        ...info,
        current: u.href === el.currentSrc,
        ...(choices.length > 1
          ? { alternative: position + 1, alternatives: choices.length }
          : {})
      };
      if (!match(u.href, label, true, covers, source))
        record(u.href, label, false, u.href, covers, source);
    }
    // A blob, signed source or unloaded player is only evidence. Never pass
    // the private address around. A generic document may contain many players.
    if (!choices.length) {
      const page = safe(el.ownerDocument.URL);
      const url = durable(page) ? page.href : stablePage;
      if (!url) return;
      // Track replacement of a signed or blob source in this isolated
      // document only. The URL never leaves the page. Returning to the
      // same slot with different content requires a fresh user choice.
      const state = (globalThis.__kavaPlayers ??= {
        entries: new WeakMap(),
        sequence: 0
      });
      const src = el.currentSrc || el.src || [...sources][0] || '';
      let current = state.entries.get(el);
      if (!current || current.src !== src) {
        current = { src, revision: ++state.sequence };
        state.entries.set(el, current);
      }
      record(url, label, false, 'player:' + index + ':' + url, covers, {
        ...info,
        revision: current.revision,
        temporary: true
      });
    }
  }
  function metadata(root) {
    function suggest(raw, label, kind, base) {
      if (typeof raw !== 'string') return;
      const u = safe(raw, base);
      if (!durable(u)) return;
      const info = { ...details(u), kind, suggestion: true, via: 'metadata' };
      if (!match(u.href, label, false, [], info))
        record(u.href, label, false, u.href, [], info);
    }
    for (const meta of root.querySelectorAll('meta[content]')) {
      const prop = meta.getAttribute('property') || meta.name;
      if (
        !/^(?:og:(?:audio|video)(?::(?:url|secure_url))?|twitter:player(?::stream)?)$/i.test(
          prop
        )
      )
        continue;
      suggest(
        meta.content,
        meta.ownerDocument.title,
        prop.includes('audio') ? 'audio' : 'video',
        meta.baseURI
      );
    }
    let budget = 500;
    function visit(entry, base, depth) {
      if (--budget < 0 || depth > 7 || !entry || typeof entry !== 'object')
        return;
      const types = [entry['@type']].flat();
      if (types.includes('VideoObject') || types.includes('AudioObject')) {
        const kind = types.includes('AudioObject') ? 'audio' : 'video';
        const label =
          typeof entry.name === 'string' ? entry.name.slice(0, 120) : '';
        suggest(entry.contentUrl || entry.embedUrl, label, kind, base);
      }
      for (const value of Object.values(entry)) {
        if (budget <= 0) break;
        if (typeof value === 'object') visit(value, base, depth + 1);
      }
    }
    for (const script of root.querySelectorAll(
      'script[type="application/ld+json"]'
    )) {
      if (budget <= 0) break;
      if (script.textContent.length > 256 * 1024) continue;
      try {
        visit(JSON.parse(script.textContent), script.baseURI, 0);
      } catch {
        /* A malformed suggestion must not hide the real players. */
      }
    }
  }
  const roots = [document];
  let budget = 30000;
  for (const root of roots) {
    // X, Instagram and known services supply canonical stable pages. Never
    // widen a story/post scan to the site's media CDN or a neighbouring tray.
    if (generic) {
      for (const el of root.querySelectorAll('video,audio')) {
        if (visible(el) || (!el.paused && !el.ended)) media(el);
      }
    }
    for (const a of root.querySelectorAll('a[href],iframe[src]')) {
      if (!visible(a) || a.closest('[data-testid="placementTracking"]'))
        continue;
      const evidence = a.querySelector(
        'video,audio,svg[aria-label="Reel"],svg[aria-label="Video"],svg[aria-label="Vidéo"]'
      );
      const iframe = a.tagName === 'IFRAME';
      const matched = match(
        a.href || a.src,
        a.title || text(a),
        !!evidence || (currentX && focused === a),
        images(a.querySelectorAll('video[poster],img[src]')),
        {
          suggestion: !!a.closest('aside,[data-testid="sidebarColumn"]'),
          via: iframe ? 'frame' : 'link',
          focused: focused === a
        }
      );
      if (!matched && focused === a) {
        const url = safe(a.href);
        if (durable(url))
          record(url.href, text(a), false, url.href, [], {
            focused: true,
            via: 'link'
          });
      }
      if (generic && iframe && !matched) {
        const frame = safe(a.src, a.baseURI);
        if (!frame) continue;
        if (frame.origin !== location.origin) {
          if (frames.size < 12) frames.add(frame.origin);
        } else if (a.contentDocument && roots.length < 32) {
          roots.push(a.contentDocument);
        }
      }
    }
    if (!generic) continue;
    metadata(root);
    // Only open roots can be inspected. Bound the traversal on large pages.
    for (const el of root.querySelectorAll('*')) {
      if (--budget < 0 || roots.length >= 32) break;
      if (el.shadowRoot && visible(el)) roots.push(el.shadowRoot);
    }
  }
  // Resource Timing belongs to one document. Request neither webRequest nor
  // HTTP headers. Read only media-shaped entries that started after the click,
  // and only for a visible tab within the 30-second observation window.
  if (
    generic &&
    options.observeSince &&
    !document.hidden &&
    Date.now() - options.observeSince <= 30000 &&
    ![...found.values()].some((entry) => entry.protected)
  ) {
    const candidates = new Map();
    const masters = new Set();
    for (const entry of performance.getEntriesByType('resource').slice(-500)) {
      if (performance.timeOrigin + entry.startTime < options.observeSince)
        continue;
      const url = safe(entry.name);
      if (
        !durable(url) ||
        !/\.(?:m3u8|mpd|mp4|m4a|webm|mkv|mov|mp3|ogg|opus|wav|flac)$/i.test(
          url.pathname
        )
      )
        continue;
      const name = url.pathname.split('/').pop();
      if (
        /^(?:init|chunk|frag(?:ment)?|part|seg(?:ment)?)[-_.\d]/i.test(name) ||
        /^\d{3,}\.(?:mp4|m4a)$/i.test(name)
      )
        continue;
      if (
        url.origin !== location.origin &&
        !options.domains?.includes(url.origin)
      ) {
        if (resources.size < 12) resources.add(url.origin);
        continue;
      }
      const directory = new URL('.', url).href;
      const master = /^(?:master|manifest|multivariant|index)\.m3u8$/i.test(
        name
      );
      if (master) masters.add(directory);
      candidates.set(url.href, { name, directory });
    }
    for (const [url, { name, directory }] of candidates) {
      // A CDN directory may contain several works. Collapse obvious rendition
      // names only, without treating every neighbouring playlist as one.
      if (
        /\.m3u8$/i.test(name) &&
        [...masters].some((dir) => {
          if (!directory.startsWith(dir)) return false;
          const relative = directory.slice(dir.length) + name;
          return /(?:^|\/)(?:\d{2,5}(?:x\d{2,5})?(?:p\d*)?|(?:audio|video|stream|chunklist|variant|rendition|track|[av]\d+)(?:[-_.][^/]*)?)(?:\/|\.m3u8$)/i.test(
            relative
          );
        })
      )
        continue;
      match(url, name, false, [], { via: 'resource' });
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
    stablePage,
    generic,
    resources: [...resources],
    items: [...found.values()].sort(
      (a, b) =>
        Number(!!b.focused) - Number(!!a.focused) ||
        Number(!!b.active) - Number(!!a.active) ||
        Number(!!a.suggestion) - Number(!!b.suggestion)
    ),
    players: player,
    frames: [...frames],
    currentPost: conversation?.[2],
    currentAuthor: author(conversation?.[1]),
    collapsed:
      thread &&
      !!document.querySelector(
        'button[aria-expanded="false"],[data-testid="showMore"]'
      ),
    top,
    bottom,
    thread
  };
}
