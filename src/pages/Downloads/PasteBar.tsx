import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { useTranslation } from "react-i18next";

type PasteBarProps = {
  value: string;
  analyzing: boolean;
  downloadBusy: boolean;
  onValueChange: (value: string) => void;
  onAnalyze: () => void;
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
  onAnalyze,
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
  const [showAnalyzingIndicator, setShowAnalyzingIndicator] = useState(analyzing);
  const analyzingStartedAtRef = useRef<number | null>(null);
  const noStandardOptions =
    showStandardControls && standardChoices.length === 0;
  const hasRightControls =
    showStandardControls || showExpertButton || showPlaylistButton;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    analyzingStartedAtRef.current = Date.now();
    setShowAnalyzingIndicator(true);
    onAnalyze();
  };

  useEffect(() => {
    if (analyzing) {
      analyzingStartedAtRef.current = Date.now();
      setShowAnalyzingIndicator(true);
      return;
    }

    const startedAt = analyzingStartedAtRef.current;
    if (!startedAt) {
      setShowAnalyzingIndicator(false);
      return;
    }

    const elapsed = Date.now() - startedAt;
    const timeout = window.setTimeout(
      () => setShowAnalyzingIndicator(false),
      Math.max(0, 650 - elapsed)
    );

    return () => {
      window.clearTimeout(timeout);
    };
  }, [analyzing]);

  const renderRightControls = useMemo(() => {
    if (showStandardControls) {
      if (noStandardOptions) {
        return (
          <p className="rounded-2xl border border-dashed border-emerald/20 bg-white/75 px-4 py-3 text-sm text-emerald/70">
            {t("downloads.pasteBar.noCompatible")}
          </p>
        );
      }
      return (
        <div className="flex w-full flex-col gap-3 xl:flex-row xl:items-center xl:justify-end">
          <select
            value={selectedStandardChoice ?? ""}
            onChange={(event) => onSelectStandardChoice(event.target.value)}
            className="w-full rounded-[22px] border border-emerald/15 bg-white px-4 py-3 text-sm text-ink shadow-innerSoft transition focus:border-emerald/40 focus:outline-none focus:ring-2 focus:ring-emerald/20 xl:w-64"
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
              "inline-flex w-full items-center justify-center gap-2 rounded-[22px] bg-emerald px-5 py-3 text-sm font-semibold text-white transition xl:w-auto",
              standardDisabled && "cursor-not-allowed opacity-50"
            )}
          >
            {downloadBusy
              ? t("downloads.pasteBar.downloading")
              : t("downloads.pasteBar.download")}
          </button>
        </div>
      );
    }

    if (showExpertButton) {
      return (
        <div className="flex w-full flex-col gap-2 xl:flex-row xl:items-center xl:justify-end">
          <button
            type="button"
            onClick={onExpertClick}
            disabled={expertDisabled}
            className={cn(
              "inline-flex w-full items-center justify-center gap-2 rounded-[22px] border border-emerald/20 bg-white/80 px-5 py-3 text-sm font-semibold text-emerald transition xl:w-auto",
              expertDisabled
                ? "cursor-not-allowed opacity-50"
                : "hover:border-emerald/50 hover:bg-mint/40"
            )}
          >
            {t("downloads.pasteBar.openFormats")}
          </button>
        </div>
      );
    }

    if (showPlaylistButton) {
      return (
        <div className="flex w-full flex-col gap-2 xl:flex-row xl:items-center xl:justify-end">
          <button
            type="button"
            onClick={() => onOpenPlaylist?.()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-[22px] bg-emerald px-5 py-3 text-sm font-semibold text-white transition xl:w-auto hover:bg-emerald/90"
          >
            {t("downloads.pasteBar.managePlaylist")}
          </button>
        </div>
      );
    }

    return null;
  }, [
    downloadBusy,
    expertDisabled,
    noStandardOptions,
    onExpertClick,
    onOpenPlaylist,
    onSelectStandardChoice,
    onStandardDownload,
    selectedStandardChoice,
    showExpertButton,
    showPlaylistButton,
    showStandardControls,
    standardChoices,
    standardDisabled,
    t
  ]);

  return (
    <form
      onSubmit={handleSubmit}
      className={cn(
        "rounded-[22px] border border-white/45 bg-[linear-gradient(180deg,rgba(255,255,255,0.95),rgba(231,243,236,0.88))] p-3.5 shadow-card transition",
        hasFocus && "ring-2 ring-emerald/20"
      )}
    >
      <div className="flex flex-col gap-3 xl:flex-row xl:items-center">
        <input
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          onFocus={() => setHasFocus(true)}
          onBlur={() => setHasFocus(false)}
          type="url"
          placeholder={t("downloads.pasteBar.placeholder")}
          className={cn(
            "flex-1 rounded-[20px] border border-emerald/15 bg-white px-4 py-3 text-base text-ink outline-none transition focus:border-emerald/35 focus:ring-2 focus:ring-emerald/15",
            hasRightControls ? "xl:max-w-[640px]" : "xl:max-w-full"
          )}
        />
        <button
          type="submit"
          disabled={!value.trim() || showAnalyzingIndicator}
          className={cn(
            "inline-flex items-center justify-center gap-2 rounded-[20px] bg-deep px-5 py-3 text-sm font-semibold text-white transition hover:bg-emerald xl:min-w-[136px]",
            (!value.trim() || showAnalyzingIndicator) && "cursor-not-allowed opacity-45"
          )}
        >
          {showAnalyzingIndicator ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2.3} />
              {t("downloads.pasteBar.analyzing", {
                defaultValue: "Analyse en cours"
              })}
            </>
          ) : (
            t("downloads.hero.analyze", { defaultValue: "Analyser" })
          )}
        </button>
      </div>

      {downloadBusy ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs font-medium text-emerald/70">
          {downloadBusy ? (
            <span>{t("downloads.pasteBar.processingDownload")}</span>
          ) : null}
        </div>
      ) : null}

      {hasRightControls ? <div className="mt-3">{renderRightControls}</div> : null}
    </form>
  );
}
