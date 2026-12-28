// Keep only opaque receipt IDs and their type in the extension session.
// The PC remains authoritative for every transfer and phone acknowledgment.
const $ = (id) => document.getElementById(id);
const phone = {
  pairPhone: 'Associe un téléphone sur le PC dans Mes appareils.',
  selectPhone: 'Choisis le téléphone sur le PC dans Mes appareils → Échanges.',
  waiting: 'En attente du téléphone',
  accepted: 'Accepté sur le téléphone',
  received: 'Reçu par le téléphone',
  revoked: 'Révoqué sur le PC',
  declined: 'Refusé par le téléphone'
};

function fileLabel(file) {
  if (!file) return 'Fichier publié · qualité à vérifier';
  const audio = file.audio
    ? file.bitrate
      ? file.bitrate + ' kb/s'
      : 'avec son'
    : 'sans son';
  return ['Fichier vérifié', file.height ? file.height + 'p' : '', audio]
    .filter(Boolean)
    .join(' · ');
}

export function followBatches({ key, native, current }) {
  let history = [],
    sequence = 0,
    timer;
  const active = () => history.find((h) => h.id === $('history').value);
  const ready = () => current()?.modern && current().online && !current().stale;
  function stop() {
    sequence++;
    clearTimeout(timer);
    $('batches').hidden = true;
  }
  function detach() {
    stop();
    // A receipt can outlive the activation, its rows and their tab must not.
    for (const batch of history) delete batch.statuses;
  }
  async function poll() {
    const batch = active();
    if (!ready() || !batch) return;
    clearTimeout(timer);
    const id = ++sequence;
    const mobile = batch.kind === 'mobile';
    $('transfers').hidden = mobile || !batch.count;
    $('revoke').hidden = !mobile;
    const label = batch.label || (mobile ? phone.waiting : 'Lot en attente');
    if ($('tracking').textContent !== label) $('tracking').textContent = label;
    $('transfers').textContent =
      'Voir ' +
      (batch.count === 1
        ? 'ce transfert'
        : 'ces ' + batch.count + ' transferts');
    const result = await native({
      action: mobile ? 'mobilestatus' : 'receipt',
      id: batch.id
    });
    if (id !== sequence || !ready()) return;
    if (result.error) {
      $('tracking').textContent =
        result.error === 'expired'
          ? 'Reçu indisponible'
          : 'Suivi interrompu · actualise';
      $('revoke').hidden = $('transfers').hidden = true;
      return;
    }
    let pending;
    if (mobile) {
      batch.label = phone[result.state] || 'État à vérifier sur le PC';
      const { confirmed, total } = result;
      if (
        (result.state === 'accepted' || result.state === 'received') &&
        Number.isSafeInteger(confirmed) &&
        Number.isSafeInteger(total) &&
        confirmed > 0 &&
        confirmed < total
      ) {
        batch.label += ' · ' + confirmed + ' / ' + total;
      }
      pending = ['pairPhone', 'selectPhone', 'waiting', 'accepted'].includes(
        result.state
      );
      $('revoke').hidden = !pending;
    } else {
      batch.label = [
        result.pending + ' en attente',
        result.finished + ' terminé' + (result.finished > 1 ? 's' : ''),
        result.duplicates +
          ' déjà présent' +
          (result.duplicates > 1 ? 's' : ''),
        result.retry + ' à reprendre'
      ].join(' · ');
      for (const { index, file } of result.verified || []) {
        const entry = batch.statuses?.[index];
        if (entry?.status?.isConnected) entry.verified?.(fileLabel(file));
      }
      pending =
        result.pending > 0 || (result.verified?.length ?? 0) < result.finished;
    }
    if ($('tracking').textContent !== batch.label)
      $('tracking').textContent = batch.label;
    if (!pending && $('receipt').dataset.batch === batch.id)
      $('receipt').textContent = '';
    if (pending) timer = setTimeout(() => void poll(), mobile ? 5000 : 3500);
  }
  function show(id) {
    stop();
    if (!ready() || !history.length) return;
    $('history').replaceChildren(
      ...history.map(
        (batch, i) =>
          new Option(
            (batch.kind === 'mobile' ? 'Mobile ' : 'Lot ') +
              (history.length - i),
            batch.id
          )
      )
    );
    $('history').value = id || history[0].id;
    $('history').hidden = history.length < 2;
    $('batches').hidden = false;
    void poll();
  }
  $('history').onchange = () => show($('history').value);
  $('transfers').onclick = async () => {
    const batch = active();
    if (!batch || !ready()) return;
    const result = await native({ action: 'transfers', id: batch.id });
    if (batch === active() && !result.ok)
      $('tracking').textContent = 'Ouvre les transferts depuis Kava.';
  };
  $('revoke').onclick = async () => {
    const batch = active();
    if (!batch || !ready()) return;
    $('revoke').disabled = true;
    const result = await native({ action: 'revoke', id: batch.id });
    $('revoke').disabled = false;
    if (batch !== active()) return;
    if (result.ok) {
      sequence++;
      clearTimeout(timer);
      batch.label = phone.revoked;
      $('tracking').textContent = batch.label;
      $('revoke').hidden = true;
    } else void poll();
  };
  function sync(records) {
    const previous = new Map(history.map((entry) => [entry.id, entry]));
    history = records.map((row) => ({ ...previous.get(row.id), ...row }));
  }
  // A receipt can arrive after a new panel has already loaded its history.
  chrome.storage.onChanged.addListener((changes, area) => {
    const records = changes[key]?.newValue;
    if (area !== 'session' || !Array.isArray(records)) return;
    const next = records[0]?.id;
    const fresh = next && !history.some((row) => row.id === next);
    sync(records);
    if (fresh && ready()) show(next);
  });
  window.addEventListener('pagehide', detach);
  return {
    stop,
    detach,
    async resume() {
      const id = sequence;
      const saved = await chrome.storage.session.get(key);
      if (!ready() || id !== sequence) return;
      if (saved[key]) sync(saved[key]);
      const activeId = $('history').value;
      show(history.some((b) => b.id === activeId) ? activeId : history[0]?.id);
    },
    add(id, kind, entries) {
      history = history.filter((batch) => batch.id !== id);
      history.unshift({
        id,
        kind,
        count: entries.length,
        statuses:
          kind === 'queue'
            ? entries.map(({ status, verified }) => ({ status, verified }))
            : undefined
      });
      history = history.slice(0, 6);
      show(id);
    }
  };
}
