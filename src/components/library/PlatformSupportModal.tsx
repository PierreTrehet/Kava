import { PanelContent } from '@/components/dialogs/PanelContent';
import { useDeferredValue, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  ChevronDown,
  Globe2,
  RefreshCw,
  Search,
  X,
  ArrowRight,
  Rss,
  Activity,
  CheckCircle2,
  CircleDashed,
  LoaderCircle
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import {
  MAJOR_PLATFORMS,
  engineVersion,
  searchPlatforms
} from '@/data/platforms';
import {
  SERVICES,
  serviceForUrl,
  serviceForSource,
  serviceForExtractor,
  extractorForUrl,
  restrictionForUrl,
  type Service
} from '@/data/platformIndex';
import {
  checkPlatforms,
  usePlatformHealth,
  usePlatformTime,
  setAutomaticProbes,
  samples,
  probePlatforms
} from '@/store/platformHealthStore';
import {
  serviceSignal,
  directoryReport,
  fresh,
  type ServiceState,
  type Signal
} from '@/lib/platformHealth';
import { searchText } from '@/lib/mediaFormat';
import { hasPlatformEngine } from '@/lib/platformChecks';
import { SourceIcon } from '@/components/icons/SourceIcon';
import {
  checkTime,
  statusIcons,
  StatusBadge,
  PlatformSignal
} from './PlatformSignal';

const featured = MAJOR_PLATFORMS.map(({ id }) => serviceForSource(id)).filter(
  (s): s is Service => !!s
);
const featuredSet = new Set(featured);
const filterNames = ['all', 'supported', 'watch', 'down'] as const;
type Filter = ServiceState | 'all';
type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUseLink: (url: string) => void;
};

