import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatBytes } from '@/lib/mediaFormat';
import { journalLine, messageKey, type JournalEntry } from './messages';
import type { Batch } from './model';

// Keep interpolated numbers, addresses and names together in RTL text.
export const isolate = (text: string) =>
  '\u2068' + text.replace(/[\u202a-\u202e\u2066-\u2069]/gu, '') + '\u2069';

export function useLinkLabels() {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  return useMemo(() => {
    const numbers = new Intl.NumberFormat(locale);
    const dates = new Intl.DateTimeFormat(locale, {
      dateStyle: 'short',
      timeStyle: 'short'
    });
    const number = (n: number) => numbers.format(n);
    const count = (key: string, n: number) =>
      t(key, { count: n, amount: number(n) });
    const titles = (n: number) => count('link.titles', n);
    const playlists = (n: number) => count('link.playlists', n);
    const files = (n: number) => count('link.files', n);
    const folders = (n: number) => count('link.folders', n);
    const date = (value: number | Date) => dates.format(value);
    const bytes = (value: number) => formatBytes(value, locale);
    const problem = (error: unknown, fallback = 'link.unavailable') => {
      const key = messageKey(error);
      return t(key && i18n.exists(key) ? key : fallback);
    };
    const log = (entry: JournalEntry) => {
      const parsed = journalLine(entry);
      if (!parsed || !i18n.exists(parsed.key)) return t('link.otherEvent');
      const n = parsed.count ?? 0;
      return t(parsed.key, {
        name: isolate(parsed.name ?? ''),
        amount: number(n),
        titles: titles(n)
      });
    };
    const batchLabel = (batch: Batch) => {
      if (batch.queuePosition != null) return t('link.continuation');
      if ('origin' in batch && batch.origin === 'chrome')
        return t('link.chromeSelection');
      if ('playlist' in batch && !batch.playlist)
        return t('link.mobileSelection');
      if ('generated' in batch && batch.generated) return t('link.pcSelection');
      return batch.title;
    };
    return {
      t,
      number,
      titles,
      playlists,
      folders,
      files,
      date,
      bytes,
      problem,
      log,
      batchLabel
    };
  }, [i18n, locale, t]);
}
