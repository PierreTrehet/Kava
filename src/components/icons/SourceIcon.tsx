import { cn } from "@/lib/cn";
import type { LibraryEntry } from "@/store/libraryStore";

type Source = LibraryEntry["source"];

type SourceIconProps = {
  source: Source;
  className?: string;
};

export const SOURCE_LABELS: Record<Source, string> = {
  youtube: "YouTube",
  soundcloud: "SoundCloud",
  tiktok: "TikTok",
  twitch: "Twitch",
  instagram: "Instagram",
  twitter: "Twitter / X",
  rss: "Podcast RSS",
  unknown: "Source inconnue"
};

const iconBase = "h-full w-full";

export function SourceIcon({ source, className }: SourceIconProps) {
  switch (source) {
    case "youtube":
      return (
        <svg viewBox="0 0 24 24" className={cn(iconBase, className)} aria-hidden="true">
          <rect x="2.5" y="6.5" width="19" height="11" rx="3" fill="#FF0000" />
          <path d="M11 10.2v3.6l3.1-1.8L11 10.2Z" fill="#FFFFFF" />
        </svg>
      );
    case "soundcloud":
      return (
        <svg viewBox="0 0 24 24" className={cn(iconBase, className)} aria-hidden="true">
          <path
            d="M6.5 15.5c-1.93 0-3.5-1.54-3.5-3.43 0-1.7 1.23-3.12 2.9-3.39a4.5 4.5 0 0 1 7.75-2.64 3.6 3.6 0 0 1 4.85 3.42c1.9.14 3.4 1.74 3.4 3.61 0 2-1.63 3.63-3.64 3.63H6.5Z"
            fill="#FF5500"
          />
        </svg>
      );
    case "tiktok":
      return (
        <svg viewBox="0 0 24 24" className={cn(iconBase, className)} aria-hidden="true">
          <path
            d="M14 4.2c.67 1.47 1.96 2.54 3.66 2.71v2.44c-1.3-.05-2.48-.41-3.66-1.14v6.33a4.63 4.63 0 1 1-4.63-4.63c.24 0 .48.02.71.06v2.5a2.12 2.12 0 1 0 1.92 2.11V4.2h1Zm-1.32-.7V3h-.02Z"
            fill="#25F4EE"
          />
          <path
            d="M14 4.2v2.37c1.18.73 2.36 1.09 3.66 1.14V6.5c-1.7-.17-2.99-1.24-3.66-2.7ZM11.07 7.67A4.63 4.63 0 0 0 6.44 12.3a4.63 4.63 0 0 0 7.36 3.7V9.7a5.7 5.7 0 0 1-1.71-.63v4.71a2.12 2.12 0 1 1-1.92-2.1V7.67Z"
            fill="#FE2C55"
          />
          <path
            d="M9.63 7.62c.49-.26 1.04-.4 1.61-.4.24 0 .48.02.71.06V3h1.03v9.81a2.12 2.12 0 1 1-1.92-2.1v-1.1l-1.43-.01Z"
            fill="#010101"
          />
        </svg>
      );
    case "twitch":
      return (
        <svg viewBox="0 0 24 24" className={cn(iconBase, className)} aria-hidden="true">
          <path
            d="M5.2 4h13.6l-.7 5.8-3.7 3.7h-3.3L8 16.9v-3.4H5.2V4Zm2.8 2.3v6.7h2.8v2.1l2.1-2.1h2.9l2.5-2.5.4-4.2H8Zm6.3 5.6h-1.8V6.3h1.8v5.6Zm-4.2 0H9.3V6.3H10.9v5.6Z"
            fill="#9146FF"
          />
        </svg>
      );
    case "instagram":
      return (
        <svg viewBox="0 0 24 24" className={cn(iconBase, className)} aria-hidden="true">
          <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" fill="#E1306C" />
          <circle cx="12" cy="12" r="4" stroke="#FFFFFF" strokeWidth="1.5" fill="none" />
          <circle cx="17.3" cy="6.7" r="1.3" fill="#FFFFFF" />
        </svg>
      );
    case "twitter":
      return (
        <svg viewBox="0 0 24 24" className={cn(iconBase, className)} aria-hidden="true">
          <path
            d="M6.3 4h4.3l3.1 5.2 3.9-5.2h2.9l-5.4 6.9 6 9.1h-4.4l-3.4-5.5-4.2 5.5H6.8L12 11.7 6.3 4Z"
            fill="#111111"
          />
        </svg>
      );
    case "rss":
      return (
        <svg viewBox="0 0 24 24" className={cn(iconBase, className)} aria-hidden="true">
          <path
            d="M5 16.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Zm-.5-6.2A11 11 0 0 1 15 20.8h-2.9a8.1 8.1 0 0 0-8-8.3v-2.2Zm0-5.6A16.4 16.4 0 0 1 20 20.8h-3A13.5 13.5 0 0 0 4.5 7.8V4.7Z"
            fill="#FF8C00"
          />
        </svg>
      );
    case "unknown":
    default:
      return (
        <svg viewBox="0 0 24 24" className={cn(iconBase, className)} aria-hidden="true">
          <circle cx="12" cy="12" r="10" fill="#CBD5F5" />
          <path
            d="M12 16.5a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2Zm0-10.9a3.5 3.5 0 0 1 3.5 3.5c0 1.2-.6 2-1.9 2.9-.9.6-1.1 1-.9 1.9l.1.5h-1.8l-.1-.6c-.4-1.8.2-2.6 1.5-3.5.7-.5 1-.9 1-1.4a1.6 1.6 0 0 0-1.4-1.6c-1 0-1.5.6-1.7 1.6H8.1c.2-2 1.6-3.3 3.9-3.3Z"
            fill="#4C51BF"
          />
        </svg>
      );
  }
}
