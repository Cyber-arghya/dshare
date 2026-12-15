"use client";

import React, { useCallback, useEffect, useState } from "react";
import { CloudDownload, ExternalLink } from "lucide-react";
import { apiFetch } from "@/lib/api";

interface ExportStatus {
  id: string;
  status: "pending" | "ready" | "revoked";
  drive_url?: string | null;
  created_at: string;
}

export function RequestMyDataCard() {
  const [dataRequest, setDataRequest] = useState<ExportStatus | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await apiFetch<{ request: ExportStatus | null }>("/account/export-request");
      setDataRequest(res.request);
    } catch {
      setDataRequest(null);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  return (
    <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/60 p-4 text-left">
      <div className="flex items-center gap-2">
        <CloudDownload className="h-4 w-4 text-amber-400" />
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-200">
          Request My Data (Full Vault Download)
        </h3>
      </div>
      <p className="text-xs text-slate-400">
        Need your files? Send an urgent request to the 5TB Vault Owner to receive a direct Google Drive download link.
      </p>
      {error && <p className="text-xs text-rose-300">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={requesting || dataRequest?.status === "pending"}
          onClick={async () => {
            setRequesting(true);
            setError(null);
            try {
              await apiFetch("/account/export-request", { method: "POST" });
              await loadStatus();
            } catch (err) {
              setError((err as Error).message);
            } finally {
              setRequesting(false);
            }
          }}
          className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
        >
          {dataRequest?.status === "pending"
            ? "Request Pending Admin..."
            : requesting
              ? "Sending..."
              : "Request My Data"}
        </button>
        {dataRequest?.status === "ready" && dataRequest.drive_url && (
          <a
            href={dataRequest.drive_url}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25"
          >
            <ExternalLink className="h-3.5 w-3.5" /> Download My Data (Drive)
          </a>
        )}
      </div>
    </div>
  );
}
