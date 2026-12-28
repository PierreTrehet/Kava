// The local transfer and index APIs emit message IDs. The shared Chrome
// registry can also return a small set of pre-existing, human-readable errors.
const bridgeProblems = new Map([
  ['Impossible d’enregistrer la liaison sur ce PC.', 'link.linkDatabase'],
  ['Ce téléphone n’est plus associé.', 'link.phoneMissing'],
  [
    'Sélection vide ou trop grande. Choisissez jusqu’à 12 000 titres.',
    'link.limitSelection'
  ],
  [
    'Trop de lots en attente. Annulez les envois inutiles.',
    'link.pendingLimit'
  ],
  ['Playlists indisponibles.', 'link.libraryUnavailable'],
  ['Index local indisponible.', 'link.libraryUnavailable'],
  ['Médias enregistrés indisponibles.', 'link.libraryUnavailable'],
  ['Une playlist de la sélection a été retirée.', 'link.staleSelection']
]);

// Never expose an OS diagnostic, endpoint, credential or arbitrary key.
export function messageKey(value: unknown) {
  const code = value instanceof Error ? value.message : value;
  if (typeof code !== 'string') return;
  return /^link\.[a-z][a-zA-Z]{1,39}$/.test(code)
    ? code
    : bridgeProblems.get(code);
}

export type JournalEntry = {
  message: string;
  name?: string;
  count?: number | null;
};

export function journalLine(entry: JournalEntry) {
  const key = messageKey(entry.message);
  const count = entry.count;
  const name = entry.name;
  if (!key || (name && (name.length > 96 || /[\\]|:\/\/|[\r\n]/.test(name))))
    return;
  if (count != null && (!Number.isSafeInteger(count) || count < 0)) return;
  return { key, ...(name && { name }), ...(count != null && { count }) };
}
