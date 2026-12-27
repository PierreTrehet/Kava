import { inspectPage } from './detect.js';

const $ = (id) => document.getElementById(id);
const win = await chrome.windows.getCurrent();
const key = 'scan-' + win.id;
const LIMIT = 50;
const instagramIssues = {
  update:
    'Dans le menu de la feuille près de l’horloge, choisis « Quitter Kava » pour activer la mise à jour, puis réessaie.',
  instagram:
    'Accès indisponible. Vérifie ta connexion à Instagram dans Kava, sous Réglages → Comptes connectés.',
  'instagram-empty': 'Aucune vidéo avec son disponible pour ce lien.'
};
let current,
  sending = false;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rows = () => [...current.posts.values()].flatMap((post) => post.tracks);
const available = () => rows().filter((t) => !t.sent);
const selected = () => available().filter((t) => t.check.checked);
const kind = (item, preferred) =>
  (preferred === 'audio' && item.audio) || !item.video ? 'audio' : 'video';
const globalQuality = { video: '', audio: '' };

function connection(state, text, canShow = false) {
  $('connection').dataset.state = state;
  $('connection').textContent = text;
  $('connection').disabled = !canShow;
  $('connection').title = canShow ? 'Ouvrir la fenêtre de Kava' : text;
  $('connection').setAttribute(
    'aria-label',
    canShow ? text + ' · Ouvrir Kava' : text
  );
}
async function native(request) {
  try {
    return await chrome.runtime.sendNativeMessage('com.kava.desktop', request);
  } catch {
    return { error: 'host' };
  }
}
function warn(message) {
  $('warning').hidden = !message;
  $('warning').firstElementChild.textContent = message || '';
}
function offline(s, reason) {
  s.online = false;
  connection('offline', 'Hors ligne');
  $('legacy').hidden = true;
  warn(
    reason === 'host'
      ? 'Le connecteur Chrome est introuvable. Relie Kava à Chrome sur ce PC.'
      : reason === 'startup'
        ? 'Kava n’a pas pu démarrer en arrière-plan. Réessaie ou ouvre Kava sur ce PC.'
        : 'Vérifie que ton raccourci lance la version de Kava reliée à Chrome, puis réessaie.'
  );
  controls();
}
async function connect(s, wake = true) {
  if (!s || s.connecting || (sending && s.session)) return;
  s.connecting = true;
  $('retry').disabled = true;
  controls();
  let result = await native({ action: 'ping' });
  if (s !== current) return;
  // Only an explicit action in Chrome can start the app. A focus change
  // after "Quitter Kava" and regular background scans must never relaunch it.
  if (wake && result.error === 'offline') {
    connection('connecting', 'Démarrage…');
    result = await native({ action: 'wake' });
  }
  if (s !== current) return;
  s.connecting = false;
  $('retry').disabled = false;
  if (!result.ok) return offline(s, result.error);
  const session = result.session || 'legacy';
  if (s.session && s.session !== session) {
    // The tickets are kept in memory by the Windows process. Keep the
    // discovered URLs but ask for fresh choices before allowing another send.
    const hadChoices = available().length > 0;
    s.active = 0;
    for (const post of s.posts.values()) {
      if (post.state !== 'working' && !post.tracks.some((t) => !t.sent))
        continue;
      post.tracks = [];
      post.state = 'pending';
      render(post);
    }
    $('receipt').textContent = hadChoices
      ? 'Kava a redémarré. Vérifie ta sélection avant l’envoi.'
      : '';
  }
  s.session = session;
  s.online = true;
  s.instagramCollections = result.instagramCollections;
  s.rates = (result.mp3Bitrates || []).sort((a, b) => b - a);
  $('legacy').hidden = s.rates.length > 0;
  connection('online', 'Kava connecté', result.canShow);
  warn('');
  pump(s);
}

