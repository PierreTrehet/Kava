import type { SortKey } from "./state";

type SortMenuProps = {
  value: SortKey;
  onChange: (value: SortKey) => void;
};

const OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: "title", label: "Sort by Title" },
  { value: "uploader", label: "Sort by Artist" },
  { value: "createdAt", label: "Sort by Date" }
];

export function SortMenu({ value, onChange }: SortMenuProps) {
  return (
    <label className="inline-flex items-center gap-2 rounded-xl bg-mint/40 px-3 py-2 text-sm text-emerald/80 shadow-innerSoft">
      <span className="text-xs uppercase tracking-[0.2em] text-emerald/60">Sort</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value as SortKey)}
        className="bg-transparent text-sm font-medium text-emerald focus:outline-none"
      >
        {OPTIONS.map((option) => (
          <option key={option.value} value={option.value} className="text-ink">
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
