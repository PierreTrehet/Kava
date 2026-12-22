import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { serviceForSource } from '@/data/platformIndex';
import { SourceIcon } from './SourceIcon';

export function sourceText(source: string, t: TFunction) {
  if (!source || /^(?:unknown|generic|inconnue?)$/i.test(source))
    return t('library.sources.unknown');
  if (/^local$/i.test(source)) return t('library.sources.local');
  if (/^(?:podcast rss|rss)$/i.test(source))
    return t('platforms.major.rss.label');
  return serviceForSource(source)?.name ?? source;
}

export function SourceLabel({ source }: { source: string }) {
  const { t } = useTranslation();
  const label = sourceText(source, t);
  return (
    <span className="source-label" title={label}>
      <SourceIcon source={source} />
      <bdi className="truncate">{label}</bdi>
    </span>
  );
}