function label(service: Service, t: TFunction) {
  return service.domain === 'x.com'
    ? t('platforms.major.twitter.label')
    : service.name;
}
const typeLabels: Record<string, string> = {
  user: 'directory.profile',
  folder: 'library.page.labels.folder',
  story: 'directory.story',
  tag: 'directory.tag',
  sound: 'directory.sound',
  playlist: 'common.labels.playlist',
  video: 'common.labels.video',
  videos: 'common.labels.video',
  audio: 'common.labels.audio',
  broadcast: 'directory.live',
  stream: 'directory.live',
  live: 'directory.live',
  search: 'manager.searchShort',
  search_url: 'directory.labels.searchUrl',
  artist: 'manager.artist',
  singer: 'manager.artist',
  favorites: 'manager.favorites',
  history: 'workspace.history',
  episodes: 'directory.labels.episode',
  collection: 'directory.labels.collections',
  clips: 'directory.labels.clips',
  clip: 'directory.labels.clips',
  player: 'directory.labels.embed',
  events: 'directory.labels.event',
  show: 'directory.labels.program',
  song: 'directory.labels.track',
  watch: 'directory.labels.videoPage',
  ondemand: 'directory.labels.vod',
  watchlater: 'directory.labels.watchLater',
  notif: 'directory.labels.notices',
  permalink: 'directory.labels.link',
  redirects: 'directory.labels.redirect',
  shortener: 'directory.labels.redirect',
  set: 'common.labels.playlist',
  related: 'manager.similar',
  trackstation: 'directory.labels.radio'
};
const sharedLabels = new Set([
  'channel',
  'embed',
  'series',
  'season',
  'episode',
  'program',
  'article',
  'radio',
  'album',
  'podcast',
  'track',
  'clips',
  'collections',
  'vod',
  'event',
  'group',
  'course',
  'movie',
  'effect',
  'ads',
  'likes',
  'subscriptions',
  'recommended',
  'notices',
  'tab',
  'consent',
  'redirect',
  'weekly',
  'category',
  'link',
  'review'
]);
const brandTypes: Record<string, string> = {
  adobetv: 'Adobe TV',
  adobeconnect: 'Adobe Connect',
  instagramios: 'Instagram · iOS',
  youtubeytbe: 'youtu.be',
  'vm.tiktok': 'vm.tiktok.com',
  'youtube:music:search_url': 'YouTube Music',
  'twitter:amplify': 'X Amplify',
  'twitter:spaces': 'X Spaces',
  'twitter:card': 'X Cards',
  'twitter:shortener': 't.co',
  'facebook:reel': 'Reels',
  'linkedin:learning': 'LinkedIn Learning',
  'vimeo:pro': 'Vimeo Pro'
};
function variantLabel(id: string, service: Service, t: TFunction) {
  if (brandTypes[id]) return brandTypes[id];
  if (id === 'murrtubeuser' || id === 'yappyprofile')
    return t('directory.profile');
  if (id === 'thechosengroup') return t('directory.labels.group');
  if (
    id === 'nbcolympics' ||
    id === 'thechosen' ||
    id === 'murrtube' ||
    id === 'yappy'
  )
    return t('common.labels.video');
  if (id === 'youtube:shorts:pivot:audio')
    return 'YouTube Shorts · ' + t('common.labels.audio');
  if (id === 'linkedin:learning:course')
    return 'LinkedIn Learning · ' + t('directory.labels.course');
  if (id === 'youtubelivestreamembed')
    return [t('directory.live'), t('directory.labels.embed')].join(' · ');
  if (id === 'facebookredirecturl') return t('directory.labels.redirect');
  if (id.endsWith('embed') || id === 'facebookpluginsvideo')
    return t('directory.labels.embed');
  const variants = id.split(':').slice(1);
  if (!variants.length) {
    if (
      service.extractors.length === 1 ||
      id === service.name.toLowerCase() ||
      id === 'twitter'
    )
      return t('directory.standard');
    return id.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
  }
  return variants
    .map((part) => {
      if (typeLabels[part]) return t(typeLabels[part]);
      if (sharedLabels.has(part)) return t('directory.labels.' + part);
      return part.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase());
    })
    .join(' · ');
}
function findServices(term: string, sorted: Service[]) {
  if (!term) return sorted;
  const url = /^https?:\/\//i.test(term);
  const direct = url ? serviceForUrl(term) : serviceForSource(term);
  if (url || term.toLowerCase() === 'x') return direct ? [direct] : [];
  const q = searchText(term);
  const found = sorted.filter(
    (s) =>
      searchText(s.name).includes(q) ||
      s.domain.includes(q) ||
      s.extractors.some((id) => id.includes(q))
  );
  const matches = new Set(direct ? [direct] : []);
  if (q === 'rss' || q === 'podcast' || q === 'podcasts rss') {
    for (const s of sorted)
      if (s.extractors.some((id) => id.includes('podcast'))) matches.add(s);
  }
  for (const s of found) matches.add(s);
  if (!matches.size && q.length >= 3) {
    for (const r of searchPlatforms(term, 60)) {
      const service = serviceForExtractor(r.name);
      if (service) matches.add(service);
    }
  }
  return [...matches];
}
function Variants({
  service,
  at,
  chosen
}: {
  service: Service;
  at: number;
  chosen?: string;
}) {
  const { t } = useTranslation();
  const health = usePlatformHealth();
  return (
    <div className="service-variants">
      <small>{t('directory.types')}</small>
      {service.extractors.map((id) => {
        const signal = serviceSignal(service, health, at, id);
        return (
          <div key={id} data-match={chosen === id}>
            <span title={id}>{variantLabel(id, service, t)}</span>
            <StatusBadge signal={signal} variant />
          </div>
        );
      })}
    </div>
  );
}
function ServiceRow({
  service,
  signal,
  success,
  expanded,
  toggle,
  at,
  chosen
}: {
  service: Service;
  signal: Signal;
  success?: Signal;
  expanded: boolean;
  toggle: () => void;
  at: number;
  chosen?: string;
}) {
  const { t } = useTranslation();
  return (
    <li className="service-row">
      <button type="button" aria-expanded={expanded} onClick={toggle}>
        <SourceIcon source={service.domain} fallback />
        <span className="min-w-0">
          <strong className="block truncate" dir="auto">
            {label(service, t)}
          </strong>
          <small className="block truncate" dir="ltr">
            {service.domain}
          </small>
        </span>
        <span className="service-badges">
          {success && signal.status !== 'tested' && (
            <StatusBadge signal={success} />
          )}
          <StatusBadge signal={signal} />
        </span>
        <ChevronDown aria-hidden className="service-expand" />
      </button>
      {expanded && <Variants service={service} at={at} chosen={chosen} />}
    </li>
  );
}

