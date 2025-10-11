import { useMemo } from "react";
import { usePreferencesStore, type DownloadQuality } from "@/store/preferencesStore";

const QUALITY_LABELS: Record<DownloadQuality, string> = {
  low: "Faible",
  medium: "Moyenne",
  high: "Élevée"
};

export function SettingsPage() {
  const downloadQuality = usePreferencesStore((state) => state.downloadQuality);
  const setDownloadQuality = usePreferencesStore((state) => state.setDownloadQuality);
  const qualityKey = (downloadQuality in QUALITY_LABELS ? (downloadQuality as DownloadQuality) : "high");

  const options = useMemo(
    () => [
      { value: "low", label: "Faible — priorise les fichiers légers (360p / audio ~96 kbps)" },
      { value: "medium", label: "Moyenne — équilibre entre taille et qualité (720p / audio ~160 kbps)" },
      { value: "high", label: "Élevée — meilleure qualité disponible (1080p+ / audio ~320 kbps)" }
    ],
    []
  );

  return (
    <div className="flex h-full flex-col gap-6">
      <header>
        <h2 className="text-3xl font-semibold text-ink">Settings</h2>
        <p className="text-sm text-ink/70">Ajustez vos préférences et diagnostics.</p>
      </header>

      <section className="space-y-4 rounded-3xl border border-emerald/20 bg-white/80 p-6 shadow-soft">
        <header>
          <h3 className="text-xl font-semibold text-ink">Téléchargements</h3>
          <p className="text-sm text-ink/60">
            Choisissez la qualité par défaut utilisée en mode standard lors des téléchargements.
          </p>
        </header>
        <div className="space-y-3">
          <label className="text-sm font-semibold text-ink">Qualité par défaut</label>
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
            Qualité actuelle : <span className="font-semibold text-emerald">{QUALITY_LABELS[qualityKey]}</span>
          </p>
        </div>
      </section>
    </div>
  );
}
