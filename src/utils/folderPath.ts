const INVALID_SEGMENT = /[\\/:*?"<>|]+/g;

const DEFAULT_NAME = 'Nouveau dossier';

export const sanitizeFolderName = (value: string): string => {
  const cleaned = value
    .replace(INVALID_SEGMENT, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 0 ? cleaned : DEFAULT_NAME;
};

const detectSeparator = (path: string): string => {
  if (path.includes('\\') && !path.includes('/')) {
    return '\\';
  }
  return '/';
};

const normalizeBasePath = (basePath: string, separator: string): string => {
  if (!basePath) {
    return '';
  }
  if (basePath === '/' || basePath === '\\') {
    return '/';
  }
  const rootMatch = basePath.match(/^[a-zA-Z]:[\\/]*$/);
  if (rootMatch) {
    const drive = rootMatch[0][0].toUpperCase();
    return `${drive}:${separator}`;
  }
  return basePath.replace(/[\\/]+$/, '');
};

export const splitFolderPath = (path: string): string[] =>
  path.split(/[\\/]+/).filter(Boolean);

export const composeFolderPath = (
  basePath: string,
  folderName: string
): { finalPath: string; sanitizedName: string } => {
  const sanitizedName = sanitizeFolderName(folderName);
  if (!basePath) {
    return { finalPath: sanitizedName, sanitizedName };
  }
  const separator = detectSeparator(basePath);
  const normalizedBase = normalizeBasePath(basePath, separator);
  if (!sanitizedName) {
    return {
      finalPath: normalizedBase || DEFAULT_NAME,
      sanitizedName: sanitizedName || DEFAULT_NAME
    };
  }
  const baseSegments = splitFolderPath(normalizedBase);
  const lastSegment = baseSegments.at(-1)?.toLowerCase();
  const candidate = sanitizedName.toLowerCase();
  if (lastSegment === candidate) {
    return { finalPath: normalizedBase, sanitizedName };
  }
  const needsSeparator =
    normalizedBase.length > 0 && !normalizedBase.endsWith(separator);
  const finalPath = `${normalizedBase}${needsSeparator ? separator : ''}${sanitizedName}`;
  return { finalPath, sanitizedName };
};

export const deriveBasePath = (
  fullPath: string
): { basePath: string; leaf: string; separator: string } => {
  if (!fullPath) {
    return { basePath: '', leaf: '', separator: '/' };
  }
  const separator = detectSeparator(fullPath);
  const trimmed = fullPath.replace(/[\\/]+$/, '');
  const lastSeparatorIndex = Math.max(
    trimmed.lastIndexOf('/'),
    trimmed.lastIndexOf('\\')
  );
  if (lastSeparatorIndex === -1) {
    return { basePath: '', leaf: trimmed, separator };
  }
  const leaf = trimmed.slice(lastSeparatorIndex + 1);
  let basePath = trimmed.slice(0, lastSeparatorIndex);
  if (/^[a-zA-Z]:$/.test(basePath)) {
    basePath = `${basePath}${separator}`;
  }
  if (fullPath.startsWith(separator) && !basePath.startsWith(separator)) {
    basePath = `${separator}${basePath}`;
  }
  return { basePath, leaf, separator };
};

export function isFolderNameValid(input: string, displayOnly = false) {
  const name = input.trim();
  if (!name || Array.from(name).some((char) => char.charCodeAt(0) < 32))
    return false;
  if (displayOnly) return true;
  return !/[\\/:*?"<>|]|\.$|^(?:con|prn|aux|nul|(?:com|lpt)[1-9])(?:\.|$)/i.test(
    name
  );
}

// Accept Windows absolute/UNC paths and POSIX paths for local development.
// A drive-relative path (C:Downloads) can resolve outside the chosen directory.
export function isAbsoluteFolderPath(input: string) {
  const path = input.trim();
  if (!path || /\p{Cc}/u.test(path)) return false;
  if (path.startsWith('/') && !path.startsWith('//')) return true;
  if (!/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(path)) return false;
  return !path
    .replace(/^[a-z]:/i, '')
    .split(/[\\/]/)
    .filter(Boolean)
    .some((part) => !isFolderNameValid(part) || part.endsWith(' '));
}
