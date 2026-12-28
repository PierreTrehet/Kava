import { i18n } from './i18n';
import type { TransferText } from './transferReport';

type MessageKey = Parameters<TransferText>[0];

// Most of the existing native commands still report messages as text. Map
// only known outcomes. Keep unrelated library errors intact for their callers.
const known = new Map<string, MessageKey>([
  ['RETRY_UNAVAILABLE', 'retryUnavailable'],
  ['Choisissez un dossier adapté au type de média.', 'invalidFolder'],
  [
    'La playlist a été retirée. Choisissez une autre destination.',
    'invalidList'
  ],
  ['Playlist introuvable', 'invalidList'],
  ['Une copie ou un transfert existe déjà pour ce titre.', 'alreadyExists'],
  ['Limite de 50 profils atteinte.', 'maxProfiles'],
  [
    'Profil invalide. Vérifiez le nom, le format et la qualité.',
    'invalidProfile'
  ],
  [
    'Choisissez une destination disponible pour ce format.',
    'chooseDestination'
  ],
  [
    'Ce dossier a été retiré ou ne correspond pas au type de média.',
    'invalidFolder'
  ],
  ['Playlist absente.', 'invalidList'],
  ['Playlist introuvable.', 'invalidList'],
  ['Sélection non classée.', 'unclassified'],
  ['Flux supérieur à 4 Mio.', 'feedLarge'],
  ['Ce flux nécessite un encodage UTF-8.', 'feedEncoding'],
  ['Déclaration XML externe refusée.', 'feedExternal'],
  ['Source XML externe refusée.', 'feedExternal'],
  ['Flux RSS ou Atom introuvable. Essayez le mode chaîne.', 'feedFormat'],
  ['Flux RSS ou Atom illisible.', 'feedFormat'],
  ['Flux inaccessible. Les épisodes connus ont été conservés.', 'feedAccess'],
  ['Le flux ne répond pas. Vos épisodes sont conservés.', 'feedAccess'],
  ['Vérifiez l’accès au flux ou réessayez plus tard.', 'feedAccess'],
  ['Lecture du flux interrompue.', 'feedAccess'],
  ['Redirection manquante.', 'redirect'],
  ['Redirection invalide.', 'redirect'],
  ['Redirection non sécurisée.', 'redirect'],
  ['Trop de redirections.', 'redirect'],
  ['Document supérieur à 16 Mio.', 'fileLarge'],
  ['Adresse de flux invalide.', 'invalidUrl'],
  ['Adresse invalide.', 'invalidUrl'],
  ['Adresse incomplète.', 'invalidUrl'],
  ['Port inconnu.', 'invalidUrl'],
  ['Choisissez une page Web sans identifiants.', 'public'],
  ['Une adresse Web publique est nécessaire.', 'public'],
  ['Le média doit être accessible depuis une adresse Web publique.', 'public'],
  [
    'Ce flux est temporaire. Enregistrez la page qui contient le média.',
    'temporary'
  ],
  ['Le serveur ne répond pas.', 'server'],
  ['Serveur introuvable.', 'server'],
  ['Connexion au média impossible.', 'server'],
  ['Copie locale introuvable.', 'noLocalCopy'],
  ['Ce lien ne figure plus dans la bibliothèque.', 'noLink'],
  ['Cette page est déjà associée à un autre titre.', 'linkConflict'],
  ['Une autre fiche possède déjà ce lien.', 'linkConflict'],
  ['Terminez ou annulez le transfert avant de modifier le lien.', 'linkBusy'],
  [
    'Une copie ou un transfert existe déjà. Consultez la file.',
    'alreadyExists'
  ],
  ['Choisissez deux heures distinctes.', 'sameTime'],
  [
    'Choisissez un débit de 16 à 1 048 576 Kio/s ou 0 pour le désactiver.',
    'rateBounds'
  ],
  ['Ce transfert n’est plus en attente.', 'notWaiting']
]);

export const transferText: TransferText = (key, values) =>
  i18n.t('intake.' + key, values ?? {});

export function messageOf(error: unknown): string {
  const value =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : '';
  if (!value) return i18n.t('manager.actionFailed');
  const key = known.get(value);
  if (key) return transferText(key);
  if (/^[A-Z_]+$/.test(value) && i18n.exists('downloads.issues.' + value)) {
    return i18n.t('downloads.issues.' + value);
  }
  return value;
}
