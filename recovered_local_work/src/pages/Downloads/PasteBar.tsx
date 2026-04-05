import { FormEvent, useState } from "react";
import { Download } from "lucide-react";
import type { DownloadFormat } from "./types";

const FORMATS: Array<{ label: string; value: DownloadFormat }> = [
  { label: "MP3", value: "mp3" },
  { label: "M4A", value: "m4a" },
  { label: "Opus", value: "opus" },
  { label: "MP4", value: "mp4" }
];

type PasteBarProps = {
  loading?: boolean;
  onSubmit: (url: string, format: DownloadFormat) => Promise<void>;
};

export function PasteBar({ loading = false, onSubmit }: PasteBarProps) {
  const [url, setUrl] = useState("");
  const [format, setFormat] = useState<DownloadFormat>("mp3");

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!url.trim()) {
      return;
    }
    await onSubmit(url.trim(), format);
    setUrl("");
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex w-full flex-wrap gap-3 rounded-2xl bg-white/70 p-4 shadow-soft backdrop-blur-sm"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3 rounded-xl bg-mint/40 px-4">
        <Download className="h-5 w-5 text-emerald" strokeWidth={2.2} />
        <input
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="Paste the link here"
          className="h-12 w-full bg-transparent text-lg font-medium text-ink placeholder:text-ink/40 focus:outline-none"
        />
      </div>
      <div className="flex items-center gap-3">
        <select
          value={format}
          onChange={(event) => setFormat(event.target.value as DownloadFormat)}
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
          disabled={loading}
          className="h-12 rounded-xl bg-emerald px-6 text-sm font-semibold text-white shadow-soft transition-transform duration-200 hover:-translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading ? "Analyzing..." : "Analyze"}
        </button>
      </div>
    </form>
  );
}
