import { useState } from 'react';
import { Globe2, HardDrive, Rss } from 'lucide-react';
import { serviceForSource } from '@/data/platformIndex';

// These publishers supply a white/transparent mark. Give it a dark surface.
const lightMarks = new Set([
  'daystar.tv',
  'iwara.tv',
  'polsatgo.pl',
  'rokfin.com'
]);
export function SourceIcon({
  source,
  className = '',
  fallback = false
}: {
  source: string;
  className?: string;
  fallback?: boolean;
}) {
  const service = serviceForSource(source);
  const logo = service?.logo;
  const light = service && lightMarks.has(service.domain);
  const [failed, setFailed] = useState<string>();
  const classes = 'source-mark ' + className;
  if (logo && failed !== logo)
    return (
      <img
        src={logo}
        alt=""
        aria-hidden="true"
        className={classes}
        data-light-mark={light || undefined}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(logo)}
      />
    );
  if (/^(?:podcast rss|rss)$/i.test(source))
    return <Rss className={classes + ' rss-mark'} aria-hidden />;
  if (fallback && /^local$/i.test(source))
    return <HardDrive className={classes} aria-hidden />;
  return fallback ? <Globe2 className={classes} aria-hidden /> : null;
}
