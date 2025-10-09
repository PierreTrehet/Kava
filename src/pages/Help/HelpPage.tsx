export function HelpPage() {
  return (
    <div className="flex h-full flex-col gap-4">
      <header>
        <h2 className="text-3xl font-semibold text-ink">Help & FAQ</h2>
        <p className="text-sm text-ink/70">Conseils pour résoudre les problèmes courants.</p>
      </header>
      <div className="flex flex-1 items-center justify-center rounded-2xl border border-dashed border-emerald/20 bg-white/50 text-emerald/60">
        <p>Aide en cours de rédaction.</p>
      </div>
    </div>
  );
}
