"use client";

import React, { useCallback, useEffect, useState } from "react";
import { CheckCircle2, KeyRound, Plus } from "lucide-react";
import { apiFetch } from "@/lib/api";

interface OAuthAppItem {
  id: string;
  name: string;
  client_id: string;
  cap_limit: number;
  prior_used_offset: number;
  tracked_used: number;
  total_used: number;
  is_active: boolean;
  created_at: string;
}

export function AdminOAuthAppsPanel({ onChanged }: { onChanged?: () => void }) {
  const [apps, setApps] = useState<OAuthAppItem[]>([]);
  const [name, setName] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [capLimit, setCapLimit] = useState("100");
  const [priorOffset, setPriorOffset] = useState("0");
  const [activateNow, setActivateNow] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadApps = useCallback(async () => {
    try {
      const res = await apiFetch<{ oauth_apps: OAuthAppItem[] }>("/admin/oauth-apps");
      setApps(res.oauth_apps || []);
    } catch {
      setApps([]);
    }
  }, []);

  useEffect(() => {
    void loadApps();
  }, [loadApps]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErr(null);
    setMsg(null);
    try {
      await apiFetch("/admin/oauth-apps", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          client_id: clientId.trim(),
          client_secret: clientSecret.trim(),
          cap_limit: Number.parseInt(capLimit, 10) || 100,
          prior_used_offset: Number.parseInt(priorOffset, 10) || 0,
          activate: activateNow,
        }),
      });
      setName("");
      setClientId("");
      setClientSecret("");
      setPriorOffset("0");
      setMsg("New Google OAuth project added.");
      await loadApps();
      onChanged?.();
    } catch (e2) {
      setErr((e2 as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleActivate = async (id: string) => {
    setErr(null);
    setMsg(null);
    try {
      await apiFetch(`/admin/oauth-apps/${id}/activate`, { method: "POST" });
      setMsg("Switched active Google OAuth project for new connections.");
      await loadApps();
      onChanged?.();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  };

  const handleOffsetSync = async (app: OAuthAppItem, nextOffset: number) => {
    setErr(null);
    try {
      await apiFetch(`/admin/oauth-apps/${app.id}`, {
        method: "PATCH",
        body: JSON.stringify({ cap_limit: app.cap_limit, prior_used_offset: Math.max(0, nextOffset) }),
      });
      await loadApps();
      onChanged?.();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-cyan-400" />
          <h2 className="text-sm font-semibold text-slate-100">
            Google OAuth Migration Projects (100-User Cap Rotation)
          </h2>
        </div>
        <span className="text-[11px] text-slate-400">
          Old connected Gmails stay working on their original project; new connections use the Active project.
        </span>
      </div>

      <div className="space-y-4 p-4 text-xs">
        {err && <p className="rounded bg-rose-500/10 p-2 text-rose-300">{err}</p>}
        {msg && <p className="rounded bg-emerald-500/10 p-2 text-emerald-300">{msg}</p>}

        {apps.length > 0 && (
          <div className="space-y-2">
            {apps.map((a) => (
              <div
                key={a.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-100">{a.name}</span>
                    {a.is_active && (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" /> ACTIVE
                      </span>
                    )}
                    <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                      {a.total_used} / {a.cap_limit} used
                    </span>
                  </div>
                  <p className="mt-1 truncate font-mono text-[11px] text-slate-500">
                    {a.client_id}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1 text-[11px] text-slate-400">
                    Prior Offset:
                    <input
                      type="number"
                      min={0}
                      defaultValue={a.prior_used_offset}
                      onBlur={(e) => {
                        const val = Number.parseInt(e.target.value, 10) || 0;
                        if (val !== a.prior_used_offset) void handleOffsetSync(a, val);
                      }}
                      className="w-14 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-center text-slate-200"
                    />
                  </label>
                  {!a.is_active && (
                    <button
                      type="button"
                      onClick={() => void handleActivate(a.id)}
                      className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 font-semibold text-cyan-300 hover:bg-cyan-500/20"
                    >
                      Activate
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        <form onSubmit={handleCreate} className="grid gap-2.5 rounded-lg border border-slate-800 bg-slate-950/50 p-3 sm:grid-cols-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Project Name (e.g. Dshare Project 2)"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-slate-100"
            required
          />
          <div className="flex gap-2">
            <input
              type="number"
              min={1}
              value={capLimit}
              onChange={(e) => setCapLimit(e.target.value)}
              placeholder="Cap (100)"
              className="w-24 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-100"
            />
            <input
              type="number"
              min={0}
              value={priorOffset}
              onChange={(e) => setPriorOffset(e.target.value)}
              placeholder="Offset (0)"
              className="w-24 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1.5 text-slate-100"
            />
            <label className="flex items-center gap-1.5 text-slate-300">
              <input
                type="checkbox"
                checked={activateNow}
                onChange={(e) => setActivateNow(e.target.checked)}
              />
              Activate now
            </label>
          </div>
          <input
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="Google OAuth Client ID"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-slate-100"
            required
          />
          <div className="flex gap-2">
            <input
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder="Google OAuth Client Secret"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-slate-100"
              required
            />
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1 rounded-lg bg-cyan-600 px-3 py-1.5 font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" /> Add
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
