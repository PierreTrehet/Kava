import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/tauri";

const isDirectAssetUrl = (value: string) =>
  /^(https?:)?\/\//i.test(value) || value.startsWith("data:") || value.startsWith("blob:");

const fileAssetUrlCache = new Map<string, string>();
const dataUrlArtworkCache = new Map<string, string>();

export const resolveMediaAssetUrl = (path?: string | null) => {
  if (!path) {
    return null;
  }
  if (isDirectAssetUrl(path)) {
    return path;
  }
  const cached = fileAssetUrlCache.get(path);
  if (cached) {
    return cached;
  }
  try {
    const converted = convertFileSrc(path);
    fileAssetUrlCache.set(path, converted);
    return converted;
  } catch (error) {
    console.warn("media-assets: unable to convert file path", error);
    return path;
  }
};

export const useArtworkSource = (path?: string | null) => {
  const resolvedPath = resolveMediaAssetUrl(path);
  const cachedDataUrl =
    resolvedPath && resolvedPath.startsWith("data:")
      ? dataUrlArtworkCache.get(resolvedPath) ?? null
      : null;
  const [artworkSource, setArtworkSource] = useState<string | null>(
    cachedDataUrl ?? (resolvedPath && !resolvedPath.startsWith("data:") ? resolvedPath : null)
  );

  useEffect(() => {
    let isActive = true;

    if (!resolvedPath) {
      setArtworkSource(null);
      return undefined;
    }

    if (!resolvedPath.startsWith("data:")) {
      setArtworkSource(resolvedPath);
      return undefined;
    }

    const cached = dataUrlArtworkCache.get(resolvedPath);
    if (cached) {
      setArtworkSource(cached);
      return undefined;
    }

    const hydrateDataUrl = async () => {
      try {
        const response = await fetch(resolvedPath);
        const blob = await response.blob();
        const objectUrl = URL.createObjectURL(blob);
        dataUrlArtworkCache.set(resolvedPath, objectUrl);
        if (isActive) {
          setArtworkSource(objectUrl);
        }
      } catch (error) {
        console.warn("media-assets: unable to hydrate data-url artwork", error);
        if (isActive) {
          setArtworkSource(resolvedPath);
        }
      }
    };

    void hydrateDataUrl();

    return () => {
      isActive = false;
    };
  }, [resolvedPath]);

  return artworkSource;
};
