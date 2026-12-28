import { diagnosis, problems, splitInput } from './selection.js';

const $ = (id) => document.getElementById(id);
const version = chrome.runtime.getManifest().version;
const imports = {
  invalid: 'Lien invalide',
  temporary: 'Adresse privée ou temporaire',
  duplicate: 'Lien répété'
};

async function copy(text, feedback) {
  try {
    await navigator.clipboard.writeText(text);
    feedback.textContent = 'Copié.';
  } catch {
    feedback.textContent = 'Sélectionne le texte et utilise Ctrl+C.';
  }
}

function fill(field, list, chosen) {
  const select = $(field);
  select.length = 1;
  for (const item of list) select.add(new Option(item.name, item.id));
  select.value = chosen || '';
  // A removed destination must never silently redirect to the default folder.
  if (select.selectedIndex < 0) {
    select.add(new Option('Indisponible · à choisir', chosen));
    select.value = chosen;
    select.selectedOptions[0].disabled = true;
  }
}

function checkSize(value) {
  return new Blob([value]).size <= 1024 * 1024;
}

export function configurePanel({ current, native, apply, review }) {
  const dialog = $('settings');
  let request = 0,
    profiles = [],
    pendingList = null,
    playlistOnly = false,
    profileChanged = false;
  function synchronize() {
    const s = current();
    const required = playlistOnly
      ? ['playlist']
      : ['profile', 'playlist', 'folder-audio', 'folder-video'];
    const missing = required.some((id) => $(id).selectedOptions[0]?.disabled);
    $('apply').disabled =
      missing || !s?.modern || !s.online || s.stale || $('prefs').disabled;
    $('prefs-status').textContent = missing
      ? problems.destination
      : playlistOnly
        ? 'Classe les liens sur le PC sans télécharger les fichiers.'
        : profileChanged
          ? 'Le profil s’applique aux titres visibles. Tes choix restent modifiables avant l’envoi.'
          : s?.truncated
            ? 'Liste limitée. Retrouve toutes les destinations sur le PC.'
            : 'Le dossier contient les fichiers téléchargés. La playlist classe les titres sur ce PC.';
  }
  async function refresh(s) {
    const id = ++request;
    $('apply').disabled = $('reload').disabled = $('prefs').disabled = true;
    $('prefs-status').textContent = 'Lecture des choix disponibles…';
    const answer = await native({ action: 'settings' });
    if (!dialog.open || current() !== s || id !== request) return;
    $('reload').disabled = false;
    if (!answer.ok) {
      $('prefs-status').textContent =
        problems[answer.error] || problems.destination;
      return;
    }
    profiles = answer.profiles;
    profileChanged = false;
    s.truncated = answer.truncated;
    fill('profile', profiles, s.profile?.id);
    fill('playlist', answer.playlists, s.destination.playlist);
    for (const kind of ['audio', 'video']) {
      fill(
        'folder-' + kind,
        answer.folders.filter((f) => f.kind === kind || f.kind === 'mixed'),
        s.destination[kind]
      );
    }
    $('fallback').value = s.fallback;
    $('prefs').disabled = false;
    synchronize();
  }
  function open(event) {
    const s = current();
    playlistOnly =
      event?.currentTarget === $('destinations') &&
      $('intent').value !== 'queue';
    $('preferences').querySelector('summary').textContent = playlistOnly
      ? 'Classement sur le PC'
      : 'Profil et destination';
    for (const control of $('prefs').querySelectorAll('label')) {
      control.hidden = playlistOnly && !control.contains($('playlist'));
    }
    $('preferences').hidden = $('imports').hidden =
      !s?.modern || !s.online || s.stale;
    $('apply').hidden = $('preferences').hidden;
    $('copied').textContent = '';
    dialog.showModal();
    $('settings-title').focus();
    if ($('preferences').hidden) {
      $('help').open = true;
      void versions();
      return;
    }
    $('preferences').open = true;
    void refresh(s);
    if (s.imported) {
      pendingList = null;
      $('paste').value = '';
      $('review').hidden = true;
      $('import-status').textContent =
        'Liste en cours · groupe ' +
        (s.imported.index + 1) +
        ' sur ' +
        s.imported.groups.length;
      errors(s.imported);
    }
  }
  $('options').onclick = $('destinations').onclick = open;
  $('reload').onclick = () => refresh(current());
  $('profile').onchange = () => {
    const p = profiles.find((p) => p.id === $('profile').value);
    profileChanged = true;
    $('fallback').value = p?.fallback || 'lower';
    for (const kind of ['audio', 'video']) $('folder-' + kind).value = '';
    $('playlist').value = '';
    if (p) {
      const select = (id, value) => {
        if (!value) return;
        if (![...$(id).options].some((o) => o.value === value)) {
          const missing = new Option('Indisponible · à choisir', value);
          missing.disabled = true;
          $(id).add(missing);
        }
        $(id).value = value;
      };
      select('folder-' + p.kind, p.folder);
      select('playlist', p.playlist);
    }
    synchronize();
  };
  $('prefs').addEventListener('change', synchronize);
  $('apply').onclick = () => {
    const s = current();
    if (!s?.modern || !s.online || s.stale || $('apply').disabled) return;
    if (!playlistOnly) {
      s.destination = {};
      s.destLabels = {};
    } else {
      delete s.destination.playlist;
      delete s.destLabels.playlist;
    }
    for (const name of playlistOnly
      ? ['playlist']
      : ['playlist', 'audio', 'video']) {
      const select = $(name === 'playlist' ? name : 'folder-' + name);
      if (select.value) {
        s.destination[name] = select.value;
        s.destLabels[name] = select.selectedOptions[0].textContent;
      }
    }
    if (!playlistOnly) s.fallback = $('fallback').value;
    if (profileChanged)
      s.profile = profiles.find((p) => p.id === $('profile').value);
    dialog.close();
    apply(s, profileChanged);
  };
  $('cancel').onclick = () => dialog.close();
  dialog.onclose = () => {
    request++;
    // No URL list should outlive an explicit cancellation or a new activation.
    pendingList = null;
    $('paste').value = $('file').value = '';
    $('review').hidden = $('export').hidden = true;
    $('import-status').textContent = $('issues').textContent = '';
  };
  async function versions() {
    const s = current();
    $('diagnostic').value = 'Lecture des versions…';
    const info =
      s?.modern && s.online ? await native({ action: 'versions' }) : {};
    if (!dialog.open || s !== current()) return;
    $('diagnostic').value = diagnosis({
      version,
      desktop: info.app || s?.desktop,
      engine: info.ytDlp,
      ffmpeg: info.ffmpeg,
      ffprobe: info.ffprobe,
      step: s?.last?.step || 'connect',
      error: s?.last?.error || 'none'
    });
  }
  $('versions').onclick = () => void versions();
  $('copy').onclick = () => copy($('diagnostic').value, $('copied'));

  function errors(list) {
    const issues = [...list.issues, ...list.failures.values()].sort(
      (a, b) => a.line - b.line
    );
    $('issues').textContent = issues
      .map(
        ({ line, reason }) =>
          'Ligne ' +
          line +
          ' · ' +
          (imports[reason] || problems[reason] || problems.unknown)
      )
      .join('\n');
    $('export').hidden = !issues.length;
  }
  $('export').onclick = () => copy($('issues').textContent, $('import-status'));
  function clear() {
    pendingList = null;
    $('review').hidden = $('export').hidden = true;
    $('import-status').textContent = $('issues').textContent = '';
  }
  $('paste').oninput = clear;
  $('file').onchange = async () => {
    const file = $('file').files[0];
    clear();
    $('paste').value = '';
    if (!file) return;
    if (file.size > 1024 * 1024) {
      $('import-status').textContent =
        'Fichier trop grand. Sépare la liste en fichiers de 1 Mo maximum.';
      return;
    }
    try {
      const text = await file.text();
      if (dialog.open && $('file').files[0] === file) $('paste').value = text;
    } catch {
      $('import-status').textContent =
        'Impossible de lire ce fichier. Colle le texte ou réessaie.';
    }
  };
  $('parse').onclick = () => {
    clear();
    const value = $('paste').value;
    if (!checkSize(value)) {
      $('import-status').textContent =
        'Sépare la liste en blocs de 1 Mo maximum.';
      return;
    }
    const { groups, issues } = splitInput(value);
    pendingList = { groups, issues, index: 0, failures: new Map() };
    const count = groups.reduce((sum, list) => sum + list.length, 0);
    $('import-status').textContent =
      count +
      ' lien' +
      (count === 1 ? '' : 's') +
      ' · ' +
      groups.length +
      ' groupe' +
      (groups.length === 1 ? '' : 's') +
      ' · ' +
      issues.length +
      ' ligne' +
      (issues.length === 1 ? '' : 's') +
      ' à corriger';
    $('review').hidden = !count;
    errors(pendingList);
  };
  $('review').onclick = () => {
    const s = current();
    if (!s?.modern || !s.online || s.stale || !pendingList?.groups.length)
      return;
    const list = pendingList;
    dialog.close();
    review(s, list);
  };
}
