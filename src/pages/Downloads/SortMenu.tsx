import { Select } from '@/components/ui/Select';
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { SortKey } from "./state";

type SortMenuProps = {
  value: SortKey;
  onChange: (value: SortKey) => void;
};

const OPTION_KEYS: Array<{ value: SortKey; labelKey: string }> = [
  { value: "title", labelKey: "downloads.sort.options.title" },
  { value: "uploader", labelKey: "downloads.sort.options.uploader" },
  { value: "createdAt", labelKey: "downloads.sort.options.createdAt" }
];

export function SortMenu({ value, onChange }: SortMenuProps) {
  const { t } = useTranslation();
  const options = useMemo(
    () =>
      OPTION_KEYS.map((option) => ({
        value: option.value,
        label: t(option.labelKey)
      })),
    [t]
  );

  return (
    <label className="inline-flex items-center gap-2 rounded-xl bg-mint/40 px-3 py-2 text-sm text-emerald/80 shadow-innerSoft">
      <span className="text-xs uppercase tracking-[0.2em] text-emerald/60">{t("downloads.sort.label")}</span>
      <Select
        value={value}
        onChange={(event) => onChange(event.target.value as SortKey)}
        className="bg-transparent text-sm font-medium text-emerald focus:outline-none"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} className="text-ink">
            {option.label}
          </option>
        ))}
      </Select>
    </label>
  );
}
