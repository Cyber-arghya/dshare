"use client";

import React, { useCallback, useEffect, useState } from "react";
import { CloudUpload, Database, Download, RefreshCw } from "lucide-react";
import { apiFetch, ensureApiBase, formatBytes, getToken } from "@/lib/api";
import { ConfirmDialog } from "@/components/ConfirmDialog";

interface BackupStatus {
  r2_configured: boolean;
  r2_bucket: string;
  last_backup_at?: string;
  last_backup_date?: string;
  last_backup_bytes?: string;
  last_backup_error?: string;
}

export function AdminBackupPanel() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [busyR2, setBusyR2] = useState(false);
  const [busyDl, setBusyDl] = useState(false);
  const [confirmR2, setConfirmR2] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<BackupStatus>("/admin/backup/status");
      setStatus(res);
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleR2Backup = async () => {
    setConfirmR2(false);
    setBusyR2(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await apiFetch<{ size_bytes: number }>("/admin/backup/r2", { method: "POST" });
      setMsg(`Backup uploaded to Cloudflare R2 (${formatBytes(res.size_bytes)}).`);
      await load();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusyR2(false);
    }
  };

  const handleDownloadBackup = async () => {
    setBusyDl(true);
    setErr(null);
    try {
      const base = await ensureApiBase();
      const token = getToken();
      const res = await fetch(`${base}/admin/backup/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) throw new Error("Failed to download database backup.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `dshare-backup-${new Date().toISOString().slice(0, 10)}.sql.gz`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusyDl(false);
    }
  };

  const sizeNum = Number.parseInt(status?.last_backup_bytes || "0", 10) || 0;

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-100">
            Database Backup (Portable R2 + Direct Download)
          </h2>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
        >
          <RefreshCw className="h-3 w-3" /> Refresh
        </button>
      </div>

      <div className="space-y-3 p-4 text-xs">
        {err && <p className="rounded bg-rose-500/10 p-2 text-rose-300">{err}</p>}
        {msg && <p className="rounded bg-emerald-500/10 p-2 text-emerald-300">{msg}</p>}

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3">
          <div className="space-y-1">
            <p className="text-slate-200">
              Auto Daily R2:{" "}
              <span
                className={
                  status?.r2_configured
                    ? "font-semibold text-emerald-300"
                    : "font-semibold text-amber-300"
                }
              >
                {status?.r2_configured ? `Active (${status.r2_bucket})` : "Not Configured in .env"}
              </span>
            </p>
            <p className="text-[11px] text-slate-400">
              {status?.last_backup_at
                ? `Last R2 Backup: ${new Date(status.last_backup_at).toLocaleString()} (${formatBytes(sizeNum)})`
                : "No R2 backup uploaded yet."}
            </p>
            {status?.last_backup_error && (
              <p className="text-[11px] text-rose-400">Last Error: {status.last_backup_error}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!status?.r2_configured || busyR2}
              onClick={() => setConfirmR2(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <CloudUpload className="h-3.5 w-3.5" />
              {busyR2 ? "Uploading..." : "Backup to R2 Now"}
            </button>

            <button
              type="button"
              disabled={busyDl}
              onClick={() => void handleDownloadBackup()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              {busyDl ? "Preparing..." : "Download Backup (.sql.gz)"}
            </button>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmR2}
        title="Upload Backup to Cloudflare R2?"
        message="Create a fresh compressed PostgreSQL dump and upload it to your Cloudflare R2 bucket now?"
        confirmLabel="Upload to R2"
        onConfirm={() => void handleR2Backup()}
        onCancel={() => setConfirmR2(false)}
      />
    </section>
  );
}
