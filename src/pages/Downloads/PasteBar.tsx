import { FormEvent } from "react";
import { Download } from "lucide-react";
import type { DownloadFormat } from "./types";

const FORMATS: Array<{ label: string; value: DownloadFormat }> = [
  { label: "MP3", value: "mp3" },
  { label: "M4A", value: "m4a" },
  { label: "Opus", value: "opus" },
  { label: "MP4", value: "mp4" }
];

type PasteBarProps = {
  value: string;
  format: DownloadFormat;
  analyzing?: boolean;
  downloadBusy?: boolean;
  downloadDisabled?: boolean;
  onValueChange: (value: string) => void;
  onFormatChange: (value: DownloadFormat) => void;
  onDownload: () => Promise<void> | void;
};

export function PasteBar({
  value,
  format,
  analyzing = false,
  downloadBusy = false,
  downloadDisabled = false,
  onValueChange,
  onFormatChange,
  onDownload
}: PasteBarProps) {
  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!value.trim()) {
      return;
    }
    await onDownload();
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex w-full flex-wrap gap-3 rounded-2xl bg-white/70 p-4 shadow-soft backdrop-blur-sm"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3 rounded-xl bg-mint/40 px-4">
        <Download className="h-5 w-5 text-emerald" strokeWidth={2.2} />
        <input
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          placeholder="Paste the link here"
          className="h-12 w-full bg-transparent text-lg font-medium text-ink placeholder:text-ink/40 focus:outline-none"
        />
      </div>
      <div className="flex items-center gap-3">
        <select
          value={format}
          onChange={(event) => onFormatChange(event.target.value as DownloadFormat)}
          className="h-12 rounded-xl bg-mint/40 px-4 text-sm font-medium text-emerald focus:outline-none focus:ring-2 focus:ring-emerald/40"
        >
          {FORMATS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <button
          type="submit"
          disabled={downloadDisabled || downloadBusy}
          className="h-12 rounded-xl bg-emerald px-6 text-sm font-semibold text-white shadow-soft transition-transform duration-200 hover:-translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {downloadBusy ? "Downloading..." : analyzing ? "Analyzing..." : "Download"}
        </button>
      </div>
    </form>
  );
}
