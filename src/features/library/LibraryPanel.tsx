import { useMemo, useState } from "react";
import { ColumnDef, createColumnHelper } from "@tanstack/react-table";
import { useReactTable, flexRender, getCoreRowModel, getSortedRowModel } from "@tanstack/react-table";

export type LibraryItem = {
  id: string;
  title: string;
  source: string;
  kind: "audio" | "video";
  createdAt: string;
  license: string;
};

const columnHelper = createColumnHelper<LibraryItem>();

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
  const [sorting, setSorting] = useState([{ id: "createdAt", desc: true }]);

  const columns = useMemo<Array<ColumnDef<LibraryItem>>>(
    () => [
      columnHelper.accessor("title", {
        header: "Titre"
      }),
      columnHelper.accessor("source", {
        header: "Source"
      }),
      columnHelper.accessor("kind", {
        header: "Type",
        cell: (info) => (info.getValue() === "audio" ? "Audio" : "Video")
      }),
      columnHelper.accessor("license", {
        header: "Licence"
      }),
      columnHelper.accessor("createdAt", {
        header: "Ajoute le",
        cell: (info) => new Date(info.getValue()).toLocaleString()
      })
    ],
    []
  );

  const table = useReactTable({
    data: items,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel()
  });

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
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <th
                      key={header.id}
                      className="px-3 py-2 text-left font-medium"
                      onClick={header.column.getToggleSortingHandler()}
                    >
                      <span className="cursor-pointer select-none">
                        {flexRender(header.column.columnDef.header, header.getContext())}
                      </span>
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody className="divide-y divide-white/5">
              {table.getRowModel().rows.map((row) => (
                <tr key={row.id} className="hover:bg-white/5">
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="px-3 py-2">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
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
