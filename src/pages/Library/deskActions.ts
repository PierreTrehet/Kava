import type { TFunction } from 'i18next';
import type { LibraryEntry as Media } from '@/store/libraryStore';
import type { Playlist } from '@/store/playlistStore';
import type { Destination } from '@/store/libraryNavigation';
import type { DeskRequest } from '@/store/deskStore';
import { formatDuration } from '@/lib/mediaFormat';
export type DeskTools = {
  request: DeskRequest;
  items: Media[];
  index: Map<string, Media>;
  lists: Playlist[];
  go: (to: Destination) => void;
  close: () => void;
  play: (items: Media[], at?: number) => void;
  reveal: (id: string) => void;
  manage: (ids: string[]) => void;
  transfer: (id: string) => void;
  analyze: (url: string) => void;
};
export function durationLabel(items: Media[], t: TFunction) {
  const unknown = items.filter((e) => !e.durationSec).length;
  const duration = items.reduce((n, e) => n + (e.durationSec ?? 0), 0);
  return [
    items.length === 1
      ? t('desk.oneItem')
      : t('desk.numItems', { n: items.length }),
    formatDuration(duration),
    unknown ? t('desk.noDuration', { n: unknown }) : ''
  ]
    .filter(Boolean)
    .join(' · ');
}
