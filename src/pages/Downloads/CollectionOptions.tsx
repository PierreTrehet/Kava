import { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '@/lib/mediaFormat';
import { invokeCommand } from '@/lib/invokeCommand';
import { stablePage } from '@/lib/hybrid';
import {
  blockedEntry,
  collectionDiff,
  summarizeCollection,
  type Collection,
  type EntryKey
} from '@/lib/collections';
import { useLibraryStore } from '@/store/libraryStore';
import { usePlaylistStore } from '@/store/playlistStore';
import type { DownloadQuality } from '@/store/preferencesStore';
import type { Destination } from '@/lib/onlineMedia';
import { Destinations, useTransferSpace } from './DeliveryOptions';

function mockSources(): Record<string, Collection> {
  try {
    return JSON.parse(localStorage.getItem('kava.collections') ?? '{}');
  } catch {
    return {};
  }
}
function page(raw: string) {
  const canonical = stablePage(raw);
  if (!canonical) return '';
  const url = new URL(canonical);
  if (url.hostname.endsWith('youtube.com') && url.searchParams.has('list'))
    return 'youtube:' + url.searchParams.get('list');
  return canonical;
}
export const collections = () =>
  invokeCommand<Collection[]>('intake_collections', {}, () =>
    Object.values(mockSources())
  );
export const associate = (url: string, playlistId: string, ids: string[]) =>
  invokeCommand<void>(
    'intake_link_collection',
    { url, playlistId, ids },
    () => {
      const saved = mockSources();
      const key = page(url);
      if (!key) return;
      saved[key] = {
        url,
        playlistId,
        order: [...new Set([...(saved[key]?.order ?? []), ...ids])]
      };
      localStorage.setItem('kava.collections', JSON.stringify(saved));
    }
  );
export function useCollection(
  url: string,
  active: boolean,
  entries: EntryKey[],
  selected: Record<string, boolean>,
  kind: 'audio' | 'video',
  quality: DownloadQuality,
  folderId?: string
) {
  const [link, setLink] = useState<Collection>();
  const all = useLibraryStore((s) => s.items);
  const lists = usePlaylistStore((s) => s.playlists);
  const current = lists.find((p) => p.id === link?.playlistId);
  useEffect(() => {
    let alive = true;
    setLink(undefined);
    if (active)
      void invokeCommand<Collection | null>(
        'intake_collection',
        { url },
        () => mockSources()[page(url)] ?? null
      )
        .then((row) => {
          if (alive && row) setLink(row);
        })
        .catch(() => {});
    return () => {
      alive = false;
    };
  }, [url, active]);
  const diff = useMemo(() => {
    if (!active || !current || !link) return;
    const ids = new Set(link.order);
    const previous = all.filter(
      (v) => ids.has(v.id) && v.kind === kind && current.itemIds.includes(v.id)
    );
    return collectionDiff(url, previous, entries);
  }, [all, current, link, entries, active, url, kind]);
  const size = useMemo(
    () =>
      summarizeCollection(
        entries
          .filter((v) => selected[v.key] && !blockedEntry(v.entry))
          .map((e) => e.entry),
        kind,
        quality
      ),
    [entries, selected, kind, quality]
  );
  const space = useTransferSpace(
    kind,
    folderId,
    size.bytes,
    size.merging,
    active
  );
  return {
    link,
    current,
    diff,
    size,
    space,
    blocked: !!(
      space &&
      space.available != null &&
      space.required > space.available
    )
  };
}
export function CollectionOptions({
  report,
  kind,
  selection,
  destination,
  onChange,
  count,
  busy,
  single = false,
  save
}: {
  report: ReturnType<typeof useCollection>;
  kind: 'audio' | 'video';
  selection: (keys: string[]) => void;
  destination: Destination;
  onChange: (value: Destination) => void;
  count: number;
  busy: boolean;
  single?: boolean;
  save: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { current, diff, size, space, blocked } = report;
  const bytes = (v: number) => formatBytes(v, i18n.language);
  return (
    <div className="delivery-options">
      {current && diff && (
        <section className="delivery-existing">
          <strong dir="auto">{current.name}</strong>
          <span>
            {t('intake.collectionDiff', {
              common: diff.common.length,
              added: diff.added.length,
              missing: diff.missing.length
            })}
          </span>
          <button
            className="k-button"
            disabled={busy || !diff.added.length}
            onClick={() => selection(diff.added)}
          >
            {t('intake.selectNew')}
          </button>
          {!!diff.missing.length && (
            <details>
              <summary>{t('intake.retained')}</summary>
              {diff.missing.map((t) => (
                <p dir="auto" key={t.id}>
                  {t.title}
                </p>
              ))}
            </details>
          )}
        </section>
      )}
      <Destinations
        kind={kind}
        collection={!single}
        value={destination}
        onChange={onChange}
        disabled={busy}
      />
      <div className="k-wrap">
        <button className="k-button" disabled={busy || !count} onClick={save}>
          {t('intake.addLinks')}
        </button>
        <span className="k-muted">
          {[
            size.bytes
              ? (size.approximate ? '≈ ' : '') + bytes(size.bytes)
              : t('intake.sizeUnknown'),
            size.unknown ? t('intake.unknownSizes', { n: size.unknown }) : '',
            space && size.bytes
              ? t('intake.spaceRequired', { size: bytes(space.required) })
              : '',
            space?.available != null
              ? t('intake.spaceFree', { size: bytes(space.available) })
              : ''
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>
      {count > 0 && (
        <p>
          {[
            size.target
              ? t('intake.target', {
                  value: size.target + (kind === 'video' ? 'p' : ' kb/s')
                })
              : t('intake.best'),
            size.lower ? t('intake.below', { n: size.lower }) : '',
            size.higher ? t('intake.above', { n: size.higher }) : '',
            size.silent ? t('intake.noSound', { n: size.silent }) : '',
            size.unknownQuality
              ? t('intake.unknownQuality', { n: size.unknownQuality })
              : ''
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
      {blocked && <p role="alert">{t('intake.shortMany')}</p>}
    </div>
  );
}
