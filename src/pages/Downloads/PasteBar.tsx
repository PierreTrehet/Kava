import { FormEvent, useMemo, useState } from "react";
import { cn } from "@/lib/cn";
import { useTranslation } from "react-i18next";

type PasteBarProps = {
  value: string;
  analyzing: boolean;
  downloadBusy: boolean;
  onValueChange: (value: string) => void;
  showStandardControls: boolean;
  standardChoices: Array<{ id: string; label: string }>;
  selectedStandardChoice: string | null;
  onSelectStandardChoice: (id: string) => void;
  onStandardDownload: () => void;
  standardDisabled: boolean;
  showExpertButton: boolean;
  expertDisabled: boolean;
  onExpertClick: () => void;
  showPlaylistButton?: boolean;
  onOpenPlaylist?: () => void;
};

export function PasteBar({
  value,
  analyzing,
  downloadBusy,
  onValueChange,
  showStandardControls,
  standardChoices,
  selectedStandardChoice,
  onSelectStandardChoice,
  onStandardDownload,
  standardDisabled,
  showExpertButton,
  expertDisabled,
  onExpertClick,
  showPlaylistButton = false,
  onOpenPlaylist
}: PasteBarProps) {
  const { t } = useTranslation();
  const [hasFocus, setHasFocus] = useState(false);
  const noStandardOptions = showStandardControls && standardChoices.length === 0;
  const hasRightControls = showStandardControls || showExpertButton || showPlaylistButton;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
  };

  const renderRightControls = useMemo(() => {
    if (showStandardControls) {
      if (noStandardOptions) {
        return (
          <p className="rounded-xl border border-dashed border-emerald/30 bg-white/60 px-3 py-2 text-xs text-emerald/70 sm:ml-auto sm:text-right">
            {t("downloads.pasteBar.noCompatible")}
          </p>
        );
      }
      return (
        <div className="flex w-full flex-col gap-2 sm:ml-auto sm:w-auto sm:flex-row sm:items-center sm:justify-end sm:gap-3">
          <select
            value={selectedStandardChoice ?? ""}
            onChange={(event) => onSelectStandardChoice(event.target.value)}
            className="w-full rounded-2xl border border-emerald/20 bg-white px-3 py-2 text-sm text-ink shadow-innerSoft transition focus:border-emerald/40 focus:outline-none focus:ring-2 focus:ring-emerald/20 sm:w-56"
          >
            {standardChoices.map((choice) => (
              <option key={choice.id} value={choice.id} className="text-ink">
                {choice.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={onStandardDownload}
            disabled={standardDisabled}
            className={cn(
              "inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald px-5 py-2 text-sm font-semibold text-white transition sm:w-auto",
              standardDisabled && "cursor-not-allowed opacity-50"
            )}
          >
            {downloadBusy ? t("downloads.pasteBar.downloading") : t("downloads.pasteBar.download")}
          </button>
        </div>
      );
    }
    if (showExpertButton) {
      return (
        <div className="flex w-full flex-col gap-2 sm:ml-auto sm:w-auto sm:flex-row sm:items-center sm:justify-end">
          <button
            type="button"
            onClick={onExpertClick}
            disabled={expertDisabled}
            className={cn(
              "inline-flex w-full items-center justify-center gap-2 rounded-2xl border border-emerald/30 px-5 py-2 text-sm font-semibold text-emerald transition sm:w-auto",
              expertDisabled ? "cursor-not-allowed opacity-50" : "hover:border-emerald/50 hover:bg-mint/40"
            )}
          >
            {t("downloads.pasteBar.openFormats")}
          </button>
        </div>
      );
    }
    if (showPlaylistButton) {
      return (
        <div className="flex w-full flex-col gap-2 sm:ml-auto sm:w-auto sm:flex-row sm:items-center sm:justify-end">
          <button
            type="button"
            onClick={() => onOpenPlaylist?.()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald px-5 py-2 text-sm font-semibold text-white transition sm:w-auto hover:bg-emerald/90"
          >
            {t("downloads.pasteBar.managePlaylist")}
          </button>
        </div>
      );
    }
    return null;
  }, [
    showStandardControls,
    noStandardOptions,
    standardChoices,
    selectedStandardChoice,
    onSelectStandardChoice,
    onStandardDownload,
    standardDisabled,
    downloadBusy,
    showExpertButton,
    expertDisabled,
    onExpertClick,
    showPlaylistButton,
    onOpenPlaylist
  ]);

  return (
    <form
      onSubmit={handleSubmit}
      className={
        "flex flex-col gap-3 rounded-3xl border border-emerald/20 bg-white/80 p-4 shadow-soft transition " +
        (hasFocus ? "ring-2 ring-emerald/30" : "")
      }
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <label className="text-sm font-semibold text-ink">{t("downloads.pasteBar.label")}</label>
        <div className="flex items-center gap-2 text-xs text-emerald/70">
          {analyzing ? <span className="animate-pulse">{t("downloads.pasteBar.analyzing")}</span> : null}
          {downloadBusy ? <span>{t("downloads.pasteBar.processingDownload")}</span> : null}
        </div>
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <input
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          onFocus={() => setHasFocus(true)}
          onBlur={() => setHasFocus(false)}
          type="url"
          placeholder={t("downloads.pasteBar.placeholder")}
          className={cn(
            "flex-1 rounded-2xl border border-emerald/20 bg-white px-4 py-3 text-sm text-ink outline-none transition focus:border-emerald/40 focus:ring-2 focus:ring-emerald/20",
            hasRightControls ? "sm:max-w-[420px]" : "sm:max-w-full"
          )}
        />
        {renderRightControls}
      </div>
    </form>
  );
}
