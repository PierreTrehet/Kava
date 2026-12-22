export function formatTime(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = String(Math.floor(total / 60) % 60);
  const prefix = hours ? hours + ':' + minutes.padStart(2, '0') : minutes;
  return prefix + ':' + String(total % 60).padStart(2, '0');
}

export function formatDuration(seconds?: number): string {
  return seconds && seconds > 0 && Number.isFinite(seconds) ? formatTime(seconds) : '--';
}

export function searchText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

const formats = new Map<string, Intl.NumberFormat>();
function quantity(value: number, unit: string, locale: string) {
  const key = locale + '/' + unit;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, {
      style: 'unit',
      unit,
      unitDisplay: 'short',
      maximumFractionDigits: 1
    });
    formats.set(key, format);
  }
  return format.format(value);
}

export function formatTotalDuration(seconds: number, locale: string) {
  if (seconds < 3600) return formatTime(seconds);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  if (hours >= 24) {
    return [
      quantity(Math.floor(hours / 24), 'day', locale),
      hours % 24 && quantity(hours % 24, 'hour', locale)
    ]
      .filter(Boolean)
      .join(' ');
  }
  return [quantity(hours, 'hour', locale), minutes && quantity(minutes, 'minute', locale)]
    .filter(Boolean)
    .join(' ');
}

export function formatBytes(bytes: number, locale: string): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'];
  const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  let index = 0;
  while (index < units.length - 1 && value >= 1000 ** (index + 1)) index++;
  return quantity(value / 1000 ** index, units[index], locale);
}
