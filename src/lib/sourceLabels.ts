import { PLATFORM_ENTRIES } from "@/data/platforms";

const GENERIC_TOKENS = new Set(["video", "videos", "live", "music", "news", "player", "media", "radio", "tv"]);

const normalizeToken = (value: string) => value.replace(/[^a-z0-9]+/g, "");

const PLATFORM_LOOKUP = new Map<string, string>();
const PLATFORM_PATTERNS = PLATFORM_ENTRIES.map((entry) => {
  const normalizedId = entry.id.toLowerCase();
  PLATFORM_LOOKUP.set(normalizedId, entry.name);

  const baseTokens = new Set<string>();
  baseTokens.add(normalizedId);
  baseTokens.add(entry.id.replace(/-/g, "").toLowerCase());
  baseTokens.add(normalizeToken(entry.name.toLowerCase()));

  const tokens = Array.from(baseTokens).filter(
    (token) => token.length >= 3 && !GENERIC_TOKENS.has(token)
  );

  if (tokens.length === 0) {
    return null;
  }

  return {
    label: entry.name,
    tokens
  };
}).filter((pattern): pattern is { label: string; tokens: string[] } => Boolean(pattern));

export const UNKNOWN_SOURCE_LABEL = "Inconnue";

export const detectSourceLabelFromUrl = (url?: string | null): string => {
  if (!url) {
    return UNKNOWN_SOURCE_LABEL;
  }

  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const normalizedUrl = url.toLowerCase();

    const matched = PLATFORM_PATTERNS.find((pattern) =>
      pattern.tokens.some(
        (token) => token.length >= 3 && (host.includes(token) || normalizedUrl.includes(token))
      )
    );

    if (matched) {
      return matched.label;
    }
  } catch (error) {
    console.warn("sourceLabels: unable to detect source from url", error);
  }

  return UNKNOWN_SOURCE_LABEL;
};

export const resolveSourceLabel = (source?: string | null, url?: string | null): string => {
  if (source && source !== "unknown") {
    const normalized = source.toLowerCase().trim();
    const directMatch =
      PLATFORM_LOOKUP.get(normalized) || PLATFORM_LOOKUP.get(normalizeToken(normalized));
    if (directMatch) {
      return directMatch;
    }
    if (normalized) {
      return normalized;
    }
  }

  return detectSourceLabelFromUrl(url);
};
