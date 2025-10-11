import { FormEvent, useState } from "react";
import { Download } from "lucide-react";
import type { DownloadFormat } from "./types";

const FORMATS: Array<{ label: string; value: DownloadFormat }> = [
  { label: "MP3", value: "mp3" },
  { label: "M4A", value: "m4a" },
  { label: "FLAC", value: "flac" },
  { label: "AAC", value: "aac" },
  { label: "OGG", value: "ogg" },
  { label: "WAV", value: "wav" },
  { label: "MP4", value: "mp4" }
];

type PasteBarProps = {
  value: string;
  format: DownloadFormat;
  analyzing: boolean;
  downloadBusy: boolean;
  downloadDisabled: boolean;
  onValueChange: (value: string) => void;
  onFormatChange: (value: DownloadFormat) => void;
  onDownload: () => void | Promise<void>;
  showActions?: boolean;
};

export function PasteBar({
  value,
  format,
  analyzing,
  downloadBusy,
  downloadDisabled,
  onValueChange,
  onFormatChange,
  onDownload,
  showActions = true
}: PasteBarProps) {
  const [hasFocus, setHasFocus] = useState(false);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!showActions) {
      return;
    }
    onDownload();
  };

  return (
    <form
      onSubmit={handleSubmit}
      className={
        "flex flex-col gap-3 rounded-3xl border border-emerald/20 bg-white/80 p-4 shadow-soft transition " +
        (hasFocus ? "ring-2 ring-emerald/30" : "")
      }
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <label className="text-sm font-semibold text-ink">Collez une URL de média</label>
        <div className="flex items-center gap-2 text-xs text-emerald/70">
          {analyzing ? <span className="animate-pulse">Analyse en cours…</span> : null}
          {downloadBusy ? <span>Téléchargement…</span> : null}
        </div>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <input
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          onFocus={() => setHasFocus(true)}
          onBlur={() => setHasFocus(false)}
          type="url"
          placeholder="https://"
          className="flex-1 rounded-2xl border border-emerald/20 bg-white px-4 py-3 text-sm text-ink outline-none transition focus:border-emerald/40 focus:ring-2 focus:ring-emerald/20"
        />
        {showActions ? (
          <>
            <select
              value={format}
              onChange={(event) => onFormatChange(event.target.value as DownloadFormat)}
              className="w-full rounded-2xl border border-emerald/20 bg-mint/20 px-3 py-3 text-sm font-semibold text-emerald shadow-innerSoft transition focus:border-emerald/40 focus:outline-none focus:ring-2 focus:ring-emerald/20 sm:w-40"
            >
              {FORMATS.map((option) => (
                <option key={option.value} value={option.value} className="text-ink">
                  {option.label}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={downloadDisabled || downloadBusy}
              className="inline-flex items-center justify-center gap-2 rounded-2xl bg-emerald px-5 py-3 text-sm font-semibold text-white transition hover:bg-emerald/90 disabled:cursor-not-allowed disabled:bg-emerald/40"
            >
              <Download className="h-4 w-4" strokeWidth={2.4} />
              Download
            </button>
          </>
        ) : null}
      </div>
    </form>
  );
}
