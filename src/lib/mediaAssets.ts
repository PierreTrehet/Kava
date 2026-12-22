import { convertFileSrc } from '@tauri-apps/api/core';

const isDirectAssetUrl = (value: string) =>
  /^(https?:)?\/\//i.test(value) || value.startsWith('data:') || value.startsWith('blob:');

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
    console.warn('media-assets: unable to convert file path', error);
    return path;
  }
};

// Chromium decodes data URLs natively. Holding every cover and object URL in
// process-wide maps kept the full library alive after each scan.
export const useArtworkSource = resolveMediaAssetUrl;
