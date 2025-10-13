import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { usePreferencesStore, type DownloadQuality } from "@/store/preferencesStore";
import { LANGUAGE_DEFINITIONS, type SupportedLanguage } from "@/data/languages";

export function SettingsPage() {
  const { t } = useTranslation();
  const downloadQuality = usePreferencesStore((state) => state.downloadQuality);
  const setDownloadQuality = usePreferencesStore((state) => state.setDownloadQuality);
  const language = usePreferencesStore((state) => state.language);
  const setLanguage = usePreferencesStore((state) => state.setLanguage);
  const qualityLabels = useMemo(
    () => ({
      low: t("settings.downloads.qualityLabels.low"),
      medium: t("settings.downloads.qualityLabels.medium"),
      high: t("settings.downloads.qualityLabels.high")
    }),
    [t]
  );
  const qualityKey: DownloadQuality =
    downloadQuality === "low" || downloadQuality === "medium" || downloadQuality === "high"
      ? downloadQuality
      : "high";

  const options = useMemo(
    () => [
      { value: "low", label: t("settings.downloads.qualityOptions.low") },
      { value: "medium", label: t("settings.downloads.qualityOptions.medium") },
      { value: "high", label: t("settings.downloads.qualityOptions.high") }
    ],
    [t]
  );

  const languageOptions = useMemo(
    () => LANGUAGE_DEFINITIONS.map((definition) => ({
      value: definition.code,
      label: t(definition.labelKey)
    })),
    [t]
  );

  return (
    <div className="flex h-full flex-col gap-6">
      <header>
        <h2 className="text-3xl font-semibold text-ink">{t("settings.title")}</h2>
        <p className="text-sm text-ink/70">{t("settings.subtitle")}</p>
      </header>

      <section className="space-y-4 rounded-3xl border border-emerald/20 bg-white/80 p-6 shadow-soft">
        <header>
          <h3 className="text-xl font-semibold text-ink">{t("settings.downloads.title")}</h3>
          <p className="text-sm text-ink/60">{t("settings.downloads.description")}</p>
        </header>
        <div className="space-y-3">
          <label className="text-sm font-semibold text-ink">{t("settings.downloads.defaultQualityLabel")}</label>
          <select
            value={qualityKey}
            onChange={(event) => setDownloadQuality(event.target.value as DownloadQuality)}
            className="w-full rounded-2xl border border-emerald/30 bg-white px-4 py-3 text-sm text-ink shadow-innerSoft transition focus:border-emerald/50 focus:outline-none focus:ring-2 focus:ring-emerald/20"
          >
            {options.map((option) => (
              <option key={option.value} value={option.value} className="text-ink">
                {option.label}
              </option>
            ))}
          </select>
          <p className="text-xs text-ink/60">
            {t("settings.downloads.qualityCurrent", { quality: qualityLabels[qualityKey] })}
          </p>
        </div>
      </section>

      <section className="space-y-4 rounded-3xl border border-emerald/20 bg-white/80 p-6 shadow-soft">
        <header>
          <h3 className="text-xl font-semibold text-ink">{t("settings.language.title")}</h3>
          <p className="text-sm text-ink/60">{t("settings.language.description")}</p>
        </header>
        <div className="space-y-3">
          <label className="text-sm font-semibold text-ink">{t("settings.language.label")}</label>
          <select
            value={language}
            onChange={(event) => setLanguage(event.target.value as SupportedLanguage)}
            className="w-full rounded-2xl border border-emerald/30 bg-white px-4 py-3 text-sm text-ink shadow-innerSoft transition focus:border-emerald/50 focus:outline-none focus:ring-2 focus:ring-emerald/20"
          >
            {languageOptions.map((option) => (
              <option key={option.value} value={option.value} className="text-ink">
                {option.label}
              </option>
            ))}
          </select>
        </div>
      </section>
    </div>
  );
}
