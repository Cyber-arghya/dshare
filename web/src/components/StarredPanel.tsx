"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Download,
  File as FileIcon,
  Folder,
  FolderOpen,
  RefreshCw,
  Share2,
  Star,
} from "lucide-react";
import { apiFetch, FileItem, formatBytes } from "@/lib/api";

interface StarredPanelProps {
  onOpenFolder: (folder: FileItem) => void;
  onDownload: (item: FileItem) => Promise<void>;
  onShare: (item: FileItem) => void;
  onChanged: () => void;
}

export function StarredPanel({
  onOpenFolder,
  onDownload,
  onShare,
  onChanged,
}: StarredPanelProps) {
  const [items, setItems] = useState<FileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStarred = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<{ files: FileItem[] }>("/files/starred");
      setItems(res.files);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStarred();
  }, [loadStarred]);

  const handleUnstar = async (item: FileItem) => {
    await apiFetch(`/files/${item.id}/star`, {
      method: "PATCH",
      body: JSON.stringify({ starred: false }),
    });
    await loadStarred();
    onChanged();
  };

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
        Loading starred items...
      </div>
    );
  }

  return (
    <section className="flex flex-1 flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <Star className="h-4 w-4 fill-amber-400 text-amber-400" />
          <h2 className="text-sm font-semibold text-slate-100">Starred Files & Folders</h2>
          <span className="text-xs text-slate-500">({items.length})</span>
        </div>

        <button
          type="button"
          onClick={() => void loadStarred()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {error && (
        <p className="border-b border-slate-800 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          {error}
        </p>
      )}

      {items.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <Star className="h-10 w-10 text-slate-700" />
          <p className="mt-3 text-sm font-medium text-slate-300">No starred items yet</p>
          <p className="mt-1 text-xs text-slate-500">
            Right-click or tap ⋮ on any file or folder in My Vault and choose Add Star.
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
                  <Folder className="h-5 w-5 shrink-0 fill-sky-400/25 text-sky-400" />
                ) : (
                  <FileIcon className="h-5 w-5 shrink-0 text-amber-400" />
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-100">{item.name}</p>
                  <p className="text-xs text-slate-500">
                    {item.is_folder ? "Folder" : formatBytes(item.size_bytes)}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {item.is_folder ? (
                  <button
                    type="button"
                    onClick={() => onOpenFolder(item)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-sky-300 hover:bg-slate-700"
                  >
                    <FolderOpen className="h-3.5 w-3.5" /> Open
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void onDownload(item)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                      title="Download"
                    >
                      <Download className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onShare(item)}
                      className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-sky-400"
                      title="Share"
                    >
                      <Share2 className="h-4 w-4" />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => void handleUnstar(item)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-amber-300 hover:bg-slate-800"
                  title="Remove Star"
                >
                  <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" /> Unstar
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
