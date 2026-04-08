import { useEffect, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/tauri";

const isDirectAssetUrl = (value: string) =>
  /^(https?:)?\/\//i.test(value) || value.startsWith("data:") || value.startsWith("blob:");

export const resolveMediaAssetUrl = (path?: string | null) => {
  if (!path) {
    return null;
  }
  if (isDirectAssetUrl(path)) {
    return path;
  }
  try {
    return convertFileSrc(path);
  } catch (error) {
    console.warn("media-assets: unable to convert file path", error);
    return path;
  }
};

export const useArtworkSource = (path?: string | null) => {
  const resolvedPath = resolveMediaAssetUrl(path);
  const [artworkSource, setArtworkSource] = useState<string | null>(
    resolvedPath && !resolvedPath.startsWith("data:") ? resolvedPath : null
  );

  useEffect(() => {
    let revokedObjectUrl: string | null = null;
    let isActive = true;

    if (!resolvedPath) {
      setArtworkSource(null);
      return undefined;
    }

    if (!resolvedPath.startsWith("data:")) {
      setArtworkSource(resolvedPath);
      return undefined;
    }

    const hydrateDataUrl = async () => {
      try {
        const response = await fetch(resolvedPath);
        const blob = await response.blob();
        revokedObjectUrl = URL.createObjectURL(blob);
        if (isActive) {
          setArtworkSource(revokedObjectUrl);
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
      if (revokedObjectUrl) {
        URL.revokeObjectURL(revokedObjectUrl);
      }
    };
  }, [resolvedPath]);

  return artworkSource;
};
