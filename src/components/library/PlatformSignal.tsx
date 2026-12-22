import {
  CheckCircle2,
  CircleAlert,
  CircleDashed,
  ShieldCheck,
  CircleX,
  type LucideIcon
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  serviceSignal,
  type Signal,
  type ServiceState
} from '@/lib/platformHealth';
import {
  serviceForUrl,
  extractorForUrl,
  restrictionForUrl
} from '@/data/platformIndex';
import {
  usePlatformHealth,
  usePlatformTime
} from '@/store/platformHealthStore';
import { SourceLabel } from '@/components/icons/SourceLabel';
import './platforms.css';

export const statusIcons: Record<ServiceState, LucideIcon> = {
  tested: CheckCircle2,
  watch: CircleAlert,
  down: CircleX,
  supported: ShieldCheck
};
let dates: Intl.DateTimeFormat;
let lastLanguage: string;
export function checkTime(time: number, language: string) {
  if (!dates || language !== lastLanguage) {
    lastLanguage = language;
    dates = new Intl.DateTimeFormat(language, {
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit'
    });
  }
  return dates.format(time);
}

export function StatusBadge({
  signal,
  variant = false
}: {
  signal: Signal;
  variant?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const Icon = statusIcons[signal.status];
  return (
    <span
      className="platform-badge"
      data-status={signal.status}
      title={
        signal.time
          ? t('directory.checked', {
              date: checkTime(signal.time, i18n.language)
            })
          : undefined
      }
    >
      <Icon aria-hidden />
      {variant && signal.reason === 'unavailable'
        ? t('platforms.modal.badge.broken')
        : t('directory.' + signal.reason)}
    </span>
  );
}

export function PlatformSignal({
  url,
  showUnknown = false,
  brief = false
}: {
  url: string;
  showUnknown?: boolean;
  brief?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const data = usePlatformHealth();
  const now = usePlatformTime();
  const service = serviceForUrl(url);
  const restriction = restrictionForUrl(url);
  if (restriction)
    return (
      <div className="platform-signal" data-status="down" role="status">
        <CircleX aria-hidden />
        <span>{t('directory.' + restriction)}</span>
      </div>
    );
  if (!service) {
    if (!showUnknown) return null;
    try {
      const parsed = new URL(url);
      if (
        parsed.username ||
        parsed.password ||
        !/^https?:$/.test(parsed.protocol)
      )
        return null;
    } catch {
      return null;
    }
    return (
      <div className="platform-signal" role="status">
        <CircleDashed aria-hidden />
        {t('directory.unlisted')}
      </div>
    );
  }
  const signal = serviceSignal(
    service,
    data,
    now,
    extractorForUrl(service, url)
  );
  if (brief && signal.status === 'supported') return null;
  const caution = signal.status === 'down' || signal.status === 'watch';
  return (
    <div className="platform-signal" data-status={signal.status} role="status">
      {!brief && <SourceLabel source={service.domain} />}
      <StatusBadge signal={signal} />
      {caution && <span>{t('directory.warning')}</span>}
      {signal.time && (
        <time dateTime={new Date(signal.time).toISOString()}>
          {checkTime(signal.time, i18n.language)}
        </time>
      )}
    </div>
  );
}
