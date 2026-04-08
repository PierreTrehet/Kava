import { useState } from "react";

export function PlayerPanel() {
  const [status] = useState("Aucun media charge");

  return (
    <section className="rounded-xl border border-white/5 bg-white/5 p-4 shadow-sm">
      <header className="mb-3 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Lecteur integre</h2>
        <span className="text-xs text-white/50">MPV (IPC)  -  Fallback HTML5</span>
      </header>
      <div className="flex h-56 items-center justify-center rounded-lg border border-white/10 bg-black/30 text-sm text-white/60">
        {status}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-white/50">
        <span>Play/Pause : Space ou P</span>
        <span>Controles avances disponibles une fois le noyau media integre.</span>
      </div>
    </section>
  );
}