function qualityOptions(select, target, levels, global = false) {
  const signature = target + ':' + levels.join(',');
  if (select.dataset.levels === signature) return;
  select.dataset.levels = signature;
  const automatic = global ? 'Qualité auto' : levels.length ? 'Auto' : 'Source';
  select.replaceChildren(new Option(automatic, ''));
  for (const level of levels) {
    const label = target === 'audio' ? level + ' kb/s' : level + 'p';
    select.add(new Option(label, String(level)));
  }
  select.title =
    target === 'audio'
      ? 'Débit de sortie du MP3'
      : global
        ? 'Résolution souhaitée. Chaque ligne affiche la résolution retenue.'
        : levels.length
          ? 'Résolution de la vidéo'
          : 'La source ne précise pas les résolutions.';
}

function bulkQuality(items) {
  const select = $('quality');
  if (!items.length) {
    select.disabled = true;
    return;
  }
  const audio =
    $('format').value === 'audio' &&
    items.some((t) => t.format.value === 'audio');
  const target =
    !audio && items.some((t) => t.format.value === 'video') ? 'video' : 'audio';
  const levels =
    target === 'audio'
      ? current.rates
      : [
          ...new Set(
            items
              .filter((t) => t.format.value === 'video')
              .flatMap((t) => t.heights)
          )
        ].sort((a, b) => b - a);
  qualityOptions(select, target, levels, true);
  select.dataset.target = target;
  select.value = levels.includes(Number(globalQuality[target]))
    ? globalQuality[target]
    : '';
  select.disabled = sending || !levels.length;
}

function applyQuality(item) {
  const target = item.format.value;
  const levels = target === 'audio' ? current.rates : item.heights;
  const select = item.quality;
  qualityOptions(select, target, levels);
  const wanted = item.preferences[target] ?? globalQuality[target];
  // Apply a group preference to each source, including late scan results.
  // Never leave a choice that isn't offered on the individual ticket.
  select.value =
    wanted && levels.length
      ? String(levels.find((level) => level <= Number(wanted)) ?? levels.at(-1))
      : '';
  select.disabled = item.sent || !levels.length;
  const symbol =
    target === 'audio' ? 'audio-lines' : item.audio ? 'video' : 'volume-x';
  item.format.parentElement
    .querySelector('use')
    .setAttribute('href', 'assets/icons.svg#' + symbol);
}

function controls() {
  const s = current;
  const count = selected().length;
  const remaining = available().length;
  $('all').checked = !!remaining && count === Math.min(remaining, LIMIT);
  $('all').nextElementSibling.textContent =
    remaining > LIMIT ? 'Sélectionner 50' : 'Tout sélectionner';
  $('all').indeterminate = count > 0 && !$('all').checked;
  $('all').disabled = sending || !remaining;
  $('format').disabled = sending || !remaining;
  bulkQuality(available());
  $('download').disabled = sending || s.connecting || !count || !s.online;
  $('download').querySelector('span').textContent = sending
    ? 'Envoi en cours…'
    : 'Télécharger dans Kava';
  const badge = $('download').querySelector('strong');
  badge.hidden = !count;
  badge.textContent = String(count);
  document.querySelector('.all').hidden = document.querySelector(
    '.selection'
  ).hidden = !rows().length;
  $('empty').hidden = !!s.posts.size;
  $('walk').title = s.walk ? 'Arrêter le défilement' : 'Parcourir le fil';
  $('walk').querySelector('span').textContent = s.walk
    ? 'Arrêter'
    : 'Parcourir le fil';
  $('walk')
    .querySelector('use')
    .setAttribute(
      'href',
      'assets/icons.svg#' + (s.walk ? 'square' : 'list-video')
    );
  $('walk').classList.toggle('active', !!s.walk);
  $('walk').hidden = !!s.viewer;
  $('walk').disabled = !s.page || s.stale || s.viewer;
  $('refresh').disabled =
    !s.page || s.walk || s.stale || sending || s.connecting;
  const posts = [...s.posts.values()];
  const collection = s.viewer && posts[0]?.collection;
  const left = posts.filter(
    (p) => p.state === 'pending' || p.state === 'working'
  ).length;
  const manual = posts.filter((p) => p.state === 'manual').length;
  $('manual').hidden = !manual;
  $('manual').textContent = 'Analyser les liens directs (' + manual + ')';
  $('manual').disabled = !s.online;
  if (s.page && !s.stale)
    $('info').textContent = [
      collection
        ? '1 collection'
        : posts.length + ' lien' + (posts.length > 1 ? 's' : ''),
      rows().length +
        (collection ? ' vidéo' : ' média') +
        (rows().length > 1 ? 's' : ''),
      left && s.online ? left + ' en attente' : '',
      s.walk ? 'Défilement…' : '',
      s.posts.size >= 300 ? 'Limite de 300 liens atteinte' : '',
      remaining > LIMIT ? '50 par envoi' : ''
    ]
      .filter(Boolean)
      .join(' · ');
  $('info').classList.toggle('working', Boolean(left && s.online));
}
function element(tag, cls, text) {
  const el = document.createElement(tag);
  el.className = cls;
  if (text) el.textContent = text;
  return el;
}
function duration(seconds) {
  if (!seconds) return '';
  const pad = (n) => String(n).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return (
    (hours ? hours + ':' + pad(minutes) : minutes) + ':' + pad(seconds % 60)
  );
}

