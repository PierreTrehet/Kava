import { useTranslation } from "react-i18next";

export function HelpPage() {
  const { t } = useTranslation();

  return (
    <div className="flex h-full flex-col gap-4">
      <header>
        <h2 className="text-3xl font-semibold text-ink">{t("help.title")}</h2>
        <p className="text-sm text-ink/70">{t("help.subtitle")}</p>
      </header>
      <div className="flex flex-1 items-center justify-center rounded-2xl border border-dashed border-emerald/20 bg-white/50 text-emerald/60">
        <p>{t("help.placeholder")}</p>
      </div>
    </div>
  );
}
