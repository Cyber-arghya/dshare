"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  HardDrive,
  Lock,
  Plus,
  RefreshCw,
  Trash2,
  Unlock,
} from "lucide-react";
import { apiFetch, formatBytes } from "@/lib/api";
import { ConfirmDialog } from "@/components/ConfirmDialog";

interface MasterDriveItem {
  id: number;
  label: string;
  email: string;
  root_folder_id: string;
  is_write_target: boolean;
  is_readonly: boolean;
  file_count: number;
  used_db_bytes: number;
  drive_limit_bytes: number;
  drive_used_bytes: number;
}

export function AdminMasterDrivesPanel({ onChanged }: { onChanged?: () => void }) {
  const [drives, setDrives] = useState<MasterDriveItem[]>([]);
  const [hasDefaultOAuth, setHasDefaultOAuth] = useState(true);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [label, setLabel] = useState("Master Drive 2");
  const [email, setEmail] = useState("");
  const [useDefaultOAuth, setUseDefaultOAuth] = useState(true);
  const [clientID, setClientID] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [authInput, setAuthInput] = useState("");
  const [setWriteTarget, setSetWriteTarget] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    tone: "danger" | "primary";
    onConfirm: () => Promise<void>;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{
        drives: MasterDriveItem[];
        has_default_oauth: boolean;
      }>("/admin/master-drives");
      setDrives(res.drives || []);
      setHasDefaultOAuth(res.has_default_oauth);
      if (!res.has_default_oauth) setUseDefaultOAuth(false);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const redirectURI = "http://localhost:8080/migrate/google/callback";

  const openAuth = async () => {
    setErr(null);
    try {
      const res = await apiFetch<{ auth_url: string }>("/admin/master-drives/auth-url", {
        method: "POST",
        body: JSON.stringify({
          client_id: useDefaultOAuth ? "" : clientID,
          redirect_uri: redirectURI,
        }),
      });
      window.open(res.auth_url, "_blank", "noopener,noreferrer");
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const extractCode = (raw: string): string => {
    const trimmed = raw.trim();
    if (trimmed.includes("code=")) {
      try {
        return new URL(trimmed).searchParams.get("code") || trimmed;
      } catch {
        const m = trimmed.match(/code=([^&]+)/);
        return m ? decodeURIComponent(m[1]) : trimmed;
      }
    }
    return trimmed;
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setMsg(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{
        drive: MasterDriveItem;
        drive_limit_bytes: number;
      }>("/admin/master-drives", {
        method: "POST",
        body: JSON.stringify({
          label: label.trim() || "Master Drive",
          email: email.trim(),
          client_id: useDefaultOAuth ? "" : clientID.trim(),
          client_secret: useDefaultOAuth ? "" : clientSecret.trim(),
          auth_code: extractCode(authInput),
          redirect_uri: redirectURI,
          set_write_target: setWriteTarget,
        }),
      });
      const cap = res.drive_limit_bytes > 0 ? formatBytes(res.drive_limit_bytes) : "Unknown";
      setMsg(`Connected "${res.drive.label}" (${cap}) to Master Drive Pool!`);
      setAuthInput("");
      setEmail("");
      setShowAdd(false);
      await load();
      onChanged?.();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const totalLimit = drives.reduce((s, d) => s + (d.drive_limit_bytes || 0), 0);
  const totalUsed = drives.reduce((s, d) => s + (d.drive_used_bytes || 0), 0);

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <HardDrive className="h-4 w-4 text-sky-400" />
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Multi-Master Drive Pool ({drives.length})
            </h3>
            <p className="text-[11px] text-slate-400">
              Combined Capacity:{" "}
              <span className="font-semibold text-sky-300">
                {formatBytes(totalUsed)} / {formatBytes(totalLimit)}
              </span>{" "}
              (auto-detects 15 GB / 2 TB / 5 TB per Gmail)
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" /> Connect Master Drive
          </button>
        </div>
      </div>

      {msg && (
        <p className="mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          {msg}
        </p>
      )}
      {err && (
        <p className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {err}
        </p>
      )}

      {showAdd && (
        <form
          onSubmit={handleAdd}
          className="mt-3 space-y-2.5 rounded-xl border border-slate-700 bg-slate-950/70 p-3 text-xs"
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Label (e.g. Master Drive 2)"
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
            />
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Gmail address (note only, optional)"
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
            />
          </div>

          {hasDefaultOAuth && (
            <label className="flex items-center gap-2 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={useDefaultOAuth}
                onChange={(e) => setUseDefaultOAuth(e.target.checked)}
              />
              Reuse existing Google OAuth Client ID & Secret (zero extra setup)
            </label>
          )}

          {!useDefaultOAuth && (
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                required
                value={clientID}
                onChange={(e) => setClientID(e.target.value)}
                placeholder="Google Client ID"
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              />
              <input
                type="password"
                required
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder="Google Client Secret"
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void openAuth()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 font-medium text-sky-300 hover:bg-sky-500/20"
            >
              <ExternalLink className="h-3.5 w-3.5" /> 1. Authorize New Gmail
            </button>
            <label className="flex items-center gap-1.5 text-[11px] text-slate-300">
              <input
                type="checkbox"
                checked={setWriteTarget}
                onChange={(e) => setSetWriteTarget(e.target.checked)}
              />
              Set as Active Write Target for new uploads
            </label>
          </div>
          <p className="text-[11px] text-slate-400">
            After approving in the popup tab, even if <code className="text-sky-300">localhost:8080</code> shows &quot;can&apos;t be reached&quot;, copy the full URL from that tab&apos;s address bar (containing <code className="text-sky-300">code=...</code>) and paste it below.
          </p>

          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              type="text"
              required
              value={authInput}
              onChange={(e) => setAuthInput(e.target.value)}
              placeholder="2. Paste redirect URL or authorization code here"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
            />
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {submitting ? "Connecting..." : "Add Master Drive"}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="mt-3 text-xs text-slate-400">Loading master drives...</p>
      ) : (
        <div className="mt-3 space-y-2">
          {drives.map((d) => {
            const pct =
              d.drive_limit_bytes > 0
                ? Math.min(100, Math.round((d.drive_used_bytes / d.drive_limit_bytes) * 100))
                : 0;
            return (
              <div
                key={d.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-100">
                      #{d.id} · {d.label}
                    </span>
                    {d.email && <span className="text-[11px] text-slate-400">({d.email})</span>}
                    {d.is_write_target && (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" /> Active Write Target
                      </span>
                    )}
                    {d.is_readonly && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                        <Lock className="h-3 w-3" /> Read-Only
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                    <span>
                      Drive: {formatBytes(d.drive_used_bytes)} /{" "}
                      {d.drive_limit_bytes > 0 ? formatBytes(d.drive_limit_bytes) : "Checking..."} ({pct}%)
                    </span>
                    <span>Dshare files: {d.file_count} ({formatBytes(d.used_db_bytes)})</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {!d.is_write_target && !d.is_readonly && (
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmState({
                          title: "Switch Active Write Target?",
                          message: `Route all new uploads and new users to "#${d.id} · ${d.label}"? Existing files remain safe on their original drives.`,
                          confirmLabel: "Set Write Target",
                          tone: "primary",
                          onConfirm: async () => {
                            await apiFetch(`/admin/master-drives/${d.id}`, {
                              method: "PATCH",
                              body: JSON.stringify({ is_write_target: true }),
                            });
                            await load();
                            onChanged?.();
                          },
                        })
                      }
                      className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20"
                    >
                      Set Write Target
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmState({
                        title: d.is_readonly ? "Enable Writes?" : "Mark Read-Only?",
                        message: d.is_readonly
                          ? `Allow new uploads on "#${d.id} · ${d.label}" again?`
                          : `Mark "#${d.id} · ${d.label}" as Read-Only? Existing files will still stream & download normally.`,
                        confirmLabel: d.is_readonly ? "Enable Writes" : "Mark Read-Only",
                        tone: "primary",
                        onConfirm: async () => {
                          await apiFetch(`/admin/master-drives/${d.id}`, {
                            method: "PATCH",
                            body: JSON.stringify({ is_readonly: !d.is_readonly }),
                          });
                          await load();
                          onChanged?.();
                        },
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                  >
                    {d.is_readonly ? <Unlock className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
                    {d.is_readonly ? "Unlock" : "Read-Only"}
                  </button>
                  {d.id !== 1 && d.file_count === 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setConfirmState({
                          title: "Remove Master Drive?",
                          message: `Remove empty "#${d.id} · ${d.label}" from the pool?`,
                          confirmLabel: "Remove",
                          tone: "danger",
                          onConfirm: async () => {
                            await apiFetch(`/admin/master-drives/${d.id}`, {
                              method: "DELETE",
                            });
                            await load();
                            onChanged?.();
                          },
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {confirmState && (
        <ConfirmDialog
          open={true}
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          variant={confirmState.tone}
          onCancel={() => setConfirmState(null)}
          onConfirm={() => {
            const fn = confirmState.onConfirm;
            setConfirmState(null);
            void fn();
          }}
        />
      )}
    </div>
  );
}
