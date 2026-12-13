"use client";

import React, { useState } from "react";
import { ExternalLink, ShieldCheck } from "lucide-react";
import { apiFetch, setToken, User } from "@/lib/api";

interface SetupWizardProps {
  driveConfigured: boolean;
  onComplete: (user: User) => void;
}

export function SetupWizard({ driveConfigured, onComplete }: SetupWizardProps) {
  const [adminEmail, setAdminEmail] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [quotaTB, setQuotaTB] = useState("5");
  const [clientID, setClientID] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [authInput, setAuthInput] = useState("");
  const [authURL, setAuthURL] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const redirectURI = "http://localhost:8080/migrate/google/callback";

  const handleGetAuthURL = async () => {
    setError(null);
    try {
      const res = await apiFetch<{ auth_url: string }>("/setup/google-auth-url", {
        method: "POST",
        body: JSON.stringify({ client_id: clientID, redirect_uri: redirectURI }),
      });
      setAuthURL(res.auth_url);
      window.open(res.auth_url, "_blank", "noopener,noreferrer");
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const extractCode = (raw: string): string => {
    const trimmed = raw.trim();
    if (trimmed.includes("code=")) {
      try {
        const parsed = new URL(trimmed);
        return parsed.searchParams.get("code") || trimmed;
      } catch {
        const match = trimmed.match(/code=([^&]+)/);
        return match ? decodeURIComponent(match[1]) : trimmed;
      }
    }
    return trimmed;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const tb = Number(quotaTB) || 5;
      const quotaBytes = Math.round(tb * 1024 * 1024 * 1024 * 1024);
      const code = extractCode(authInput);

      const res = await apiFetch<{ token: string; user: User }>("/setup/complete", {
        method: "POST",
        body: JSON.stringify({
          admin_email: adminEmail,
          admin_password: adminPassword,
          quota_bytes: quotaBytes,
          client_id: clientID,
          client_secret: clientSecret,
          auth_code: code,
          redirect_uri: redirectURI,
        }),
      });
      setToken(res.token);
      onComplete(res.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-sky-500/10 p-2.5 text-sky-400">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-slate-100">Dshare First-Time Setup</h1>
            <p className="text-xs text-slate-400">
              Create your main Admin account and connect Google Drive storage
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-300">
              1. Admin Account
            </h2>
            <input
              type="email"
              required
              value={adminEmail}
              onChange={(e) => setAdminEmail(e.target.value)}
              placeholder="Admin Email"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                type="password"
                required
                minLength={8}
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                placeholder="Password (min 8 chars)"
                className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
              />
              <input
                type="number"
                min="1"
                value={quotaTB}
                onChange={(e) => setQuotaTB(e.target.value)}
                placeholder="TB"
                aria-label="Admin quota in TB"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
              />
            </div>
          </div>

          {!driveConfigured && (
            <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-300">
                2. Google Drive OAuth2
              </h2>
              <input
                type="text"
                required
                value={clientID}
                onChange={(e) => setClientID(e.target.value)}
                placeholder="Google Client ID"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
              <input
                type="password"
                required
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder="Google Client Secret"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
              <button
                type="button"
                onClick={() => void handleGetAuthURL()}
                disabled={!clientID}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-sky-300 hover:bg-slate-700 disabled:opacity-50"
              >
                <ExternalLink className="h-3.5 w-3.5" /> Authorize Google Drive
              </button>
              {authURL && (
                <p className="text-[11px] text-slate-400">
                  After approving in Google, paste the full redirect URL (or code) below:
                </p>
              )}
              <input
                type="text"
                required
                value={authInput}
                onChange={(e) => setAuthInput(e.target.value)}
                placeholder="Paste redirect URL or authorization code"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
            </div>
          )}

          {error && <p className="text-xs text-rose-400">{error}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-sky-600 py-2.5 text-sm font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
          >
            {loading ? "Configuring Cloud..." : "Complete Setup & Launch"}
          </button>
        </form>
      </div>
    </main>
  );
}