function QuickTest({
  at,
  showService
}: {
  at: number;
  showService: (value: string) => void;
}) {
  const health = usePlatformHealth();
  const { t, i18n } = useTranslation();
  return (
    <section
      id="platform-probe"
      className="platform-probe"
      aria-label={t('directory.quick')}
      aria-busy={health.probing}
    >
      <p>{t('directory.probeInfo')}</p>
      <div role="status" className="probe-results">
        {health.probing ? (
          <span>{t('directory.checking')}</span>
        ) : (
          !!fresh(health.lastProbe, at, 'probe') &&
          health.lastProbe && (
            <>
              <span>
                {t('directory.checked', {
                  date: checkTime(health.lastProbe, i18n.language)
                })}
              </span>
              <ul>
                {samples.map((id) => {
                  const ok = health.passed?.includes(id);
                  const Icon = ok ? CheckCircle2 : CircleDashed;
                  return (
                    <li key={id} data-status={ok ? 'tested' : 'inconclusive'}>
                      <button
                        type="button"
                        onClick={() =>
                          showService(serviceForSource(id)?.name ?? id)
                        }
                      >
                        <Icon aria-hidden />
                        <strong>{serviceForSource(id)?.name}</strong>{' '}
                        {t(ok ? 'directory.probe' : 'directory.inconclusive')}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {serviceSignal(
                serviceForSource('instagram')!,
                health,
                at,
                'instagram:user'
              ).status === 'down' && (
                <button
                  type="button"
                  className="probe-caveat"
                  onClick={() => showService('Instagram')}
                >
                  {t('directory.instagramProfiles')} <ArrowRight aria-hidden />
                </button>
              )}
            </>
          )
        )}
      </div>
      <div className="k-line">
        <label>
          <input
            type="checkbox"
            checked={health.autoProbe}
            onChange={(event) => setAutomaticProbes(event.target.checked)}
          />
          {t('directory.autoProbe')}
        </label>
        <button
          type="button"
          className="k-button primary"
          disabled={health.probing}
          onClick={() => void probePlatforms()}
        >
          {t('directory.startProbe')}
        </button>
      </div>
    </section>
  );
}

export function PlatformSupportModal({ open, onOpenChange, onUseLink }: Props) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  const [quickOpen, setQuickOpen] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [limit, setLimit] = useState(36);
  const [selected, setSelected] = useState<string | null>(null);
  const health = usePlatformHealth();
  const now = usePlatformTime();
  const term = useDeferredValue(query.trim());
  const all = useMemo(() => {
    const compare = new Intl.Collator(i18n.language, {
      sensitivity: 'base',
      numeric: true
    });
    return [...SERVICES].sort((a, b) =>
      compare.compare(label(a, t), label(b, t))
    );
  }, [i18n.language, t]);
  const matches = useMemo(() => findServices(term, all), [term, all]);
  const { counts, checks } = useMemo(
    () => directoryReport(matches, health, now),
    [matches, health, now]
  );
  const engine = hasPlatformEngine();
  const currentProbe = !!fresh(health.lastProbe, now, 'probe');
  const landing = filter === 'all' && !term;
  const results = useMemo(
    () =>
      matches.filter((service) =>
        landing
          ? !featuredSet.has(service)
          : filter === 'tested'
            ? Boolean(checks.get(service)?.success)
            : filter === 'all' || checks.get(service)?.availability === filter
      ),
    [matches, filter, landing, checks]
  );
  const direct = serviceForUrl(query.trim());
  const restricted = term === query.trim() && restrictionForUrl(term);
  const useLink = !!direct && !restricted && term === query.trim();
  const checked = health.localTime;
  const displayCount = (n: number) => n.toLocaleString(i18n.language);
  const coverage =
    health.recognition && !health.localFailed
      ? t('directory.coverage', {
          matched: displayCount(health.recognition.matched),
          embedded: displayCount(health.recognition.embedded)
        })
      : t('directory.local') + ' · yt-dlp ' + engineVersion;
  const lastCheck = health.busy
    ? t('directory.checking')
    : health.remoteFailed || health.localFailed
      ? t('directory.offline')
      : checked
        ? t('directory.checked', { date: checkTime(checked, i18n.language) })
        : '';
  const search = (value: string, focus = false) => {
    setQuery(value);
    setLimit(36);
    setSelected(null);
    if (filter === 'tested' || /^https?:\/\//i.test(value.trim()))
      setFilter('all');
    if (focus) {
      setFilter('all');
      field.current?.focus();
    }
  };
  const refresh = () => void checkPlatforms(true, true);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="k-shade" />
        <PanelContent
          className="k-panel modal platform-directory"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            field.current?.focus();
          }}
        >
          <header>
            <div>
              <Dialog.Title className="k-subtitle">
                <Globe2 aria-hidden />
                {t('downloads.page.supportButton')}
              </Dialog.Title>
              <Dialog.Description className="k-muted">
                {t('directory.info')}
              </Dialog.Description>
            </div>
            <Dialog.Close
              className="k-icon"
              aria-label={t('common.actions.close')}
            >
              <X />
            </Dialog.Close>
          </header>
          <div className="platform-toolbar">
            <div className="k-search">
              <Search aria-hidden />
              <input
                type="search"
                value={query}
                ref={field}
                maxLength={4096}
                onChange={(e) => search(e.target.value)}
                aria-label={t('platforms.modal.searchPlaceholder')}
                placeholder={t('directory.search')}
                autoComplete="off"
                spellCheck={false}
                dir="auto"
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    useLink &&
                    !event.nativeEvent.isComposing
                  )
                    onUseLink(query.trim());
                }}
              />
              {query && (
                <button
                  type="button"
                  className="k-icon"
                  aria-label={t('workspace.clearSearch')}
                  onClick={() => search('', true)}
                >
                  <X />
                </button>
              )}
            </div>
            {engine && (
              <button
                type="button"
                className="k-button platform-run"
                onClick={refresh}
                disabled={health.busy}
                title={t('directory.update')}
                aria-label={t('directory.verifyAll', {
                  total: displayCount(all.length)
                })}
              >
                <RefreshCw
                  aria-hidden
                  className={health.busy ? 'animate-spin' : ''}
                />
                {t('directory.verifyAll', { total: displayCount(all.length) })}
              </button>
            )}
          </div>
          <div className="platform-overview">
            <div
              className="platform-metrics"
              role="group"
              aria-label={t('downloads.detail.info.state')}
            >
              {filterNames.map((type) => {
                const Icon = type === 'all' ? Globe2 : statusIcons[type];
                return (
                  <button
                    type="button"
                    key={type}
                    data-status={type}
                    aria-pressed={filter === type}
                    onClick={() => {
                      setFilter(type);
                      setLimit(36);
                      setSelected(null);
                    }}
                  >
                    <span>
                      <Icon aria-hidden />
                      <strong>
                        {counts[type].toLocaleString(i18n.language)}
                      </strong>
                    </span>
                    <span>{t('directory.' + type)}</span>
                  </button>
                );
              })}
            </div>
            <div className="platform-check" role="status">
              <span>{coverage}</span>
              <span>{lastCheck}</span>
            </div>
          </div>
          <div
            className="k-scroll platform-body"
            key={term + '-' + filter}
            aria-busy={term !== query.trim()}
          >
            {engine && !term && (
              <div className="platform-evidence">
                <div className="k-line">
                  <button
                    type="button"
                    className="k-button quiet quick-toggle"
                    aria-expanded={quickOpen}
                    aria-controls={quickOpen ? 'platform-probe' : undefined}
                    aria-label={t('directory.quick')}
                    onClick={() => setQuickOpen(!quickOpen)}
                  >
                    {health.probing ? (
                      <LoaderCircle className="animate-spin" />
                    ) : (
                      <Activity />
                    )}
                    {t('directory.quick')}
                    <span className="probe-count" role="status">
                      {currentProbe && !health.probing
                        ? t('directory.probeScore', {
                            passed: health.passed?.length ?? 0,
                            total: samples.length
                          })
                        : t('directory.probeScope', { total: samples.length })}
                    </span>
                    <ChevronDown aria-hidden />
                  </button>
                  {counts.tested > 0 && (
                    <button
                      type="button"
                      className="k-button quiet local-success"
                      data-status="tested"
                      aria-pressed={filter === 'tested'}
                      onClick={() => {
                        setFilter(filter === 'tested' ? 'all' : 'tested');
                        setLimit(36);
                        setSelected(null);
                      }}
                    >
                      <CheckCircle2 aria-hidden />
                      {t('directory.tested')}{' '}
                      <strong>{displayCount(counts.tested)}</strong>
                    </button>
                  )}
                </div>
                {quickOpen && (
                  <QuickTest
                    at={now}
                    showService={(name) => search(name, true)}
                  />
                )}
              </div>
            )}
            {restricted && <PlatformSignal url={term} />}
            {useLink && (
              <div className="platform-action">
                <PlatformSignal url={term} />
                <button
                  type="button"
                  className="k-button primary"
                  onClick={() => onUseLink(term)}
                >
                  {t('directory.use')}
                  <ArrowRight />
                </button>
              </div>
            )}
            {landing && (
              <>
                <div className="k-line platform-section">
                  <h3 className="k-minor">{t('directory.featured')}</h3>
                  <div className="platform-actions">
                    <button
                      type="button"
                      className="k-button quiet"
                      onClick={() => search('RSS', true)}
                    >
                      <Rss />
                      {t('platforms.major.rss.label')}
                    </button>
                  </div>
                </div>

                <div className="platform-picks">
                  {featured.map((service) => {
                    const { signal, success } = checks.get(service)!;
                    const Icon = statusIcons[signal.status];
                    return (
                      <button
                        type="button"
                        key={service.domain}
                        onClick={() => search(service.name, true)}
                        title={t('directory.' + signal.reason)}
                      >
                        <SourceIcon source={service.domain} fallback />
                        <span>{label(service, t)}</span>
                        <span className="platform-ticks">
                          {success && signal.status !== 'tested' && (
                            <CheckCircle2
                              className="platform-tick"
                              data-status="tested"
                              aria-label={t('directory.' + success.reason)}
                            />
                          )}
                          <Icon
                            data-status={signal.status}
                            className="platform-tick"
                            aria-label={t('directory.' + signal.reason)}
                          />
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            {results.length ? (
              <>
                <div className="k-line platform-section">
                  <h3 className="k-minor">
                    {landing ? t('directory.more') : t('workspace.results')}
                    <small>
                      {results.length.toLocaleString(i18n.language)}
                    </small>
                  </h3>
                </div>
                <ul className="service-list">
                  {results.slice(0, limit).map((service, index) => {
                    const expanded =
                      selected === service.domain ||
                      (selected === null &&
                        term !== '' &&
                        index === 0 &&
                        (direct === service ||
                          serviceForSource(term) === service ||
                          results.length === 1));
                    return (
                      <ServiceRow
                        key={service.domain}
                        service={service}
                        signal={checks.get(service)!.signal}
                        success={checks.get(service)!.success}
                        expanded={expanded}
                        at={now}
                        chosen={
                          direct === service
                            ? extractorForUrl(service, term)
                            : undefined
                        }
                        toggle={() =>
                          setSelected(expanded ? '' : service.domain)
                        }
                      />
                    );
                  })}
                </ul>
                {results.length > limit && (
                  <button
                    className="k-button service-next"
                    type="button"
                    onClick={() => setLimit((n) => n + 60)}
                  >
                    {t('manager.showMore')}
                    <ChevronDown />
                  </button>
                )}
              </>
            ) : restricted ? null : (
              <div className="k-empty" role="status">
                <Search aria-hidden />
                <strong>
                  {filter !== 'all'
                    ? t('manager.noResult')
                    : t('platforms.modal.noResults', {
                        query: term.slice(0, 60)
                      })}
                </strong>
                <p>{t('platforms.modal.noResultsHint')}</p>
                <button
                  type="button"
                  className="k-button"
                  onClick={() => search('', true)}
                >
                  {t('manager.clear')}
                </button>
              </div>
            )}
          </div>
        </PanelContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
