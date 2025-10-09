export function SettingsPage() {
  return (
    <div className="flex h-full flex-col gap-4">
      <header>
        <h2 className="text-3xl font-semibold text-ink">Settings</h2>
        <p className="text-sm text-ink/70">Ajustez vos préférences et diagnostics.</p>
      </header>
      <div className="flex flex-1 items-center justify-center rounded-2xl border border-dashed border-emerald/20 bg-white/50 text-emerald/60">
        <p>Paramètres en cours de migration.</p>
      </div>
    </div>
  );
}
