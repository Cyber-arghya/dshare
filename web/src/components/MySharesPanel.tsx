"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Check, Copy, ExternalLink, FolderHeart, Link2, Lock, RefreshCw, Trash2 } from "lucide-react";
import { apiFetch, formatBytes } from "@/lib/api";
import { ConfirmDialog } from "@/components/ConfirmDialog";

interface ShareLinkItem {
  id: string;
  file_id: string;
  file_name: string;
  size_bytes: number;
  short_token: string;
  password_protected: boolean;
  expires_at?: string | null;
  created_at: string;
}

interface AlbumShareItem {
  id: string;
  title: string;
  short_token: string;
  password_protected: boolean;
  expires_at?: string | null;
  item_count: number;
  total_bytes: number;
  created_at: string;
}

export function MySharesPanel() {
  const [shares, setShares] = useState<ShareLinkItem[]>([]);
  const [albums, setAlbums] = useState<AlbumShareItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{ title: string; message: string; onConfirm: () => void } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadShares = useCallback(async () => {
    setError(null);
    try {
      const [fileRes, albumRes] = await Promise.all([
        apiFetch<{ shares: ShareLinkItem[] }>("/share"),
        apiFetch<{ albums: AlbumShareItem[] }>("/share/albums"),
      ]);
      setShares(fileRes.shares || []);
      setAlbums(albumRes.albums || []);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadShares();
  }, [loadShares]);

  const handleCopy = async (id: string, pathPrefix: "/s/" | "/a/", token: string) => {
    const url = `${window.location.origin}${pathPrefix}${token}`;
    await navigator.clipboard.writeText(url);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleRevokeFile = (item: ShareLinkItem) => {
    setConfirmState({
      title: "Revoke Share Link?",
      message: `Revoke share link for "${item.file_name}"?`,
      onConfirm: async () => {
        setConfirmState(null);
        await apiFetch(`/share/${item.id}`, { method: "DELETE" });
        await loadShares();
      },
    });
  };

  const handleRevokeAlbum = (album: AlbumShareItem) => {
    setConfirmState({
      title: "Revoke Album Link?",
      message: `Revoke & delete album share link "${album.title}"?`,
      onConfirm: async () => {
        setConfirmState(null);
        await apiFetch(`/share/album/${album.id}`, { method: "DELETE" });
        await loadShares();
      },
    });
  };

  if (loading) {
    return <p className="p-6 text-center text-sm text-slate-400">Loading active shares...</p>;
  }

  return (
    <div className="space-y-4">
      {/* Shared Albums */}
      <section className="rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <FolderHeart className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Shared Album Links ({albums.length})
            </h2>
          </div>
          <button
            type="button"
            onClick={() => void loadShares()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>

        {error && (
          <p className="border-b border-slate-800 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
            {error}
          </p>
        )}

        {albums.length === 0 ? (
          <p className="p-6 text-center text-xs text-slate-500">
            No shared albums yet. Select photos in Photos or create one in the Albums tab.
          </p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {albums.map((album) => (
              <li
                key={album.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-slate-800/40"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-300">
                      Album
                    </span>
                    <p className="truncate text-sm font-medium text-slate-100">{album.title}</p>
                    {album.password_protected && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                        <Lock className="h-2.5 w-2.5" /> Protected
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {album.item_count} items · {formatBytes(album.total_bytes)} ·{" "}
                    {album.expires_at
                      ? `Expires ${new Date(album.expires_at).toLocaleString()}`
                      : "Never expires"}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopy(album.id, "/a/", album.short_token)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                  >
                    {copiedId === album.id ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" /> Copy Link
                      </>
                    )}
                  </button>
                  <a
                    href={`/a/${album.short_token}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open album"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> Open
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleRevokeAlbum(album)}
                    title="Revoke album link"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-slate-800"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Revoke
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Single-File Share Links */}
      <section className="rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-sky-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              File Share Links ({shares.length})
            </h2>
          </div>
        </div>

        {shares.length === 0 ? (
          <p className="p-6 text-center text-xs text-slate-500">
            No active file share links. Share a file from My Vault to see it here.
          </p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {shares.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-slate-800/40"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="truncate text-sm font-medium text-slate-100">{item.file_name}</p>
                    {item.password_protected && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                        <Lock className="h-2.5 w-2.5" /> Protected
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500">
                    {formatBytes(item.size_bytes)} ·{" "}
                    {item.expires_at
                      ? `Expires ${new Date(item.expires_at).toLocaleString()}`
                      : "Never expires"}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopy(item.id, "/s/", item.short_token)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                  >
                    {copiedId === item.id ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" /> Copy Link
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRevokeFile(item)}
                    title="Revoke share link"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-slate-800"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Revoke
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title || ""}
        message={confirmState?.message || ""}
        confirmLabel="Revoke"
        variant="danger"
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
}