// Load visible Instagram images one at a time, leaving two analysis slots free.
// Only an opaque ticket travels back to Kava. Signed CDN URLs stay there.
let previewQueue = Promise.resolve();
const previews = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      previews.unobserve(target);
      previewQueue = previewQueue.then(async () => {
        if (!target.isConnected) return;
        const answer = await native({
          action: 'preview',
          ticket: target.dataset.preview
        });
        if (
          !target.isConnected ||
          !/^data:image\/(?:jpeg|png|webp);base64,/.test(answer?.image)
        )
          return;
        const image = new Image();
        image.alt = '';
        image.decoding = 'async';
        image.onload = () => image.classList.add('loaded');
        image.onerror = () => image.remove();
        image.src = answer.image;
        target.append(image);
      });
    }
  },
  { root: document.querySelector('main') }
);

// Public artwork uses known CDNs without sending the tab's URL.
function showCover(cover, post, item) {
  if (item?.preview) {
    cover.dataset.preview = item.ticket;
    previews.observe(cover);
    return;
  }
  const u = new URL(post.url);
  const id = u.hostname === 'www.youtube.com' && u.searchParams.get('v');
  const urls = [];
  if (id && /^[\w-]{11}$/.test(id))
    urls.push('https://i.ytimg.com/vi/' + id + '/mqdefault.jpg');
  const artwork = [item?.thumbnail, post.covers?.[(item?.part || 1) - 1]];
  for (const value of artwork) {
    if (!value || value.length > 4096) continue;
    try {
      const img = new URL(value);
      if (img.protocol !== 'https:' || img.username || img.password || img.port)
        continue;
      if (
        !/^(?:i\.ytimg\.com|pbs\.twimg\.com|i[12]\.sndcdn\.com|i\.vimeocdn\.com|[\w.-]+\.(?:cdninstagram\.com|fbcdn\.net|tiktokcdn\.com|tiktokcdn-us\.com|dmcdn\.net))$/.test(
          img.hostname
        )
      )
        continue;
      if (!urls.includes(img.href)) urls.push(img.href);
    } catch {
      /* A malformed poster should not block selection. */
    }
  }
  if (!urls.length) return;
  const image = new Image();
  image.alt = '';
  image.loading = 'lazy';
  image.decoding = 'async';
  image.referrerPolicy = 'no-referrer';
  image.crossOrigin = 'anonymous';
  image.onload = () => image.classList.add('loaded');
  image.onerror = () => {
    if (urls.length) image.src = urls.shift();
    else image.remove();
  };
  image.src = urls.shift();
  cover.append(image);
}

