"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Check, Copy, Link2, Lock, RefreshCw, Trash2 } from "lucide-react";
import { apiFetch, formatBytes } from "@/lib/api";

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

export function MySharesPanel() {
  const [shares, setShares] = useState<ShareLinkItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadShares = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<{ shares: ShareLinkItem[] }>("/share");
      setShares(res.shares);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadShares();
  }, [loadShares]);

  const handleCopy = async (item: ShareLinkItem) => {
    const url = `${window.location.origin}/s/${item.short_token}`;
    await navigator.clipboard.writeText(url);
    setCopiedId(item.id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleRevoke = async (item: ShareLinkItem) => {
    if (!confirm(`Revoke share link for "${item.file_name}"?`)) return;
    await apiFetch(`/share/${item.id}`, { method: "DELETE" });
    await loadShares();
  };

  if (loading) {
    return <p className="p-6 text-center text-sm text-slate-400">Loading active shares...</p>;
  }

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <Link2 className="h-4 w-4 text-sky-400" />
          <h2 className="text-sm font-semibold text-slate-100">My Active Share Links</h2>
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

      {shares.length === 0 ? (
        <p className="p-8 text-center text-sm text-slate-500">
          No active share links. Share a file from My Vault to see it here.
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
                  <p className="truncate text-sm font-medium text-slate-100">
                    {item.file_name}
                  </p>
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
                  onClick={() => void handleCopy(item)}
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
                  onClick={() => void handleRevoke(item)}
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
  );
}
