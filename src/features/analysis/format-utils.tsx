import { cn } from "@/lib/cn";
import type { MediaFormat } from "@/lib/ipc";

export const humanizeBytes = (value?: number) => {
  if (!value || value <= 0) {
    return undefined;
  }
  const units = ["octets", "Ko", "Mo", "Go", "To"] as const;
  let size = value;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size.toFixed(unitIndex === 0 ? 0 : size >= 10 ? 0 : 1)} ${units[unitIndex]}`;
};

export const humanizeBitrate = (value?: number) => {
  if (!value || value <= 0) {
    return undefined;
  }
  if (value >= 1000) {
    return `${(value / 1000).toFixed(1)} Mb/s`;
  }
  return `${Math.round(value)} kb/s`;
};

export const formatResolution = (format: MediaFormat) => {
  if (format.height && format.width) {
    return `${format.height}p${format.fps ? Math.round(format.fps) : ""}`;
  }
  if (format.height) {
    return `${format.height}p`;
  }
  return undefined;
};

export const formatCodecBadge = (format: MediaFormat) => {
  const badges: string[] = [];
  if (format.displayExt) {
    badges.push(format.displayExt.toUpperCase());
  } else if (format.containerExt) {
    badges.push(format.containerExt.toUpperCase());
  }
  if (format.videoCodec) {
    badges.push(format.videoCodec.toUpperCase());
  }
  if (format.audioCodec) {
    badges.push(format.audioCodec.toUpperCase());
  }
  return badges;
};

export const describeFormat = (format?: MediaFormat) => {
  if (!format) {
    return "";
  }
  const parts: string[] = [];
  const extLabel = format.displayExt ?? format.containerExt;
  if (extLabel) {
    parts.push(extLabel.toUpperCase());
  }
  if (format.kind !== "audio" && format.videoCodec) {
    parts.push(format.videoCodec.toUpperCase());
  }
  if (format.kind !== "video" && format.audioCodec) {
    parts.push(format.audioCodec.toUpperCase());
  }
  const resolution = formatResolution(format);
  if (resolution) {
    parts.push(resolution);
  }
  const bitrate =
    format.kind === "audio"
      ? humanizeBitrate(format.abr ?? format.tbr)
      : humanizeBitrate(format.tbr);
  if (bitrate) {
    parts.push(bitrate);
  }
  if (format.dynamicRange) {
    parts.push(format.dynamicRange.toUpperCase());
  }
  if (format.language) {
    parts.push(format.language.toUpperCase());
  }
  return parts.filter(Boolean).join(" · ");
};

type FormatListSectionProps = {
  title: string;
  description?: string;
  formats: MediaFormat[];
  onSelect: (format: MediaFormat) => void;
  isSelected: (format: MediaFormat) => boolean;
  secondarySelected?: (format: MediaFormat) => boolean;
};

export const FormatListSection = ({
  title,
  description,
  formats,
  onSelect,
  isSelected,
  secondarySelected
}: FormatListSectionProps) => {
  if (formats.length === 0) {
    return null;
  }

  return (
    <section className="space-y-3">
      <header className="space-y-1">
        <h4 className="text-sm font-semibold text-white">{title}</h4>
        {description ? <p className="text-xs text-white/60">{description}</p> : null}
      </header>
      <div className="grid gap-2">
        {formats.map((format) => {
          const selected = isSelected(format);
          const highlighted = secondarySelected?.(format) ?? false;
          const badges = formatCodecBadge(format);
          const resolution = formatResolution(format);
          const bitrate =
            format.kind === "audio"
              ? humanizeBitrate(format.abr ?? format.tbr)
              : humanizeBitrate(format.tbr);
          const size = humanizeBytes(format.filesize ?? format.filesizeApprox);
          const infoLine = [resolution, bitrate, size]
            .filter((value): value is string => Boolean(value))
            .join(" · ");

          return (
            <button
              key={format.formatId}
              type="button"
              onClick={() => onSelect(format)}
              disabled={format.isDrm}
              className={cn(
                "rounded-lg border border-white/10 bg-black/30 p-3 text-left transition",
                "hover:border-emerald/40 hover:bg-emerald/10",
                format.isDrm && "opacity-40 cursor-not-allowed",
                selected && "border-emerald/60 bg-emerald/10",
                !selected && highlighted && "border-emerald/30"
              )}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-white">
                    {describeFormat(format) || format.formatId}
                  </p>
                  {infoLine ? <p className="text-xs text-white/60">{infoLine}</p> : null}
                  {format.formatNote ? (
                    <p className="text-[11px] text-white/50">{format.formatNote}</p>
                  ) : null}
                  {format.language ? (
                    <p className="text-[11px] text-white/40">
                      Langue : {format.language.toUpperCase()}
                    </p>
                  ) : null}
                </div>
                <div className="flex shrink-0 flex-wrap justify-end gap-1 text-[11px] uppercase text-white/60">
                  {badges.map((badge) => (
                    <span key={badge} className="rounded border border-white/20 px-1.5 py-0.5">
                      {badge}
                    </span>
                  ))}
                </div>
              </div>
              {format.isDrm ? (
                <p className="mt-2 text-[11px] text-red-300">
                  Format protege (DRM) non pris en charge.
                </p>
              ) : null}
            </button>
          );
        })}
      </div>
    </section>
  );
};

