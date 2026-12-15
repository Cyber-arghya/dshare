"use client";

import React, { useCallback, useEffect, useState } from "react";
import { DownloadCloud, ExternalLink, RefreshCw, ShieldAlert, Trash2, XCircle } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { ConfirmDialog } from "@/components/ConfirmDialog";

interface ExportRequestItem {
  id: string;
  user_id: string;
  user_email: string;
  user_uid: string;
  status: "pending" | "ready" | "revoked";
  drive_url?: string | null;
  created_at: string;
}

export function AdminExportRequestsPanel() {
  const [requests, setRequests] = useState<ExportRequestItem[]>([]);
  const [customUrl, setCustomUrl] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ requests: ExportRequestItem[] }>("/admin/export-requests");
      setRequests(res.requests || []);
    } catch {
      setRequests([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleFulfill = async (id: string) => {
    setBusyId(id);
    setErr(null);
    setMsg(null);
    try {
      await apiFetch(`/admin/export-requests/${id}/fulfill`, {
        method: "POST",
        body: JSON.stringify({ drive_url: (customUrl[id] || "").trim() }),
      });
      setMsg("Data export Drive link shared & user notified.");
      await load();
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async (id: string) => {
    setBusyId(id);
    setErr(null);
    try {
      await apiFetch(`/admin/export-requests/${id}/revoke`, { method: "POST" });
      await load();
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (id: string) => {
    setBusyId(id);
    setErr(null);
    try {
      await apiFetch(`/admin/export-requests/${id}/reject`, { method: "POST" });
      setMsg("Export request rejected.");
      await load();
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setBusyId(id);
    setErr(null);
    try {
      await apiFetch(`/admin/export-requests/${id}`, { method: "DELETE" });
      setMsg("Export request removed from history.");
      await load();
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const pendingCount = requests.filter((r) => r.status === "pending").length;

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900">
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <DownloadCloud className="h-4 w-4 text-amber-400" />
          <h2 className="text-sm font-semibold text-slate-100">
            Data Export Requests ({requests.length})
          </h2>
          {pendingCount > 0 && (
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
              {pendingCount} Pending
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
        >
          <RefreshCw className="h-3 w-3" /> Refresh
        </button>
      </div>

      <div className="p-4 text-xs">
        {err && <p className="mb-2 rounded bg-rose-500/10 p-2 text-rose-300">{err}</p>}
        {msg && <p className="mb-2 rounded bg-emerald-500/10 p-2 text-emerald-300">{msg}</p>}

        {requests.length === 0 ? (
          <p className="text-slate-500">No data export requests yet.</p>
        ) : (
          <div className="space-y-2">
            {requests.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2.5"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-100">{r.user_email}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                      {r.user_uid}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                        r.status === "ready"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : r.status === "revoked"
                            ? "bg-rose-500/15 text-rose-300"
                            : "bg-amber-500/20 text-amber-300"
                      }`}
                    >
                      {r.status}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    Requested {new Date(r.created_at).toLocaleString()}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {r.status === "pending" && (
                    <>
                      <input
                        value={customUrl[r.id] || ""}
                        onChange={(e) =>
                          setCustomUrl((prev) => ({ ...prev, [r.id]: e.target.value }))
                        }
                        placeholder="Optional custom Drive URL (auto if blank)"
                        className="w-56 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-slate-200"
                      />
                      <button
                        type="button"
                        disabled={busyId === r.id}
                        onClick={() => void handleFulfill(r.id)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <ShieldAlert className="h-3.5 w-3.5" /> Share Drive Link
                      </button>
                      <button
                        type="button"
                        disabled={busyId === r.id}
                        onClick={() => void handleReject(r.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                    </>
                  )}
                  {r.status === "ready" && r.drive_url && (
                    <>
                      <a
                        href={r.drive_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 px-2.5 py-1 text-sky-300 hover:bg-sky-500/10"
                      >
                        <ExternalLink className="h-3 w-3" /> Open Link
                      </a>
                      <button
                        type="button"
                        disabled={busyId === r.id}
                        onClick={() => void handleRevoke(r.id)}
                        className="rounded-lg border border-rose-500/40 px-2.5 py-1 text-rose-300 hover:bg-rose-500/10"
                      >
                        Revoke
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={busyId === r.id}
                    onClick={() => setDeleteId(r.id)}
                    title="Delete from history"
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2 py-1 text-slate-300 hover:border-rose-500/40 hover:text-rose-300 disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(deleteId)}
        title="Delete Export Request?"
        message="Remove this data export request from history?"
        confirmLabel="Delete"
        variant="danger"
        onCancel={() => setDeleteId(null)}
        onConfirm={() => {
          if (deleteId) {
            const target = deleteId;
            setDeleteId(null);
            void handleDelete(target);
          }
        }}
      />
    </section>
  );
}
