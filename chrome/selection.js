// No browser APIs here. Keep group preferences independent of per-row choices.
export const LIMIT = 50;
export function chooseQuality(levels, wanted, fallback = 'lower') {
  const target = Number(wanted);
  if (!target) return { source: null, reason: 'auto' };
  const offered = [...new Set(levels)]
    .filter((n) => n > 0)
    .sort((a, b) => b - a);
  if (offered.includes(target)) return { source: target, reason: 'exact' };
  if (fallback === 'strict') return { source: null, reason: 'strict' };
  if (!offered.length) return { source: null, reason: 'unknown' };
  const source =
    fallback === 'nearest'
      ? offered.reduce((best, n) =>
          Math.abs(n - target) <= Math.abs(best - target) ? n : best
        )
      : (offered.find((n) => n <= target) ?? offered.at(-1));
  return { source, reason: source < target ? 'lower' : 'higher' };
}

export function estimate(item, target, quality, format) {
  if (target === 'audio') {
    if (format && format !== 'mp3') return null;
    return item.duration > 0 && quality > 0
      ? Math.round(item.duration * quality * 125)
      : null;
  }
  return quality ? item.sizes?.[quality] || null : item.sourceBytes || null;
}

export function summarize(selection) {
  const value = {
    count: selection.length,
    hidden: 0,
    unknown: 0,
    bytes: 0,
    exceptions: 0,
    mixed: false,
    blocked: 0
  };
  const kinds = new Set();
  for (const item of selection) {
    kinds.add([item.target, item.source, item.format, item.language].join(':'));
    if (item.hidden) value.hidden++;
    if (item.bytes) value.bytes += item.bytes;
    else value.unknown++;
    if (item.reason === 'strict' || item.reason === 'incompatible')
      value.blocked++;
    if (item.manual || !['exact', 'auto'].includes(item.reason))
      value.exceptions++;
  }
  value.mixed = kinds.size > 1;
  return value;
}

const normalize = (value) =>
  String(value || '')
    .normalize('NFD')
    .replace(/\p{Mark}/gu, '')
    .toLowerCase()
    .trim();
const unavailable = new Set([
  'error',
  'unknown',
  'instagram',
  'instagram-empty',
  'address',
  'protected',
  'live',
  'update',
  'temporary',
  'network',
  'engine',
  'ambiguous',
  'unavailable',
  'removed'
]);
export function matchFilter(
  post,
  item,
  { scope, currentAuthor, currentPost, text, filter }
) {
  if (scope === 'post' && (!currentPost || currentPost !== post.post))
    return false;
  if (
    scope === 'author' &&
    (!currentAuthor || currentAuthor !== post.author || post.suggestion)
  )
    return false;
  if (scope === 'thread' && (!post.post || post.suggestion)) return false;
  if (
    filter === 'short' &&
    !(item?.video && item.duration > 0 && item.duration <= 60)
  )
    return false;
  if (filter === 'sound' && (!item?.audio || item.unknownAudio)) return false;
  if (filter === 'checked' && !item?.checked) return false;
  if (filter === 'unavailable' && !unavailable.has(post.state)) return false;
  if (!text?.trim()) return true;
  const haystack = normalize(
    [post.label, post.author, post.post, post.frame, item?.artist, item?.title]
      .filter(Boolean)
      .join(' ')
  );
  return normalize(text)
    .split(/\s+/)
    .every((term) => haystack.includes(term));
}

// Match the PC's public address checks before generating paste/import groups.
// Hostname resolution is checked again by the desktop, outside the browser.
function publicAddress(url) {
  if (url.port) return false;
  const host = url.hostname.replace(/\.$/, '');
  if (host.startsWith('['))
    return (
      /^\[[23][\da-f]{3}:/.test(host) && !/^\[(?:2001:db8:|2002:)/.test(host)
    );
  if (
    !host.includes('.') ||
    /\.(?:localhost|local|lan|internal|home\.arpa)$/.test(host)
  )
    return false;
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return true;
  const [a, b, c] = host.split('.').map(Number);
  return !(
    [0, 10, 127].includes(a) ||
    a >= 224 ||
    (a === 100 && b >= 64 && b < 128) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b < 32) ||
    (a === 192 && (b === 168 || (b === 0 && [0, 2].includes(c)))) ||
    (a === 198 && ([18, 19].includes(b) || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}
function parseInput(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { reason: 'invalid' };
  }
  if (
    raw.length > 8192 ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    [...raw].some((character) => character.charCodeAt(0) < 32)
  )
    return { reason: 'invalid' };
  if (!publicAddress(url)) return { reason: 'temporary' };
  const host = url.hostname.replace(/^www\./, '');
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    return { reason: 'invalid' };
  }
  if (
    /(?:^|\.)(?:twimg\.com|cdninstagram\.com|fbcdn\.net|googlevideo\.com)$/.test(
      host
    ) ||
    /\/(?:token|auth|session|signature|expires?|private|access_token)(?:[=/]|%2f)/i.test(
      decodedPath
    )
  )
    return { reason: 'temporary' };
  for (const [key, value] of url.searchParams) {
    if (
      /token|sig(?:nature)?|expires?|expiry|credential|x-amz|x-goog|accesskey|apikey|sessionid|(?:^|[_-])(?:key|auth|jwt|hash|session|secret|policy|pass(?:word)?|ticket|csrf|hdnt[sl]|hmac|access|e|exp)(?:$|[_-])/i.test(
        key
      ) ||
      value.length > 160 ||
      /^eyJ[\w-]+\./.test(value)
    )
      return { reason: 'temporary' };
  }
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_|igsh|fbclid$|gclid$)/i.test(key))
      url.searchParams.delete(key);
  }
  url.hash = '';
  const id =
    host === 'youtu.be'
      ? url.pathname.slice(1)
      : /(?:^|\.)youtube\.com$/.test(host)
        ? url.pathname === '/watch'
          ? url.searchParams.get('v')
          : url.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/)?.[1]
        : null;
  if (id && /^[\w-]{11}$/.test(id))
    return { url: 'https://www.youtube.com/watch?v=' + id };
  const post =
    /^(?:mobile\.)?(?:twitter|x)\.com$/.test(host) &&
    url.pathname.match(/^\/(\w+|i\/web)\/status\/(\d+)(?:\/video\/\d+)?\/?$/);
  if (post) return { url: 'https://x.com/' + post[1] + '/status/' + post[2] };
  if (
    host === 'instagram.com' &&
    /^\/(?:stories|reel|p|tv)\//.test(url.pathname)
  )
    return {
      url: 'https://www.instagram.com' + url.pathname.replace(/\/?$/, '/')
    };
  return { url: url.href };
}

