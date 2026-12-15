"use client";

import React, { useCallback, useEffect, useState } from "react";
import { File as FileIcon, Folder, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { apiFetch, FileItem, formatBytes } from "@/lib/api";
import { ConfirmDialog } from "@/components/ConfirmDialog";

export function BinPanel({ onChanged }: { onChanged: () => void }) {
  const [items, setItems] = useState<FileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{ title: string; message: string; onConfirm: () => void } | null>(null);

  const loadTrash = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<{ files: FileItem[] }>("/files/trash");
      setItems(res.files);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTrash();
  }, [loadTrash]);

  const handleRestore = async (item: FileItem) => {
    await apiFetch(`/files/${item.id}/restore`, { method: "POST" });
    await loadTrash();
    onChanged();
  };

  const handlePermanentDelete = (item: FileItem) => {
    setConfirmState({
      title: "Delete Forever?",
      message: `Permanently delete "${item.name}"? This cannot be undone.`,
      onConfirm: async () => {
        setConfirmState(null);
        await apiFetch(`/files/${item.id}?permanent=true`, { method: "DELETE" });
        await loadTrash();
        onChanged();
      },
    });
  };

  const handleEmptyBin = () => {
    setConfirmState({
      title: "Empty Recycle Bin?",
      message: "Permanently delete ALL items in the Bin? This cannot be undone.",
      onConfirm: async () => {
        setConfirmState(null);
        await apiFetch("/files/trash", { method: "DELETE" });
        await loadTrash();
        onChanged();
      },
    });
  };

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
        Loading Recycle Bin...
      </div>
    );
  }

  return (
    <section className="flex flex-1 flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <Trash2 className="h-4 w-4 text-rose-400" />
          <h2 className="text-sm font-semibold text-slate-100">Recycle Bin</h2>
          <span className="text-xs text-slate-500">({items.length} items)</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadTrash()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          {items.length > 0 && (
            <button
              type="button"
              onClick={() => void handleEmptyBin()}
              className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
            >
              Empty Bin
            </button>
          )}
        </div>
      </div>

      {error && (
        <p className="border-b border-slate-800 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          {error}
        </p>
      )}

      {items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <Trash2 className="h-10 w-10 text-slate-700" />
          <p className="mt-3 text-sm font-medium text-slate-300">Bin is empty</p>
          <p className="mt-1 text-xs text-slate-500">
            Files moved to Bin can be restored anytime before permanent deletion.
          </p>
        </div>
      ) : (
        <ul className="flex-1 divide-y divide-slate-800 overflow-y-auto">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-slate-800/40"
            >
              <div className="flex min-w-0 items-center gap-3">
                {item.is_folder ? (
                  <Folder className="h-5 w-5 shrink-0 text-sky-400" />
                ) : (
                  <FileIcon className="h-5 w-5 shrink-0 text-slate-300" />
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-100">{item.name}</p>
                  <p className="text-xs text-slate-500">
                    {item.is_folder ? "Folder" : formatBytes(item.size_bytes)}
                    {item.trashed_at
                      ? ` · Deleted ${new Date(item.trashed_at).toLocaleString()}`
                      : ""}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleRestore(item)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Restore
                </button>
                <button
                  type="button"
                  onClick={() => void handlePermanentDelete(item)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-slate-800"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete Forever
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title || ""}
        message={confirmState?.message || ""}
        confirmLabel="Delete Permanently"
        variant="danger"
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />
    </section>
  );
}
