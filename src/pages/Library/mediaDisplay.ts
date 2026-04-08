import type { LibraryEntry } from "@/store/libraryStore";

type MediaLabels = {
  title: string;
  subtitle: string;
};

const normalize = (value?: string | null) => value?.trim() ?? "";

export const deriveMediaLabels = (entry: LibraryEntry): MediaLabels => {
  const title = normalize(entry.title) || "Sans titre";
  const subtitle = normalize(entry.uploader);

  return {
    title,
    subtitle,
  };
};
