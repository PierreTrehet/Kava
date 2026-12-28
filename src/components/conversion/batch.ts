import { create } from 'zustand';
import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { conversionPathKey } from '@/lib/conversion';
import { resultFor, type BatchSource } from '@/lib/conversionBatch';
import type { ConversionProfile } from '@/lib/ipc';
import { formatBytes } from '@/lib/mediaFormat';
import { useConversionStore } from '@/store/conversionStore';
import { useLibraryStore } from '@/store/libraryStore';

export type BatchRequest = {
  id: string;
  sources: BatchSource[];
  profile?: ConversionProfile;
  onSuccess?: () => void;
  onRelease?: () => void;
};
export const useBatch = create<{ request: BatchRequest | null }>(() => ({
  request: null
}));

export function openBatch(
  sources: BatchSource[],
  options: Partial<Omit<BatchRequest, 'id' | 'sources'>> = {}
) {
  if (!sources.length || useBatch.getState().request) return false;
  useBatch.setState({
    request: { id: crypto.randomUUID(), sources, ...options }
  });
  return true;
}

export function useBatchAlerts() {
  const { t, i18n } = useTranslation();
  useEffect(
    () =>
      useConversionStore.subscribe(({ completed }, previous) => {
        if (
          !previous.completed ||
          !completed ||
          previous.completed === completed
        )
          return;
        const old = new Set(previous.completed.map((job) => job.id));
        for (const job of completed) {
          if (old.has(job.id) || !resultFor(job).exceeded) continue;
          toast.warning(t('conversion.batch.exceeded'), {
            description: [
              job.output_path?.split(/[\\/]/).pop(),
              formatBytes(job.size_bytes!, i18n.language)
            ].join(' · ')
          });
        }
      }),
    [t, i18n]
  );
}

// Compare only on the PC. A phone receives no conversion details.
export function useExceededSize(ids: string[]) {
  const completed = useConversionStore((s) => s.completed);
  const items = useLibraryStore((s) => s.items);
  useEffect(() => {
    if (!completed) void useConversionStore.getState().refresh();
  }, [completed]);
  const overruns = useMemo(
    () =>
      new Map(
        (completed || []).flatMap((job) =>
          job.output_path && resultFor(job).exceeded
            ? [[conversionPathKey(job.output_path), job.size_bytes]]
            : []
        )
      ),
    [completed]
  );
  return useMemo(() => {
    if (!overruns.size) return [];
    const selected = new Set(ids);
    return items.filter((item) => {
      if (!item.path || !selected.has(item.id)) return false;
      const measured = overruns.get(conversionPathKey(item.path));
      return !!measured && (!item.sizeBytes || item.sizeBytes === measured);
    });
  }, [ids, items, overruns]);
}
