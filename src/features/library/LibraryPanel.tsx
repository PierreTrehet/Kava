import { useMemo, useState } from "react";

export type LibraryItem = {
  id: string;
  title: string;
  source: string;
  kind: "audio" | "video";
  createdAt: string;
  license: string;
};

const DEFAULT_ITEMS: LibraryItem[] = [
  {
    id: "demo-1",
    title: "Votre bibliotheque est vide",
    source: "youtube",
    kind: "audio",
    createdAt: new Date().toISOString(),
    license: "Inconnue"
  }
];

export function LibraryPanel() {
  const [items] = useState(DEFAULT_ITEMS);
  const [sorting, setSorting] = useState<{ key: keyof LibraryItem; desc: boolean }>({ key: "createdAt", desc: true });
  const columns = [
    ["title", "Titre"], ["source", "Source"], ["kind", "Type"],
    ["license", "Licence"], ["createdAt", "Ajoute le"]
  ] as const;
  const sorted = useMemo(() => [...items].sort((a, b) =>
    a[sorting.key].localeCompare(b[sorting.key]) * (sorting.desc ? -1 : 1)
  ), [items, sorting]);

  return (
    <section className="flex flex-1 flex-col rounded-xl border border-white/5 bg-white/5 p-4 shadow-sm">
      <header className="mb-3 flex items-center justify-between">
        <h2 className="text-lg font-semibold">Bibliotheque</h2>
        <div className="flex items-center gap-2 text-xs text-white/50">
          <span>Rechercher / Trier (WIP)</span>
          <button
            type="button"
            className="rounded border border-white/15 px-2 py-1 text-white/70 hover:bg-white/10"
          >
            Ouvrir le dossier
          </button>
        </div>
      </header>
      <div className="flex-1 overflow-hidden">
        <div className="h-full overflow-auto rounded-lg border border-white/10">
          <table className="min-w-full divide-y divide-white/10 text-sm text-white/70">
            <thead className="bg-black/30 text-xs uppercase text-white/50">
              <tr>
                {columns.map(([key, label]) => (
                  <th key={key} className="px-3 py-2 text-left font-medium">
                    <button type="button" onClick={() => setSorting({ key, desc: key === sorting.key && !sorting.desc })}>
                      {label}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {sorted.map((item) => (
                <tr key={item.id} className="hover:bg-white/5">
                  {columns.map(([key]) => (
                    <td key={key} className="px-3 py-2">
                      {key === "createdAt" ? new Date(item[key]).toLocaleString() :
                        key === "kind" ? (item.kind === "audio" ? "Audio" : "Video") : item[key]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
