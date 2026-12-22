import type { ReactNode } from 'react';

export function Options<T extends string | number>({
  label,
  id,
  description,
  values,
  current,
  onSelect
}: {
  label: string;
  id: string;
  description: string;
  values: { label: string; value: T; title?: string }[];
  current: T;
  onSelect: (value: T) => void;
}) {
  return (
    <div className="pref-option">
      <div>
        <strong id={id + '-label'}>{label}</strong>
        <p id={id + '-help'} className="k-text k-muted">
          {description}
        </p>
      </div>
      <div
        className="k-choices"
        role="group"
        id={id}
        aria-labelledby={id + '-label'}
        aria-describedby={id + '-help'}
      >
        {values.map((item) => (
          <button
            key={item.value}
            type="button"
            title={item.title}
            className="k-choice"
            aria-pressed={current === item.value}
            onClick={() => onSelect(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
}
export function Switch({
  label,
  checked,
  onChange,
  children
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <label className="k-line pref-switch">
      <span>
        <strong>{label}</strong>
        {children}
      </span>
      <input
        type="checkbox"
        role="switch"
        aria-label={label}
        checked={checked}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
    </label>
  );
}