function render(post) {
  for (const cover of post.box.querySelectorAll('[data-preview]'))
    previews.unobserve(cover);
  post.box.replaceChildren();
  for (const item of post.tracks.length ? post.tracks : [null]) {
    const row = $('row').content.firstElementChild.cloneNode(true);
    row.dataset.state = post.state;
    row.classList.toggle('story', !!current.viewer && !!item);
    const check = row.querySelector('input');
    check.disabled = !item;
    check.id = 'media-' + (item?.ticket || crypto.randomUUID());
    const title = row.querySelector('.title');
    title.htmlFor = check.id;
    title.textContent = title.title = item?.title || post.label;
    check.setAttribute('aria-label', title.textContent);
    const cover = row.querySelector('.cover');
    cover.htmlFor = check.id;
    showCover(cover, post, item);
    if (item?.duration) {
      const badge = cover.querySelector('.duration');
      badge.hidden = false;
      badge.textContent = duration(item.duration);
    }
    if (item && !item.video)
      cover
        .querySelector('use')
        .setAttribute('href', 'assets/icons.svg#audio-lines');
    const u = new URL(post.url);
    const link = row.querySelector('.source');
    link.textContent = [
      item?.part && !post.collection ? 'Nº ' + item.part : '',
      item?.artist === 'Inconnu' ? '' : item?.artist,
      u.hostname.replace(/^www\./, '')
    ]
      .filter(Boolean)
      .join(' · ');
    link.href = u.href;
    link.title = link.textContent;
    const bottom = row.querySelector('.bottom');
    if (item) {
      item.check = check;
      item.heights ??= [];
      item.preferences = {};
      bottom.append($('choices').content.cloneNode(true));
      item.format = bottom.querySelector('.format');
      item.quality = bottom.querySelector('.quality');
      item.format.setAttribute('aria-label', 'Format de ' + title.textContent);
      item.quality.setAttribute(
        'aria-label',
        'Qualité de ' + title.textContent
      );
      if (item.video)
        item.format.add(new Option(item.audio ? 'Vidéo' : 'Muette', 'video'));
      if (item.audio) item.format.add(new Option('MP3', 'audio'));
      item.format.value = kind(item, $('format').value);
      item.format.disabled = item.format.length === 1;
      applyQuality(item);
      item.format.onchange = () => {
        applyQuality(item);
        controls();
      };
      item.quality.onchange = () => {
        item.preferences[item.format.value] = item.quality.value;
      };
      item.status = element('span', 'status');
      bottom.append(item.status);
      check.onchange = () => {
        if (selected().length > LIMIT) {
          check.checked = false;
          $('receipt').textContent = 'Envoie au maximum 50 titres à la fois.';
        }
        controls();
      };
    } else {
      const issue = instagramIssues[post.state];
      const label =
        issue ||
        {
          pending: 'En attente',
          working: 'Analyse…',
          manual: 'Lien direct',
          error: 'Indisponible ou connexion requise',
          address: 'Adresse non prise en charge'
        }[post.state];
      bottom.append(
        element('span', issue || post.state === 'error' ? 'problem' : '', label)
      );
      if (issue || ['manual', 'error'].includes(post.state)) {
        const retry = element(
          'button',
          'retry',
          post.state === 'manual' ? 'Analyser' : 'Réessayer'
        );
        retry.onclick = () => {
          if (issue && (current.viewer || post.state === 'update')) {
            $('refresh').click();
            return;
          }
          post.state = 'pending';
          render(post);
          pump(current);
        };
        bottom.append(retry);
        if (post.state === 'instagram' && !$('connection').disabled) {
          const open = element('button', 'retry open-kava', 'Ouvrir Kava');
          open.onclick = () => $('connection').click();
          bottom.append(open);
        }
      }
    }
    post.box.append(row);
  }
}
function pump(s) {
  if (current !== s) return;
  for (const post of s.posts.values()) {
    if (!s.online || s.active >= 2) break;
    if (post.state !== 'pending') continue;
    post.state = 'working';
    render(post);
    s.active++;
    void (async () => {
      const session = s.session;
      const answer = await native({ action: 'analyze', url: post.url });
      if (current !== s || session !== s.session) return;
      if (answer.error === 'busy') await wait(1400);
      if (current !== s || session !== s.session) return;
      s.active--;
      if (['offline', 'host'].includes(answer.error)) {
        offline(s, answer.error);
        post.state = 'pending';
      } else if (answer.error === 'busy') post.state = 'pending';
      else if (answer.items?.length) {
        post.tracks = answer.items;
        post.state = 'ready';
      } else if (
        post.collection &&
        !s.instagramCollections &&
        answer.error === 'address'
      ) {
        post.state = 'update';
      } else if (
        answer.error === 'instagram' ||
        answer.error === 'instagram-empty'
      ) {
        post.state = answer.error;
      } else post.state = answer.error === 'address' ? 'address' : 'error';
      render(post);
      pump(s);
    })();
  }
  controls();
}
async function scan(s, move = false, refresh = false) {
  try {
    const [tab] = await chrome.tabs.query({ windowId: win.id, active: true });
    if (tab?.id !== s.tabId || s !== current) throw Error();
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: s.tabId },
      func: inspectPage,
      args: [s.page, move]
    });
    if (s !== current) return;
    // Instagram changes stories without a new document. Only an explicit
    // refresh in the same tab and origin can switch the active collection.
    if (refresh && result?.navigated && result.instagram) {
      start({ tabId: s.tabId, activation: crypto.randomUUID() });
      return;
    }
    if (!result?.page || result.navigated) throw Error();
    s.page = result.page;
    s.viewer = result.viewer;
    $('page').textContent = result.title || new URL(s.page).hostname;
    $('page').title = $('page').textContent;
    $('empty').querySelector('span').textContent =
      'Aucun média repéré. Fais défiler le fil ou charge la vidéo, puis actualise.';
    for (const entry of result.items) {
      const prior = s.posts.get(entry.key);
      if (prior) {
        if (refresh && instagramIssues[prior.state]) prior.state = 'pending';
        if (!prior.covers?.length && entry.covers?.length) {
          prior.covers = entry.covers;
          for (const [index, cover] of prior.box
            .querySelectorAll('.cover')
            .entries()) {
            if (!cover.querySelector('img'))
              showCover(cover, prior, prior.tracks[index]);
          }
        }
        continue;
      }
      if (s.posts.size >= 300) continue;
      const post = {
        ...entry,
        tracks: [],
        box: element('div', 'post'),
        state: entry.auto ? 'pending' : 'manual'
      };
      s.posts.set(entry.key, post);
      $('list').append(post.box);
      render(post);
    }
    pump(s);
    return result;
  } catch {
    if (s !== current) return;
    s.stale = true;
    $('page').textContent = 'Clique sur Kava dans l’onglet à analyser.';
    $('info').textContent = 'La page a changé ou Chrome en limite l’accès.';
    controls();
  }
}
async function walk(s) {
  if (s.walk) {
    s.walk = null;
    controls();
    return;
  }
  const run = (s.walk = {});
  controls();
  const start = await scan(s);
  if (!start || s.walk !== run) {
    if (s.walk === run) {
      s.walk = null;
      controls();
    }
    return;
  }
  const scroll = (pos) =>
    chrome.scripting
      .executeScript({
        target: { tabId: s.tabId },
        func: (url, y) => {
          if (location.href === url)
            window.scrollTo({ top: y, behavior: 'instant' });
        },
        args: [s.page, pos]
      })
      .catch(() => {});
  if (start.thread && start.top > 0) {
    await scroll(0);
    await wait(700);
  }
  let bottom = 0;
  for (
    let i = 0;
    i < 100 && s === current && s.walk === run && s.posts.size < 300;
    i++
  ) {
    const result = await scan(s, true);
    if (!result) break;
    bottom = result.bottom ? bottom + 1 : 0;
    if (bottom >= 4) break;
    await wait(result.bottom ? 1000 : 720);
  }
  if (s === current && s.walk === run) {
    s.walk = null;
    if (!s.stale) await scroll(start.top);
    controls();
  }
}
function start(activation) {
  if (!activation || activation.activation === current?.activation) return;
  previews.disconnect();
  void chrome.storage.session.remove(key);
  const s = (current = {
    ...activation,
    posts: new Map(),
    active: 0,
    rates: [],
    online: false,
    page: null,
    walk: null,
    stale: false
  });
  $('list').replaceChildren();
  $('receipt').textContent = '';
  $('info').textContent = 'Recherche dans cet onglet…';
  $('legacy').hidden = true;
  $('retry').disabled = false;
  connection('connecting', 'Connexion…');
  warn('');
  controls();
  void scan(s);
  void connect(s);
}
$('all').onchange = () => {
  const all = $('all').checked;
  available().forEach((t, i) => (t.check.checked = all && i < LIMIT));
  controls();
};
$('format').onchange = () => {
  for (const t of available()) {
    t.format.value = kind(t, $('format').value);
    applyQuality(t);
  }
  controls();
};
$('quality').onchange = () => {
  const target = $('quality').dataset.target;
  globalQuality[target] = $('quality').value;
  for (const t of available()) {
    if (t.format.value !== target) continue;
    delete t.preferences[target];
    applyQuality(t);
  }
  controls();
};
$('walk').onclick = () => walk(current);
$('refresh').onclick = async () => {
  const s = current;
  await connect(s);
  if (s === current) void scan(s, false, true);
};
$('retry').onclick = () => connect(current);
$('connection').onclick = async () => {
  const s = current;
  const result = await native({ action: 'show' });
  if (s !== current) return;
  if (result.error) offline(s, result.error);
  else if (!result.ok)
    warn(
      'Impossible d’ouvrir la fenêtre. Réessaie depuis l’icône de Kava près de l’horloge.'
    );
  else warn('');
};
window.addEventListener('focus', () => {
  if (
    current &&
    (!current.online || current.session === 'legacy') &&
    !current.stale
  )
    void connect(current, false);
});
$('manual').onclick = () => {
  for (const post of current.posts.values())
    if (post.state === 'manual') post.state = 'pending';
  pump(current);
};
$('download').onclick = async () => {
  const s = current;
  const selection = selected();
  if (!s.online || sending || !selection.length || selection.length > LIMIT)
    return;
  sending = true;
  controls();
  for (const t of selection)
    t.check.disabled = t.format.disabled = t.quality.disabled = true;
  const answer = await native({
    action: 'queue',
    items: selection.map((t) => ({
      ticket: t.ticket,
      target: t.format.value,
      ...(t.quality.value ? { quality: Number(t.quality.value) } : {})
    }))
  });
  sending = false;
  if (s !== current) {
    controls();
    return;
  }
  if (['offline', 'host'].includes(answer.error)) offline(s, answer.error);
  let queued = 0,
    duplicates = 0;
  selection.forEach((t, i) => {
    const result = answer.results?.[i];
    if (result === 'queued' || result === 'duplicate') {
      t.sent = true;
      t.check.checked = false;
      t.status.textContent =
        result === 'queued' ? 'Dans la file' : 'Déjà dans Kava';
      if (result === 'queued') queued++;
      else duplicates++;
    } else {
      t.check.disabled = false;
      t.format.disabled = t.format.length === 1;
      t.quality.disabled = t.quality.length === 1;
      t.status.textContent =
        result === 'expired'
          ? 'Relance l’analyse via l’icône'
          : result === 'format'
            ? 'Qualité indisponible'
            : 'Envoi à vérifier';
    }
  });
  const failed = selection.length - queued - duplicates;
  $('receipt').textContent = [
    queued + ' en file',
    duplicates ? duplicates + ' déjà présents' : '',
    failed ? failed + ' à vérifier dans Kava' : ''
  ]
    .filter(Boolean)
    .join(' · ');
  controls();
};
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[key]) start(changes[key].newValue);
});
start((await chrome.storage.session.get(key))[key]);
