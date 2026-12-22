import { i18n } from '@/lib/i18n';
import type { LibraryEntry } from '@/store/libraryStore';

type MediaLabels = {
  title: string;
  subtitle: string;
};

const normalize = (value?: string | null) => value?.trim() ?? '';

export const deriveMediaLabels = (entry: LibraryEntry): MediaLabels => {
  const name = normalize(entry.title);
  const title =
    !name || name === 'Sans titre' ? i18n.t('common.labels.untitled') : name;
  const by = normalize(entry.uploader);
  const subtitle = by === 'Inconnu' ? i18n.t('common.labels.unknown') : by;

  return {
    title,
    subtitle
  };
};