export function splitInput(input) {
  const seen = new Set();
  const groups = [],
    issues = [];
  for (const [index, line] of input.split(/\r\n?|\n/).entries()) {
    const raw = line.trim();
    if (!raw) continue;
    const { url, reason } = parseInput(raw);
    if (!url || seen.has(url)) {
      issues.push({ line: index + 1, reason: reason || 'duplicate' });
      continue;
    }
    if (seen.size % LIMIT === 0) groups.push([]);
    groups.at(-1).push({ line: index + 1, url });
    seen.add(url);
  }
  return { groups, issues };
}

export const problems = Object.freeze({
  none: 'Aucun incident signalé dans ce panneau.',
  mobile:
    'Liens ajoutés au PC. Vérifie l’appairage ou les liens avant de réessayer la liste mobile.',
  network: 'Réseau indisponible. Vérifie la connexion puis réessaie.',
  engine: 'Moteur indisponible. Vérifie yt-dlp et FFmpeg dans Kava.',
  destination:
    'Dossier ou playlist indisponible. Actualise les destinations puis choisis à nouveau.',
  space: 'Espace insuffisant. Réduis la qualité ou change de dossier.',
  format:
    'Piste indisponible. Relance l’analyse et choisis une piste proposée.',
  expired: 'La sélection a expiré. Relance l’analyse avant de confirmer.',
  instagram: 'Instagram à reconnecter. Vérifie la session dans Kava.',
  address: 'Adresse non prise en charge. Choisis une page Web publique.',
  temporary:
    'Cette adresse est temporaire. Garde la page d’origine si elle est publique.',
  protected: 'Source protégée. Ouvre le service d’origine.',
  live: 'En direct. Garde la page ou attends le différé.',
  ambiguous:
    'Impossible d’identifier ce lecteur avec certitude. Vérifie les aperçus de la page ou ouvre le média seul.',
  removed:
    'Le serveur signale que cette ressource a été retirée. Choisis un autre lien.',
  unavailable: 'Aucun média exploitable. Vérifie le lecteur ou garde sa page.',
  host: 'Connecteur introuvable. Dans Kava, ouvre Réglages puis Relier Chrome.',
  startup:
    'Kava n’a pas pu démarrer. Vérifie la version reliée dans les Réglages.',
  offline: 'PC non connecté. Ouvre Kava puis réessaie.',
  unknown: 'Accès incertain. Vérifie le contenu sur le site, puis réessaie.'
});

export function diagnosis({
  version,
  desktop,
  engine,
  ffmpeg,
  ffprobe,
  step,
  error
}) {
  const clean = (v) => (/^[0-9][0-9.]{0,25}$/.test(v || '') ? v : 'inconnue');
  const stages = {
    analyze: 'Analyse',
    connect: 'Connexion',
    queue: 'Transferts',
    save: 'Bibliothèque',
    mobile: 'Liste mobile',
    preview: 'Aperçu',
    inspect: 'Détection'
  };
  const stage = Object.hasOwn(stages, step) ? stages[step] : 'À vérifier';
  const reason = Object.hasOwn(problems, error)
    ? problems[error]
    : problems.unknown;
  return [
    'Kava Chrome ' + clean(version),
    'Kava Windows ' + clean(desktop),
    'yt-dlp ' + clean(engine),
    'FFmpeg ' + clean(ffmpeg),
    'FFprobe ' + clean(ffprobe),
    stage,
    reason
  ].join('\n');
}
