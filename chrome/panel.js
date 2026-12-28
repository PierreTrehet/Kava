import { inspectPage } from './detect.js';
import { observeTab } from './observation.js';
import {
  LIMIT,
  chooseQuality,
  estimate,
  matchFilter,
  problems,
  summarize
} from './selection.js';
import { configurePanel } from './options.js';
import { followBatches } from './tracking.js';

const $ = (id) => document.getElementById(id);
const languages = new Intl.DisplayNames(['fr'], {
  type: 'language',
  languageDisplay: 'standard',
  fallback: 'none'
});

function audioLanguage(code) {
  // Keep the exact source value for selection. yt-dlp can return non-BCP 47 tags.
  try {
    const name = languages.of(code);
    if (name)
      return (
        name.charAt(0).toLocaleUpperCase('fr') +
        name.slice(1) +
        ' (' +
        code +
        ')'
      );
  } catch {
    // A custom label is still usable by the extractor.
  }
  return code;
}
const win = await chrome.windows.getCurrent();
// The detached view owns no scan or history. Both belong to the window
// where the user clicked Kava, even while this view has keyboard focus.
const source =
  Number(new URL(location.href).searchParams.get('source')) || win.id;
const key = 'scan-' + source;
if (source === win.id) {
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (
      sender.id === chrome.runtime.id &&
      message?.kind === 'kava-panel-visible' &&
      message.windowId === win.id &&
      !document.hidden
    )
      respond(true);
  });
} else {
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (tabId === current?.tabId) window.close();
  });
}
const version = chrome.runtime.getManifest().version;
const tracking = followBatches({
  key: 'receipts-' + source,
  native,
  current: () => current
});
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
// A local transfer protects only the submitted audio/video target. Saving a
// reference and offering it to a phone are separate, explicit actions.
const locked = (item) =>
  queueMode() && !item.another && item.queued?.has(item.format.value);
const available = () => rows().filter((t) => !locked(t));
const selected = () => available().filter((t) => t.check.checked);
const visible = () => available().filter((t) => !t.row.hidden);
const kind = (item, preferred) =>
  (preferred === 'audio' && item.audio) || !item.video ? 'audio' : 'video';
