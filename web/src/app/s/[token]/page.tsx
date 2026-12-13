"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Download, File as FileIcon, Lock } from "lucide-react";
import { API_BASE, ensureApiBase, formatBytes } from "@/lib/api";

interface ShareMeta {
  file_name: string;
  mime_type: string;
  size_bytes: number;
  password_protected: boolean;
  expires_at: string | null;
}

export default function ShareDownloadPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token;

  const [meta, setMeta] = useState<ShareMeta | null>(null);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    if (!token) return;
    ensureApiBase()
      .then((base) => fetch(`${base}/s/${token}`))
      .then(async (res) => {
        if (!res.ok) {
          const body = await res.json().catch(() => ({ error: "Unavailable" }));
          throw new Error(body.error || "Link unavailable");
        }
        return res.json() as Promise<ShareMeta>;
      })
      .then(setMeta)
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoading(false));
  }, [token]);

  const handleDownload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !meta) return;
    setError(null);
    setDownloading(true);

    try {
      const headers = new Headers();
      if (password) headers.set("X-Share-Password", password);

      const res = await fetch(`${API_BASE}/s/${token}/download`, { headers });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: "Download failed" }));
        throw new Error(body.error || "Download failed");
      }

      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = meta.file_name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDownloading(false);
    }
  };

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center text-sm text-slate-400">
        Checking share link...
      </main>
    );
  }

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        {!meta ? (
          <p className="text-center text-sm text-rose-400">
            {error || "Share link not found or expired."}
          </p>
        ) : (
          <form onSubmit={handleDownload} className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-sky-500/10 p-3 text-sky-400">
                <FileIcon className="h-6 w-6" />
              </div>
              <div className="min-w-0">
                <h1 className="truncate text-base font-semibold text-slate-100">
                  {meta.file_name}
                </h1>
                <p className="text-xs text-slate-400">
                  {formatBytes(meta.size_bytes)} · {meta.mime_type}
                </p>
              </div>
            </div>

            {meta.password_protected && (
              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-300">
                  <Lock className="h-3.5 w-3.5 text-amber-400" /> Password Required
                </label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
                />
              </div>
            )}

            {error && <p className="text-xs text-rose-400">{error}</p>}

            <button
              type="submit"
              disabled={downloading}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-sky-600 py-2.5 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <Download className="h-4 w-4" />
              {downloading ? "Downloading..." : "Download File"}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
