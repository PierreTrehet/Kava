import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useLibraryStore } from '@/store/libraryStore';
import { formatBytes } from '@/lib/mediaFormat';
import { isRemote } from '@/lib/hybrid';
import { cost, findCopy, candidate } from '@/lib/onlineMedia';
import type { AnalyzeMeta, DownloadPlan } from './types';
import {
  DeliveryOptions,
  Destinations,
  planChoice,
  useTransferSpace,
  type Delivery
} from './DeliveryOptions';

type Target = 'audio' | 'video';
const target = (plan: DownloadPlan): Target =>
  plan.format.kind === 'audio' ? 'audio' : 'video';

export function existingCopy(
  meta: AnalyzeMeta,
  url: string,
  kind: Target,
  items = useLibraryStore.getState().items
) {
  try {
    const item = findCopy(candidate(meta, kind, url), items);
    return item && !isRemote(item) ? item : undefined;
  } catch {
    return;
  }
}

function totals(meta: AnalyzeMeta, plans: DownloadPlan[], kind: Target) {
  const tracks = plans.filter((p) => target(p) === kind);
  let bytes = 0,
    unknown = 0,
    approximate = false;
  for (const plan of tracks) {
    const size = cost(meta, plan);
    bytes += size.bytes;
    unknown += size.unknown;
    approximate ||= size.approximate;
  }
  return {
    bytes,
    unknown,
    approximate,
    count: tracks.length,
    merging: tracks.some((p) => !!p.audioId || !!p.isConversion)
  };
}

export function ExpertDelivery({
  url,
  meta,
  plans,
  selected,
  value,
  change,
  disabled,
  onFinish
}: {
  url: string;
  meta: AnalyzeMeta;
  plans: Record<string, DownloadPlan | null>;
  selected: string[];
  value: Delivery;
  change: (value: Delivery) => void;
  disabled: boolean;
  onFinish: () => void;
}) {
  const { t, i18n } = useTranslation();
  const items = useLibraryStore((s) => s.items);
  const chosen = useMemo(
    () => selected.flatMap((id) => (plans[id] ? [plans[id]] : [])),
    [selected, plans]
  );
  const one = chosen.length === 1 ? chosen[0] : undefined;
  const kinds = new Set(
    (chosen.length ? chosen : Object.values(plans))
      .filter((p) => p !== null)
      .map(target)
  );
  const kind: Target = kinds.has('audio') ? 'audio' : 'video';
  const folders = value.folders ?? {};
  const forKind = { ...value, folderId: folders[kind] };
  const update = (next: Delivery) =>
    change({
      ...next,
      folderId: undefined,
      folders: { ...folders, [kind]: next.folderId }
    });
  const audio = totals(meta, chosen, 'audio'),
    video = totals(meta, chosen, 'video');
  const audioSpace = useTransferSpace(
    'audio',
    folders.audio,
    audio.bytes,
    audio.merging,
    !!audio.count && !one
  );
  const videoSpace = useTransferSpace(
    'video',
    folders.video,
    video.bytes,
    video.merging,
    !!video.count && !one
  );
  const short = [audioSpace, videoSpace].some(
    (s) => s && s.available != null && s.available < s.required
  );
  const copies = useMemo(
    () =>
      [
        audio.count && existingCopy(meta, url, 'audio', items),
        video.count && existingCopy(meta, url, 'video', items)
      ].filter(Boolean),
    [meta, url, items, audio.count, video.count]
  );
  const blocked = short || (!!copies.length && !value.allowVersion);
  useEffect(() => {
    if (!one && !!value.blocked !== blocked) change({ ...value, blocked });
  }, [one, value, change, blocked]);

  if (one)
    return (
      <DeliveryOptions
        expert
        url={url}
        meta={meta}
        choice={planChoice(one)}
        value={forKind}
        change={update}
        disabled={disabled}
        onFinish={onFinish}
      />
    );
  const bytes = (n: number) => formatBytes(n, i18n.language);
  return (
    <div className="delivery-options">
      <Destinations
        kind={kind}
        value={forKind}
        disabled={disabled}
        onChange={update}
        pair={
          kinds.size > 1
            ? { folders, change: (next) => change({ ...value, folders: next }) }
            : undefined
        }
      />
      {(
        [
          [audio, audioSpace, 'audio'],
          [video, videoSpace, 'video']
        ] as const
      ).map(([summary, space, type]) =>
        summary.count ? (
          <p key={type} className="k-muted k-text">
            {[
              t('common.labels.' + type) + ' × ' + summary.count,
              summary.bytes
                ? (summary.approximate ? '≈ ' : '') + bytes(summary.bytes)
                : null,
              summary.unknown
                ? t('intake.unknownSizes', { n: summary.unknown })
                : null,
              space && summary.bytes
                ? t('intake.spaceRequired', { size: bytes(space.required) })
                : null,
              space?.available != null
                ? t('intake.spaceFree', { size: bytes(space.available) })
                : null
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        ) : null
      )}
      {short && <p role="alert">{t('intake.shortMany')}</p>}
      {!!copies.length && (
        <div className="delivery-existing">
          <strong>
            {t('intake.knownCopy')} ·{' '}
            {copies.map((c) => c && t('common.labels.' + c.kind)).join(' / ')}
          </strong>
          <button
            type="button"
            className="k-button"
            disabled={disabled}
            aria-pressed={!!value.allowVersion}
            onClick={() =>
              change({ ...value, allowVersion: !value.allowVersion })
            }
          >
            {t(
              value.allowVersion
                ? 'intake.cancelVersion'
                : 'intake.otherVersion'
            )}
          </button>
        </div>
      )}
    </div>
  );
}