const globalQuality = { video: '', audio: '' };
const queueMode = () => !current.modern || $('intent').value === 'queue';
const busy = () => sending || !current.online || current.stale;
function announce(id, message) {
  const status = $(id);
  if (status.textContent !== message) status.textContent = message;
}
const show = (message, id = '') => {
  $('receipt').textContent = message;
  $('receipt').dataset.batch = id;
};
const issue = (step, error) => {
  current.last = { step, error };
  return Object.hasOwn(problems, error) ? problems[error] : problems.unknown;
};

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
    if (
      request.action === 'queue' ||
      request.action === 'mobile' ||
      (request.action === 'savepage' && request.mobile)
    )
      return (
        (await chrome.runtime.sendMessage({
          kind: 'kava-transfer',
          windowId: source,
          request
        })) || { error: 'host' }
      );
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
  s.last = { step: 'connect', error: reason };
  tracking.stop();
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
  if (result.protocol === 2) {
    const hello = await native({ action: 'hello', version });
    if (s !== current) return;
    result.modern = hello.compatible === true && result.panel === version;
  }
  s.connecting = false;
  $('retry').disabled = false;
  if (!result.ok) return offline(s, result.error);
  const session = result.session || 'legacy';
  if (s.session && (s.session !== session || s.modern !== !!result.modern)) {
    // The tickets are kept in memory by the Windows process. Keep the
    // discovered URLs but ask for fresh choices before allowing another send.
    const hadChoices = rows().length > 0;
    s.profile = null;
    s.destination = {};
    s.destLabels = {};
    globalQuality.audio = globalQuality.video = '';
    $('format').value = 'auto';
    s.active = 0;
    for (const post of s.posts.values()) {
      if (post.state !== 'working' && !post.tracks.length) continue;
      delete post.savedChoices;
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
  s.modern = !!result.modern;
  s.qualityDetails = !!result.qualityDetails;
  s.desktop = result.version;
  $('compat').hidden = s.modern;
  $('compat').textContent = s.modern
    ? ''
    : 'Mode limité · Mets à jour Kava sur le PC puis recharge son extension.';
  if (!s.modern) {
    $('intent').value = 'queue';
    document.body.classList.remove('links');
  }
  if (s.modern) void tracking.resume();
  if (s.last?.step === 'connect') s.last = null;
  s.instagramCollections = result.instagramCollections;
  s.rates = (result.mp3Bitrates || []).sort((a, b) => b - a);
  $('legacy').hidden = s.rates.length > 0;
  connection('online', 'Kava connecté', result.canShow);
  warn('');
  pump(s);
}

// Tell Réglages which panel is open. Never wake a stopped PC from a timer.
setInterval(async () => {
  const s = current;
  if (
    !s?.modern ||
    !s.online ||
    s.stale ||
    s.connecting ||
    sending ||
    document.hidden
  )
    return;
  const result = await native({ action: 'hello', version });
  if (current === s && !s.stale && !result.ok) offline(s, result.error);
}, 60000);

function qualityOptions(
  select,
  target,
  levels,
  global = false,
  missing = false
) {
  const signature =
    target + ':' + levels.join(',') + (missing ? ':missing' : '');
  if (select.dataset.levels === signature) return;
  select.dataset.levels = signature;
  const automatic = global ? 'Qualité auto' : levels.length ? 'Auto' : 'Source';
  select.replaceChildren(new Option(automatic, ''));
  // Distinguish a blocked preset from an explicit choice of Auto/Source,
  // even when the page does not advertise any numbered resolutions.
  if (missing) {
    const prompt = new Option('Choisir', '');
    prompt.disabled = true;
    select.prepend(prompt);
  }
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
  let levels =
    target === 'audio'
      ? items.some(
          (t) => t.format.value === 'audio' && (!t.output || t.output === 'mp3')
        )
        ? current.rates
        : []
      : [
          ...new Set(
            items
              .filter((t) => t.format.value === 'video')
              .flatMap((t) => t.heights)
          )
        ].sort((a, b) => b - a);
  if (
    current.modern &&
    target === 'video' &&
    globalQuality.video &&
    !levels.includes(Number(globalQuality.video))
  ) {
    levels = [...levels, Number(globalQuality.video)].sort((a, b) => b - a);
  }
  qualityOptions(select, target, levels, true);
  select.dataset.target = target;
  select.value = levels.includes(Number(globalQuality[target]))
    ? globalQuality[target]
    : '';
  select.disabled = sending || !levels.length;
}

function size(bytes) {
  if (!bytes) return 'Taille inconnue';
  const useGB = bytes >= 1e9;
  return (
    (bytes / (useGB ? 1e9 : 1e6)).toLocaleString('fr', {
      maximumFractionDigits: 1
    }) + (useGB ? ' Go' : ' Mo')
  );
}

function audioLabel(format, bulk = false) {
  return format === 'original'
    ? 'Audio d’origine'
    : (bulk ? 'Audio ' : '') + (format || 'mp3').toUpperCase();
}

function applyQuality(item) {
  const target = item.format.value;
  const submitted = locked(item);
  if (submitted) {
    item.check.checked = false;
    item.status.textContent = item.queued.get(target);
  }
  item.check.disabled = submitted;
  item.format.disabled =
    item.format.length === 1 || (submitted && !current.modern);
  if (item.language) item.language.disabled = submitted;
  const profile = item.profile;
  const output = profile?.kind === target ? profile.format : undefined;
  const compatible =
    (!profile || profile.kind === target || item.manualFormat) &&
    (output !== 'original' || item.originalAudio) &&
    !(
      current.viewer &&
      target === 'video' &&
      profile?.kind === 'video' &&
      profile.format !== 'mp4'
    );
  const audio = target === 'audio';
  const levels = audio
    ? !output || output === 'mp3'
      ? current.rates
      : []
    : item.heights;
  const select = item.quality;
  const wanted =
    audio && output && output !== 'mp3' ? '' : item.preferences[target];
  const result = chooseQuality(levels, wanted, item.fallback);
  const missing = current.modern && compatible && result.reason === 'strict';
  qualityOptions(select, target, levels, false, missing);
  select.value = result.source ? String(result.source) : '';
  select.disabled = submitted || (!levels.length && !missing);
  item.output = output;
  item.reason = compatible ? result.reason : 'incompatible';
  item.bytes = estimate(item, target, result.source, output);
  if (item.language) item.language.hidden = audio || !queueMode();
  const symbol = audio ? 'audio-lines' : item.audio ? 'video' : 'volume-x';
  item.format.parentElement
    .querySelector('use')
    .setAttribute('href', 'assets/icons.svg#' + symbol);
  if (!current.modern) return;
  item.format
    .querySelector('option[value=audio]')
    ?.replaceChildren(
      audioLabel(profile?.kind === 'audio' ? profile.format : 'mp3')
    );
  const label = (level) => level + (audio ? ' kb/s' : 'p');
  const source = result.source ?? (levels.length === 1 ? levels[0] : null);
  const quality = !compatible
    ? 'Profil incompatible · change de profil'
    : result.reason === 'strict'
      ? 'Cible ' + label(wanted) + ' indisponible · choisis une qualité'
      : wanted
        ? 'Cible ' +
          label(wanted) +
          ' · ' +
          (source
            ? (audio ? 'sortie ' : 'source ') + label(source)
            : 'à vérifier')
        : audio && output && output !== 'mp3'
          ? audioLabel(output)
          : source
            ? (audio ? 'Sortie ' : 'Source ') + label(source)
            : 'À vérifier';
  const audioInfo = item.unknownAudio
    ? 'Son à vérifier'
    : !item.audio
      ? 'Sans son'
      : '';
  const stream =
    { hls: 'HLS', dash: 'DASH', direct: 'Fichier direct' }[item.stream] || '';
  item.choice.textContent = [
    item.manual ? 'Manuel' : '',
    quality,
    result.reason === 'higher' ? 'cible dépassée' : '',
    audioInfo,
    stream,
    size(item.bytes)
  ]
    .filter(Boolean)
    .join(' · ');
  item.choice.classList.toggle(
    'problem',
    !['auto', 'exact'].includes(item.reason) || !item.audio
  );
  // The recap returns keyboard focus here. "Auto" alone does not tell
  // assistive technology why the requested resolution blocks submission.
  if (queueMode()) select.setAttribute('aria-describedby', item.choice.id);
  else select.removeAttribute('aria-describedby');
  if (queueMode() && missing) select.setAttribute('aria-invalid', 'true');
  else select.removeAttribute('aria-invalid');
  showExisting(item);
}

function filterRows(s) {
  const criteria = {
    scope: s.modern && s.thread ? $('scope').value : 'all',
    currentPost: s.currentPost,
    currentAuthor: s.currentAuthor,
    filter: $('filter').value,
    text: $('search').value
  };
  let matches = 0;
  for (const post of s.posts.values()) {
    function set(row, item) {
      if (item) item.checked = item.check.checked;
      row.hidden = !matchFilter(post, item, criteria);
      if (!row.hidden) matches++;
    }
    if (post.tracks.length) for (const item of post.tracks) set(item.row, item);
    else set(post.box.firstElementChild, null);
  }
  $('none').hidden = !s.posts.size || matches > 0;
}

function summarizeChoices(s, picks) {
  const details = summarize(
    picks.map((t) => ({
      reason: t.reason,
      bytes: t.bytes,
      target: t.format.value,
      format: t.output,
      source: t.quality.value,
      hidden: t.row.hidden,
      manual: t.manual,
      language: t.language?.value
    }))
  );
  const { count, hidden, blocked, exceptions, unknown, bytes } = details;
  const report = [
    count +
      ' sélectionné' +
      (count > 1 ? 's' : '') +
      (hidden ? ' dont ' + hidden + ' masqué' + (hidden > 1 ? 's' : '') : '')
  ];
  const selection = report[0];
  if (s.modern && count && queueMode()) {
    report.push(
      bytes
        ? '≈ ' +
            size(bytes) +
            (unknown
              ? ' + ' +
                unknown +
                ' taille' +
                (unknown > 1 ? 's' : '') +
                ' inconnue' +
                (unknown > 1 ? 's' : '')
              : '')
        : 'Taille inconnue'
    );
    if (details.mixed) report.push('Qualités mixtes');
    if (exceptions)
      report.push(exceptions + ' exception' + (exceptions > 1 ? 's' : ''));
    if (blocked) report.push(blocked + ' à corriger');
    const copies = picks.filter(
      (t) => t.copies?.[t.format.value] && !t.another
    ).length;
    if (copies) report.push(copies + ' déjà présent' + (copies > 1 ? 's' : ''));
  }
  const message = count ? report.join(' · ') : '';
  $('recap-open').hidden = !s.modern || !count;
  $('count').textContent = message;
  // Keep a live region mounted even when the last choice disappears and
  // the recap button is hidden. File-size and progress changes stay silent.
  announce(
    'selection-status',
    count
      ? selection +
          (queueMode() && blocked ? ' · ' + blocked + ' à corriger' : '')
      : 'Aucun média sélectionné'
  );
  $('count').classList.toggle('blocked', !!blocked);
  const folders = [];
  if (s.modern) {
    if ($('intent').value === 'mobile')
      folders.push(
        'Liens sur le PC. Sur le téléphone, choisis les liens ou les copies disponibles.'
      );
    else {
      if (s.destLabels.playlist)
        folders.push('Playlist ' + s.destLabels.playlist);
      if (!queueMode()) folders.push('Liens uniquement · aucun téléchargement');
      else {
        const kinds = new Set(picks.map((t) => t.format.value));
        for (const target of kinds) {
          if (kinds.size > 1 || s.destLabels[target]) {
            folders.push(
              (target === 'video' ? 'Vidéo' : 'Audio') +
                ' → ' +
                (s.destLabels[target] || 'Dossier par défaut')
            );
          }
        }
      }
    }
  }
  $('destination').textContent = folders.join(' · ');
  return details;
}

function controls() {
  const s = current;
  if (!s) return;
  filterRows(s);
  const all = rows();
  const picks = all.filter((t) => !locked(t) && t.check.checked);
  const shown = all.filter((t) => !locked(t) && !t.row.hidden);
  const selectedHere = shown.filter((t) => t.check.checked).length;
  const { count, hidden, blocked } = summarizeChoices(s, picks);
  const limit = Math.max(0, LIMIT - hidden);
  const remaining = shown.length;
  $('all').checked =
    !!selectedHere && selectedHere === Math.min(remaining, limit);
  $('all').nextElementSibling.textContent = s.modern
    ? 'Sélectionner les visibles' +
      (remaining > limit ? ' (' + limit + ')' : '')
    : remaining > LIMIT
      ? 'Sélectionner 50'
      : 'Tout sélectionner';
  $('all').indeterminate = selectedHere > 0 && !$('all').checked;
  $('all').disabled = sending || !remaining || !limit;
  $('format').disabled = sending || !remaining;
  $('format').querySelector('option[value=audio]').textContent = audioLabel(
    s.profile?.kind === 'audio' ? s.profile.format : 'mp3',
    true
  );
  bulkQuality(shown);
  const limited = !s.modern || busy() || s.connecting;
  const pageOnly = s.modern && s.generic && all.length === 0;
  $('actions').hidden = !s.modern || pageOnly;
  $('destination').hidden = $('download').hidden = pageOnly;
  $('intent').disabled = limited;
  $('destinations').disabled = limited;
  $('destinations').hidden = $('intent').value === 'mobile';
  $('destinations').textContent = queueMode()
    ? s.profile?.name || 'Destination'
    : 'Playlist';
  $('download').disabled =
    busy() ||
    s.connecting ||
    !count ||
    count > LIMIT ||
    !!(s.modern && queueMode() && blocked);
  $('download').querySelector('span').textContent = sending
    ? 'Envoi en cours…'
    : 'Envoyer dans Kava';
  const icon = queueMode()
    ? 'download'
    : $('intent').value === 'save'
      ? 'bookmark'
      : 'smartphone';
  const glyph = $('download').querySelector('use');
  const path = 'assets/icons.svg#' + icon;
  if (glyph.getAttribute('href') !== path) glyph.setAttribute('href', path);
  $('download').title = $('intent').selectedOptions[0].textContent;
  const badge = $('download').querySelector('strong');
  badge.hidden = !count;
  badge.textContent = String(count);
  document.querySelector('.all').hidden = document.querySelector(
    '.selection'
  ).hidden = !all.length;
  document.querySelector('.filters').hidden =
    !s.modern ||
    (!s.thread &&
      s.posts.size < 2 &&
      all.length < 2 &&
      !$('search').value &&
      $('filter').value === 'all');
  $('scope').hidden = !s.thread;
  $('origin').textContent = s.thread
    ? [
        s.currentAuthor ? '@' + s.currentAuthor : 'Auteur incertain',
        s.collapsed ? 'Réponse repliée · déplie-la sur X puis actualise.' : ''
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  $('empty').hidden = !!s.posts.size;
  const explore = s.generic ? 'Parcourir la page' : 'Parcourir le fil';
  $('walk').title = s.walk ? 'Arrêter le défilement' : explore;
  $('walk').setAttribute('aria-label', $('walk').title);
  $('walk').querySelector('span').textContent = s.walk ? 'Arrêter' : explore;
  $('walk')
    .querySelector('use')
    .setAttribute(
      'href',
      'assets/icons.svg#' + (s.walk ? 'square' : 'list-video')
    );
  $('walk').classList.toggle('active', !!s.walk);
  $('walk').hidden = !!s.viewer || !!s.imported;
  $('walk').disabled = !s.page || s.stale || s.viewer;
  $('refresh').disabled =
    !s.page || s.walk || (s.stale && !s.viewer) || sending || s.connecting;
  $('analyze-page').disabled = !s.stablePage || busy();
  $('save-page').hidden = $('mobile-page').hidden = !s.modern;
  $('save-page').disabled = !s.stablePage || limited || s.savingPage;
  $('mobile-page').disabled =
    $('save-page').disabled || !s.stablePage?.startsWith('https://');
  $('mobile-page').title = s.stablePage?.startsWith('https://')
    ? 'Le téléphone associé choisit de recevoir la page et, si disponible, la copie du PC.'
    : 'Seule une page HTTPS publique et stable peut être proposée au téléphone.';
  $('save-page').title = $('analyze-page').title = s.stablePage
    ? ''
    : 'La page ne possède pas d’adresse durable.';
  const posts = [...s.posts.values()];
  const collection = s.viewer && posts[0]?.collection;
  const left = posts.filter(
    (p) => p.state === 'pending' || p.state === 'working'
  ).length;
  const manual = posts.filter(
    (p) => p.state === 'manual' && !p.box.firstElementChild.hidden
  ).length;
  $('manual').hidden = !manual;
  $('manual').textContent = 'Analyser les liens directs (' + manual + ')';
  $('manual').disabled = busy();
  $('group-panel').hidden = !s.imported;
  if (s.imported) {
    const { index, groups, failures, issues } = s.imported;
    $('group').textContent =
      'Groupe ' +
      (index + 1) +
      ' sur ' +
      groups.length +
      ' · ' +
      groups[index].length +
      ' liens · ' +
      (failures.size + issues.length) +
      ' à corriger';
    $('next').disabled =
      busy() || !!left || !!count || index + 1 >= groups.length;
    $('back').disabled = sending;
  }
  if (s.page && !s.stale)
    announce(
      'info',
      [
        collection
          ? '1 collection'
          : posts.length + ' lien' + (posts.length > 1 ? 's' : ''),
        all.length
          ? all.length +
            (collection ? ' vidéo' : ' média') +
            (all.length > 1 ? 's' : '')
          : '',
        manual ? manual + ' à analyser' : '',
        left && s.online ? left + ' en attente' : '',
        s.walk ? 'Défilement…' : '',
        s.posts.size >= 300 ? 'Limite de 300 liens atteinte' : '',
        remaining > LIMIT ? '50 par envoi' : ''
      ]
        .filter(Boolean)
        .join(' · ')
    );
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

function provenance(post) {
  if (post.post) {
    return [
      post.focused ? 'Clic droit' : '',
      'Publication ' + post.post,
      post.author ? '@' + post.author : 'Auteur incertain',
      post.suggestion ? 'Suggestion de X' : ''
    ]
      .filter(Boolean)
      .join(' · ');
  }
  return [
    post.line ? 'Ligne ' + post.line : '',
    post.focused ? 'Clic droit' : '',
    post.player
      ? (post.kind === 'audio' ? 'Audio ' : 'Vidéo ') +
        [post.player, ...(post.alsoAt || [])].join(' / ')
      : '',
    post.alternative
      ? 'Source ' + post.alternative + ' sur ' + post.alternatives
      : '',
    post.active && post.current
      ? 'En lecture'
      : post.current
        ? 'Source active'
        : post.active
          ? 'Lecteur actif'
          : '',
    post.temporary ? 'Adresse temporaire · recherche via la page' : '',
    post.frame ? 'Lecteur sur ' + new URL(post.frame).hostname : '',
    post.suggestion
      ? 'Suggestion · ' +
        (post.via === 'metadata' ? 'métadonnées' : 'lien externe')
      : '',
    post.via === 'resource' ? 'Pendant la lecture' : '',
    post.via === 'page' ? 'Page de l’onglet' : '',
    (post.stream === 'direct' &&
      new URL(post.url).pathname
        .match(/\.([a-z0-9]{2,5})$/i)?.[1]
        ?.toUpperCase()) ||
      { hls: 'HLS', dash: 'DASH', direct: 'Fichier direct' }[post.stream]
  ]
    .filter(Boolean)
    .join(' · ');
}

function showExisting(item) {
  const copy = !!item.copies?.[item.format.value];
  item.copyBox.hidden = !copy;
  item.anotherButton.hidden = !queueMode();
  item.anotherButton.textContent = item.another
    ? 'Annuler l’autre version'
    : 'Autre version';
  item.anotherButton.setAttribute(
    'aria-label',
    item.anotherButton.textContent + ' · ' + item.label
  );
  item.anotherButton.setAttribute('aria-pressed', String(!!item.another));
}
function copyActions(item, row) {
  const box = (item.copyBox = element('div', 'copy-actions'));
  const play = element('button', 'play-copy', 'Lire ma copie');
  const classify = element('button', 'classify', 'Classer la copie');
  for (const action of [play, classify])
    action.setAttribute('aria-label', action.textContent + ' · ' + item.label);
  const another = (item.anotherButton = element('button', 'another'));
  box.append(play, classify, another);
  row.append(box);
  async function actOnCopy(action) {
    if (busy()) return;
    const playlist = current.destination.playlist;
    if (action === 'classify' && !playlist) {
      $('destinations').click();
      $('playlist').focus();
      item.status.textContent =
        'Choisis une playlist puis confirme « Classer la copie ».';
      return;
    }
    const answer = await native({
      action,
      ticket: item.ticket,
      target: item.format.value,
      ...(action === 'classify' ? { playlist } : {})
    });
    if (!row.isConnected) return;
    item.status.textContent = answer.ok
      ? action === 'classify'
        ? 'Copie classée dans ' + current.destLabels.playlist
        : 'Ouverte dans Kava'
      : issue('save', answer.error);
  }
  play.onclick = () => actOnCopy('play');
  classify.onclick = () => actOnCopy('classify');
  another.onclick = () => {
    if (busy() || !queueMode() || !item.copies?.[item.format.value]) return;
    if (!item.check.checked && selected().length >= LIMIT) {
      show('Envoie au maximum 50 titres à la fois.');
      return;
    }
    item.another = !item.another;
    item.check.checked = item.another;
    applyQuality(item);
    controls();
  };
}

// A single short, muted clip, requested only by pressing the button.
// Removing the node releases its in-memory data URL and restores the scroll.
let closeClip;
function audition(item, row) {
  if (!item.video) return;
  const button = element('button', 'retry audition', 'Aperçu muet');
  button.setAttribute('aria-label', 'Aperçu muet de ' + item.label);
  item.bottom.append(button);
  button.onclick = async () => {
    if (busy()) return;
    if (item.videoElement) {
      closeClip?.();
      return;
    }
    closeClip?.();
    const main = document.querySelector('main');
    const top = main.scrollTop;
    button.disabled = true;
    button.textContent = 'Chargement…';
    const clip = element('video', 'clip');
    const stop = () => {
      clip.onerror = null;
      clip.pause();
      clip.removeAttribute('src');
      clip.load();
      clip.remove();
      item.videoElement = null;
      button.disabled = false;
      button.textContent = 'Aperçu muet';
      button.setAttribute('aria-label', 'Aperçu muet de ' + item.label);
      button.setAttribute('aria-pressed', 'false');
      if (row.isConnected) main.scrollTop = top;
      closeClip = null;
    };
    closeClip = stop;
    const answer = await native({ action: 'audition', ticket: item.ticket });
    if (closeClip !== stop || !row.isConnected) return;
    const unavailable = () => {
      item.status.textContent =
        'Aperçu indisponible · la sélection reste possible.';
      current.last = { step: 'preview', error: answer.error || 'unavailable' };
      clip.onerror = null;
      stop();
    };
    if (!/^data:video\/webm;base64,/.test(answer.clip)) return unavailable();
    item.videoElement = clip;
    clip.controls = true;
    clip.playsInline = true;
    clip.muted = true;
    clip.disablePictureInPicture = true;
    clip.setAttribute('controlslist', 'nodownload noremoteplayback');
    clip.setAttribute('aria-label', 'Aperçu muet de ' + item.label);
    clip.onerror = unavailable;
    clip.src = answer.clip;
    row.append(clip);
    button.textContent = 'Fermer l’aperçu';
    button.setAttribute('aria-label', 'Fermer l’aperçu de ' + item.label);
    button.setAttribute('aria-pressed', 'true');
    button.disabled = false;
    void clip.play().catch(() => {});
  };
}

function remember(post) {
  if (!post.tracks.length) return;
  post.savedChoices = new Map(
    post.tracks
      .filter((item) => item.identity)
      .map((item) => [
        item.identity,
        {
          target: item.format.value,
          checked: item.check.checked,
          preferences: item.preferences,
          manual: item.manual,
          manualFormat: item.manualFormat,
          language: item.language?.value,
          profile: item.profile,
          fallback: item.fallback,
          queued: item.queued,
          saved: item.saved,
          status: item.status.textContent
        }
      ])
  );
  post.tracks = [];
}

function freshItem(post, item, row, bottom, title, check) {
  const previous = post.savedChoices?.get(item.identity);
  item.check = check;
  item.row = row;
  item.bottom = bottom;
  item.heights ??= [];
  item.preferences = { ...globalQuality, ...previous?.preferences };
  item.manual = previous?.manual;
  item.manualFormat = previous?.manualFormat;
  item.profile = previous?.profile || current.profile;
  item.fallback = previous?.fallback || current.fallback;
  item.queued = previous?.queued || new Map();
  item.saved = previous?.saved;
  bottom.append($('choices').content.cloneNode(true));
  item.format = bottom.querySelector('.format');
  item.quality = bottom.querySelector('.quality');
  item.label = title.textContent + (item.part ? ' · Nº ' + item.part : '');
  item.format.setAttribute('aria-label', 'Format de ' + item.label);
  item.quality.setAttribute('aria-label', 'Qualité de ' + item.label);
  if (item.video)
    item.format.add(new Option(item.audio ? 'Vidéo' : 'Muette', 'video'));
  if (item.audio) item.format.add(new Option('MP3', 'audio'));
  item.format.value = kind(item, previous?.target || $('format').value);
  item.status = element('span', 'status', previous?.status);
  if (current.modern) {
    if (item.languages?.length && item.video && item.audio) {
      const select = (item.language = element('select', 'language'));
      select.setAttribute(
        'aria-label',
        'Langue de la piste audio de ' + item.label
      );
      select.add(new Option('Langue auto', ''));
      for (const lang of item.languages)
        select.add(new Option(audioLanguage(lang), lang));
      if (item.languages.includes(previous?.language))
        select.value = previous.language;
      select.onchange = () => {
        item.manual = true;
        applyQuality(item);
        controls();
      };
      bottom.append(select);
    }
    audition(item, row);
    item.choice = element('span', 'choice');
    item.choice.id = 'choice-' + check.id;
    row.append(item.choice);
    copyActions(item, row);
  }
  applyQuality(item);
  item.format.onchange = () => {
    item.manual = true;
    item.manualFormat = true;
    item.another = false;
    if (item.queued.size || item.saved) item.status.textContent = '';
    applyQuality(item);
    controls();
  };
  item.quality.onchange = () => {
    item.manual = true;
    item.preferences[item.format.value] = item.quality.value;
    applyQuality(item);
    controls();
    // Confirming an unnumbered source disables its now single-option menu.
    // Keep the keyboard on this title instead of dropping focus on the page.
    if (item.quality.disabled) check.focus();
  };
  bottom.append(item.status);
  check.checked =
    !locked(item) &&
    !!(
      previous?.checked ||
      (current.imported && !post.savedChoices && selectedForReview() < LIMIT)
    );
  check.onchange = () => {
    if (selected().length > LIMIT) {
      check.checked = false;
      show('Envoie au maximum 50 titres à la fois.');
    }
    controls();
  };
}

function selectedForReview() {
  return rows().filter((t) => t.check?.checked).length;
}
function describeRow(row, post, item, via) {
  const title = row.querySelector('.title');
  const prior = row.querySelector('.via');
  if (via && prior) prior.textContent = via;
  else if (via) title.before(element('span', 'via', via));
  else prior?.remove();
  title.textContent = title.title = item?.title || post.label;
  row
    .querySelector('input')
    .setAttribute(
      'aria-label',
      [via, title.textContent, item?.part ? 'Nº ' + item.part : '']
        .filter(Boolean)
        .join(' · ')
    );
}
function render(post) {
  for (const cover of post.box.querySelectorAll('[data-preview]'))
    previews.unobserve(cover);
  post.box.replaceChildren();
  const via = provenance(post);
  const selectedBefore = post.savedChoices
    ? [...post.savedChoices.values()].filter((c) => c.checked).length
    : 0;
  for (const item of post.tracks.length ? post.tracks : [null]) {
    const row = $('row').content.firstElementChild.cloneNode(true);
    row.dataset.state = post.state;
    row.classList.toggle('story', !!current.viewer && !!item);
    const check = row.querySelector('input');
    check.disabled = !item;
    check.id = 'media-' + (item?.ticket || crypto.randomUUID());
    const title = row.querySelector('.title');
    title.htmlFor = check.id;
    describeRow(row, post, item, via);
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
      freshItem(post, item, row, bottom, title, check);
    } else {
      const issue =
        post.state === 'instagram' && current.modern
          ? problems.instagram
          : instagramIssues[post.state] || problems[post.state];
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
      if (
        post.state !== 'protected' &&
        (issue || ['manual', 'error'].includes(post.state))
      ) {
        const reviewPage = post.state === 'ambiguous' && post.temporary;
        const retry = element(
          'button',
          'retry',
          reviewPage
            ? 'Analyser cette page dans Kava'
            : post.state === 'manual'
              ? 'Analyser'
              : 'Réessayer'
        );
        retry.onclick = () => {
          if (busy()) return;
          if (reviewPage) return analyzePage(current, post.url);
          if (
            instagramIssues[post.state] &&
            (current.viewer || post.state === 'update')
          ) {
            $('refresh').click();
            return;
          }
          post.state = 'pending';
          render(post);
          pump(current);
        };
        bottom.append(retry);
        if (post.state === 'instagram' && !$('connection').disabled) {
          const open = element(
            'button',
            'retry open-kava',
            current.modern ? 'Connecter Instagram' : 'Ouvrir Kava'
          );
          open.onclick = async () => {
            if (!current.modern) return $('connection').click();
            const result = await native({ action: 'instagram' });
            if (!open.isConnected) return;
            if (result.ok) {
              retry.textContent = 'Reprendre la sélection';
              show('Connecte-toi dans Kava puis reprends la sélection.');
            } else show(problems[result.error] || problems.unknown);
          };
          bottom.append(open);
        }
      }
    }
    post.box.append(row);
  }
  if (post.tracks.length && post.savedChoices) {
    const missing =
      selectedBefore - post.tracks.filter((t) => t.check.checked).length;
    if (missing > 0)
      show(
        missing +
          ' titre' +
          (missing > 1 ? 's' : '') +
          ' indisponible' +
          (missing > 1 ? 's' : '') +
          ' depuis la dernière analyse.'
      );
    else if (selectedBefore)
      show('Sélection reprise. Vérifie les titres avant l’envoi.');
    delete post.savedChoices;
  }
}
function pump(s) {
  if (current !== s || s.stale) return;
  for (const post of s.posts.values()) {
    if (!s.online || s.active >= 2) break;
    if (post.state !== 'pending') continue;
    // A page can sort or replace anonymous players before the first click.
    // Never ask a desktop, including an older build, to guess by DOM order.
    if (post.temporary && (post.players !== 1 || post.player !== 1)) {
      post.state = 'ambiguous';
      render(post);
      continue;
    }
    post.state = 'working';
    render(post);
    s.active++;
    void (async () => {
      const session = s.session;
      const group = s.group;
      const answer = await native({
        action: 'analyze',
        url: post.url,
        ...(s.modern && post.temporary
          ? { player: post.player, players: post.players }
          : {}),
        ...(s.modern && post.via === 'page' ? { players: 0 } : {})
      });
      if (current !== s || group !== s.group || session !== s.session) return;
      if (answer.error === 'busy') await wait(1400);
      if (current !== s || group !== s.group || session !== s.session) return;
      s.active--;
      if (post.state !== 'working') return pump(s);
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
      } else
        post.state = Object.hasOwn(problems, answer.error)
          ? answer.error
          : s.modern
            ? 'unknown'
            : 'error';
      if (answer.error && post.state !== 'pending')
        s.last = { step: 'analyze', error: answer.error };
      if (s.imported && post.line) {
        if (post.state === 'ready') s.imported.failures.delete(post.line);
        else if (post.state !== 'pending')
          s.imported.failures.set(post.line, {
            line: post.line,
            reason: post.state
          });
      }
      render(post);
      pump(s);
    })();
  }
  controls();
}
function reconcilePlayers(s, result) {
  // Only ordinary pages expose a complete snapshot of their media elements.
  // Keep the prior posts of a virtualized social feed when it scrolls.
  if (!result.generic || s.imported) return;
  const live = new Map(
    result.items.filter((item) => item.player).map((item) => [item.key, item])
  );
  let changed = false;
  for (const [key, post] of s.posts) {
    if (!post.player || post.frameId !== result.frameId) continue;
    const now = live.get(key);
    if (
      now &&
      (!post.temporary ||
        (post.revision === now.revision && post.players === result.players))
    )
      continue;
    if (post.tracks.some((t) => t.check.checked && !locked(t))) changed = true;
    if (post.tracks.some((t) => t.videoElement)) closeClip?.();
    for (const cover of post.box.querySelectorAll('[data-preview]'))
      previews.unobserve(cover);
    post.state = 'removed';
    post.box.remove();
    s.posts.delete(key);
  }
  if (changed)
    show(
      'La source d’un lecteur a changé. Vérifie le nouveau média avant de le sélectionner.'
    );
}
function merge(s, result, refresh = false) {
  reconcilePlayers(s, result);
  let inserted = false;
  for (const [index, entry] of result.items.entries()) {
    const prior = s.posts.get(entry.key);
    if (prior) {
      // Metadata or a timing hint can precede the actual player. Update
      // provenance in place, keeping the user's controls and focus intact.
      if (entry.player) {
        const before = provenance(prior);
        const label = prior.label;
        const changed = prior.temporary && prior.players !== result.players;
        Object.assign(prior, entry, {
          players: result.players,
          frame: entry.frame,
          frameId: entry.frameId,
          alsoAt: entry.alsoAt,
          alternative: entry.alternative,
          suggestion: false,
          protected: prior.protected || entry.protected,
          covers: prior.covers
        });
        if (changed || (prior.protected && prior.state !== 'protected')) {
          if (prior.tracks.some((item) => item.videoElement)) closeClip?.();
          prior.tracks = [];
          prior.savedChoices = null;
          prior.state = prior.protected ? 'protected' : 'manual';
          render(prior);
        } else {
          const after = provenance(prior);
          if (after !== before || label !== prior.label)
            prior.box
              .querySelectorAll('.row')
              .forEach((row, index) =>
                describeRow(row, prior, prior.tracks[index], after)
              );
        }
      }
      if (refresh && (instagramIssues[prior.state] || (s.modern && s.viewer))) {
        remember(prior);
        prior.state = 'pending';
        render(prior);
      }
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
      players: result.players,
      tracks: [],
      box: element('div', 'post'),
      state: entry.protected ? 'protected' : entry.auto ? 'pending' : 'manual'
    };
    s.posts.set(entry.key, post);
    // Insert a new source at its visible slot, without moving or blurring
    // any existing rows the user may already be editing.
    const next =
      result.generic && entry.player
        ? result.items
            .slice(index + 1)
            .find((item) => item.player && s.posts.has(item.key))
        : null;
    if (next) {
      s.posts.get(next.key).box.before(post.box);
      inserted = true;
    } else $('list').append(post.box);
    render(post);
  }
  if (inserted) {
    const order = new Map([...$('list').children].map((box, i) => [box, i]));
    s.posts = new Map(
      [...s.posts].sort(([, a], [, b]) => order.get(a.box) - order.get(b.box))
    );
  }
  pump(s);
}

async function scan(s, move = false, refresh = false) {
  try {
    const epoch = s.observation.generation();
    const [tab] = await chrome.tabs.query({ windowId: source, active: true });
    if (
      tab?.id !== s.tabId ||
      s !== current ||
      s.blocked ||
      (s.stale && !refresh)
    )
      throw Error();
    const [{ result, documentId }] = await chrome.scripting.executeScript({
      target: s.documentId
        ? { tabId: s.tabId, documentIds: [s.documentId] }
        : { tabId: s.tabId },
      func: inspectPage,
      args: [s.page, move, s.observation.options()]
    });
    if (s !== current || s.observation.generation() !== epoch) return;
    // Instagram changes stories without a new document. Only an explicit
    // refresh in the same tab and origin can switch the active collection.
    if (refresh && result?.navigated && result.instagram) {
      start({ tabId: s.tabId, activation: crypto.randomUUID() });
      return;
    }
    if (
      !result?.page ||
      result.navigated ||
      (s.documentId && s.documentId !== documentId)
    )
      throw Error();
    s.documentId = documentId;
    s.page = result.page;
    s.viewer = result.viewer;
    s.generic = result.generic;
    s.thread = result.thread;
    s.currentPost = result.currentPost;
    s.currentAuthor = result.currentAuthor;
    s.collapsed ||= result.collapsed;
    s.stablePage = result.stablePage;
    s.observation.accept(result);
    $('analyze-page').disabled = !s.stablePage || !s.online;
    $('page').textContent = result.title || new URL(s.page).hostname;
    $('page').title = $('page').textContent;
    $('empty').querySelector('span').textContent =
      'Aucun média repéré. Fais défiler le fil ou charge la vidéo, puis actualise.';
    merge(s, result, refresh);
    return result;
  } catch {
    if (s !== current) return;
    s.observation.pause();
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
  if (activation.panelId != null && activation.panelId !== win.id) return;
  closeClip?.();
  tracking.detach();
  $('settings').close();
  $('recap').close();
  current?.observation.dispose();
  previews.disconnect();
  void chrome.storage.session.remove(key);
  const s = (current = {
    ...activation,
    windowId: source,
    posts: new Map(),
    active: 0,
    group: 0,
    destination: {},
    destLabels: {},
    fallback: 'lower',
    rates: [],
    online: false,
    page: null,
    walk: null,
    stale: false
  });
  s.observation = observeTab(s, {
    current: () => s === current,
    refresh: () => scan(s),
    acceptFrame: (result) => merge(s, result),
    suspend: () => {
      s.stale = true;
      closeClip?.();
      tracking.stop();
      s.walk = null;
      $('page').textContent = s.viewer
        ? 'Actualise pour suivre la story ouverte.'
        : 'Clique sur Kava dans l’onglet à analyser.';
      $('info').textContent = 'La page a changé ou Chrome en limite l’accès.';
      controls();
    }
  });
  $('list').replaceChildren();
  $('scope').value = 'thread';
  $('filter').value = 'all';
  $('search').value = '';
  $('intent').value = 'queue';
  globalQuality.audio = globalQuality.video = '';
  $('format').value = 'auto';
  document.body.classList.remove('links');
  $('compat').hidden = true;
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
  const shown = visible();
  const selectedElsewhere = selected().filter((t) => t.row.hidden).length;
  let remaining =
    LIMIT - selectedElsewhere - shown.filter((t) => t.check.checked).length;
  for (const t of shown) {
    if (!all) t.check.checked = false;
    else if (!t.check.checked && remaining > 0) {
      remaining--;
      t.check.checked = true;
    }
  }
  controls();
};
$('format').onchange = () => {
  for (const t of visible()) {
    t.format.value = kind(t, $('format').value);
    t.another = false;
    t.manualFormat = true;
    applyQuality(t);
  }
  controls();
};
$('quality').onchange = () => {
  const target = $('quality').dataset.target;
  globalQuality[target] = $('quality').value;
  for (const t of visible()) {
    if (t.format.value !== target) continue;
    t.preferences[target] = globalQuality[target];
    t.manual = false;
    applyQuality(t);
  }
  controls();
};
$('walk').onclick = () => walk(current);
function analyzePage(s, url) {
  if (!s || !url || busy() || s.connecting) return;
  const key = 'page:' + url;
  const label =
    url === s.stablePage ? $('page').textContent : new URL(url).hostname;
  merge(s, {
    items: [{ key, url, label, auto: true, via: 'page' }]
  });
  const post = s.posts.get(key);
  if (!post) return;
  if (post.box.querySelector('.row')?.hidden) {
    $('filter').value = $('scope').value = 'all';
    $('search').value = '';
    controls();
  }
  post.box.scrollIntoView({ block: 'nearest' });
}
$('analyze-page').onclick = () => analyzePage(current, current?.stablePage);
$('refresh').onclick = async () => {
  const s = current;
  await connect(s);
  if (s !== current) return;
  if (!s.imported) void scan(s, false, true);
  else {
    for (const post of s.posts.values())
      if (!post.tracks.length && post.state !== 'working')
        post.state = 'pending';
    pump(s);
  }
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
    if (post.state === 'manual' && !post.box.firstElementChild.hidden)
      post.state = 'pending';
  pump(current);
};
$('recap-close').onclick = () => $('recap').close();
$('recap-open').onclick = () => {
  const list = $('recap-list');
  list.replaceChildren();
  $('recap-summary').textContent = [
    $('count').textContent,
    $('destination').textContent
  ]
    .filter(Boolean)
    .join(' · ');
  $('recap-note').textContent = queueMode()
    ? 'Les exceptions comprennent les choix manuels et les écarts à la cible. Clique sur un titre pour le retrouver.'
    : 'Clique sur un titre pour le retrouver. Aucun fichier ne sera téléchargé.';
  for (const track of selected()) {
    const entry = element('button', 'recap-entry');
    entry.dataset.hidden = String(track.row.hidden);
    const problem = queueMode() && !['exact', 'auto'].includes(track.reason);
    const line = [
      track.row.hidden ? 'Masqué' : '',
      track.format.selectedOptions[0].textContent,
      queueMode() && track.language?.value
        ? track.language.selectedOptions[0].textContent
        : '',
      queueMode() ? track.choice?.textContent : 'Lien',
      track.copies?.[track.format.value] && !track.another
        ? 'Copie existante'
        : ''
    ]
      .filter(Boolean)
      .join(' · ');
    entry.append(
      element('strong', '', track.label),
      element('span', problem ? 'problem' : '', line)
    );
    entry.onclick = () => {
      $('recap').close();
      if (!track.row.isConnected) return;
      if (track.row.hidden) {
        $('filter').value = $('scope').value = 'all';
        $('search').value = '';
        controls();
      }
      const control =
        problem && track.reason === 'strict' && !track.quality.disabled
          ? track.quality
          : track.check;
      // A row can be much taller than the scroll area with larger text.
      control.focus({ preventScroll: true });
      control.scrollIntoView({ block: 'center' });
    };
    list.append(entry);
  }
  $('recap').showModal();
  $('recap-title').focus();
};
$('search').oninput = controls;
$('filter').onchange = $('scope').onchange = controls;
$('intent').onchange = () => {
  show('');
  document.body.classList.toggle('links', !queueMode());
  for (const post of current.posts.values()) {
    for (const choice of post.savedChoices?.values() || []) {
      if (choice.queued?.size || choice.saved) choice.checked = false;
    }
    for (const item of post.tracks) {
      if (item.queued.size || item.saved || item.another) {
        item.check.checked = false;
        item.another = false;
        item.status.textContent = '';
      }
      applyQuality(item);
    }
  }
  controls();
};
$('save-page').onclick = () => savePage(false);
$('mobile-page').onclick = () => savePage(true);
async function savePage(mobile) {
  const s = current;
  if (!s?.modern || !s.stablePage || busy() || s.savingPage) return;
  if (mobile && !s.stablePage.startsWith('https://')) return;
  const playlist = mobile ? null : s.destination.playlist;
  const audio =
    $('format').value === 'audio' ||
    ([...s.posts.values()].length > 0 &&
      [...s.posts.values()].every((p) => p.kind === 'audio'));
  s.savingPage = true;
  controls();
  const answer = await native({
    action: 'savepage',
    url: s.stablePage,
    title: $('page').textContent,
    kind: audio ? 'audio' : 'video',
    ...(playlist ? { playlist } : {}),
    ...(mobile ? { mobile: true } : {})
  });
  s.savingPage = false;
  if (s !== current) {
    if (answer.ok && mobile && answer.mobile)
      tracking.add(answer.mobile, 'mobile', [{}]);
    return;
  }
  if (!answer.ok) show(issue('save', answer.error));
  else if (mobile && answer.mobile) {
    show('Page ajoutée sur le PC. La lecture dépend de la source.');
    tracking.add(answer.mobile, 'mobile', [{}]);
  } else if (mobile) show(issue('save', 'mobile'));
  else show('Page ajoutée à la bibliothèque. La lecture dépend de la source.');
  controls();
}

function resetList(s) {
  s.group++;
  s.active = 0;
  s.walk = null;
  closeClip?.();
  previews.disconnect();
  $('list').replaceChildren();
  $('search').value = '';
  $('filter').value = 'all';
  $('scope').value = 'thread';
  s.posts = new Map();
  show('');
}
function review(s, list) {
  if (!s.imported) {
    s.observation.stop();
    s.previous = {
      posts: s.posts,
      thread: s.thread,
      viewer: s.viewer,
      title: $('page').textContent
    };
  }
  resetList(s);
  s.thread = s.viewer = false;
  s.imported = list;
  $('capture').hidden = true;
  $('page').textContent = 'Liste importée';
  merge(s, {
    items: list.groups[list.index].map(({ line, url }) => ({
      key: url,
      url,
      line,
      auto: true,
      label: new URL(url).hostname,
      via: 'import'
    }))
  });
}
$('next').onclick = () => {
  const s = current;
  const list = s.imported;
  if ($('next').disabled || !list || list.index + 1 >= list.groups.length)
    return;
  list.index++;
  review(s, list);
};
$('back').onclick = () => {
  const s = current;
  if (!s.imported || sending) return;
  resetList(s);
  const { posts, thread, viewer, title } = s.previous;
  Object.assign(s, { posts, thread, viewer, imported: null, previous: null });
  for (const post of posts.values()) {
    if (post.state === 'working') post.state = 'pending';
    $('list').append(post.box);
  }
  $('capture').hidden = !s.generic;
  $('page').textContent = title;
  pump(s);
};

configurePanel({
  current: () => current,
  native,
  review,
  apply(s, changed) {
    if (changed) {
      $('format').value = s.profile?.kind || 'auto';
      globalQuality.audio = String(s.profile?.bitrate || '');
      globalQuality.video = String(s.profile?.height || '');
    }
    for (const item of visible()) {
      if (changed) {
        item.profile = s.profile;
        item.preferences = { ...globalQuality };
        item.format.value = kind(item, $('format').value);
        item.manual = item.manualFormat = item.another = false;
      }
      item.fallback = s.fallback;
      applyQuality(item);
    }
    controls();
  }
});

function payload(s, selection, action) {
  const items = selection.map((t) => {
    const entry = { ticket: t.ticket, target: t.format.value };
    if (action === 'queue') {
      if (t.quality.value) entry.quality = Number(t.quality.value);
      if (s.modern) {
        if (s.qualityDetails) {
          const preferred = Number(t.preferences[entry.target]);
          if (
            preferred &&
            preferred !== entry.quality &&
            entry.target === 'video'
          )
            entry.preference = preferred;
          if (t.manual) entry.manual = true;
        }
        if (t.output) entry.format = t.output;
        if (entry.target === 'video' && t.language?.value)
          entry.language = t.language.value;
        if (t.another) entry.another = true;
      }
    }
    return entry;
  });
  const message = { action, items };
  if (s.modern && action === 'queue') {
    const destination = {};
    for (const key of ['playlist', 'audio', 'video']) {
      if (
        s.destination[key] &&
        (key === 'playlist' || items.some((t) => t.target === key))
      )
        destination[key] = s.destination[key];
    }
    if (Object.keys(destination).length) message.destination = destination;
  }
  if (action === 'save' && s.destination.playlist)
    message.playlist = s.destination.playlist;
  return message;
}
$('download').onclick = async () => {
  const s = current;
  const selection = selected();
  if (
    $('download').disabled ||
    busy() ||
    !selection.length ||
    selection.length > LIMIT
  )
    return;
  const action = s.modern ? $('intent').value : 'queue';
  sending = true;
  controls();
  for (const t of selection) {
    t.check.disabled = t.format.disabled = t.quality.disabled = true;
    if (t.language) t.language.disabled = true;
  }
  const answer = await native(payload(s, selection, action));
  sending = false;
  if (s !== current) {
    // A receipt belongs to the window, even if another activation has
    // replaced its rows. Never attach a previous job to the new controls.
    if (s.modern && answer.receipt)
      tracking.add(
        answer.receipt,
        'queue',
        (answer.results || []).filter((x) => x === 'queued').map(() => ({}))
      );
    if (s.modern && answer.mobile)
      tracking.add(
        answer.mobile,
        'mobile',
        selection.map(() => ({}))
      );
    controls();
    return;
  }
  if (['offline', 'host'].includes(answer.error)) offline(s, answer.error);
  const queued = [];
  let duplicates = 0,
    saved = 0,
    failed = 0;
  selection.forEach((t, i) => {
    const result = answer.results?.[i];
    if (result === 'queued' || result === 'duplicate') {
      const target = t.format.value;
      t.queued.set(
        target,
        result === 'queued' ? 'Dans les transferts' : 'Déjà dans Kava'
      );
      t.another = false;
      applyQuality(t);
      if (result === 'queued') {
        queued.push({
          status: t.status,
          verified(label) {
            // The user may have changed format or action while the PC was
            // writing the file. The receipt belongs to the original target.
            t.queued.set(target, label);
            t.copies ??= {};
            t.copies[target] = true;
            if (s !== current || t.format.value !== target) return;
            if (queueMode()) t.status.textContent = label;
            showExisting(t);
          }
        });
      } else duplicates++;
      return;
    }
    applyQuality(t);
    if (result === 'saved') {
      saved++;
      t.saved = true;
      t.check.checked = action === 'mobile' && !!answer.error;
      t.status.textContent = 'Lien dans la bibliothèque';
    } else {
      failed++;
      t.status.textContent =
        result === 'expired'
          ? 'Relance l’analyse via l’icône'
          : result === 'format'
            ? 'Qualité indisponible'
            : 'Envoi à vérifier';
    }
  });
  const message = answer.error
    ? issue(action, answer.error)
    : [
        action === 'queue'
          ? queued.length + ' en file'
          : saved + ' lien' + (saved > 1 ? 's ajoutés' : ' ajouté'),
        duplicates ? duplicates + ' déjà présents' : '',
        failed ? failed + ' à vérifier dans Kava' : ''
      ]
        .filter(Boolean)
        .join(' · ');
  show(message, answer.receipt);
  if (s.modern && answer.receipt) tracking.add(answer.receipt, 'queue', queued);
  if (s.modern && answer.mobile)
    tracking.add(answer.mobile, 'mobile', selection);
  controls();
};
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[key]) start(changes[key].newValue);
});
start((await chrome.storage.session.get(key))[key]);
