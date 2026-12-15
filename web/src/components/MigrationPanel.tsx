"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  CheckSquare,
  ChevronRight,
  CloudDownload,
  Download,
  ExternalLink,
  File as FileIcon,
  FileArchive,
  Folder,
  HardDrive,
  Mail,
  Pause,
  Play,
  RefreshCw,
  Square,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, formatBytes, getToken } from "@/lib/api";
import { MigrationJob, useTransfers } from "@/components/TransferContext";

interface SourceItem {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
}

interface SourceCrumb {
  id: string;
  name: string;
}

interface ConnectedAccount {
  session_id: string;
  email: string;
}

export function MigrationPanel({
  onComplete: _onComplete,
  onViewVault,
  onViewPhotos,
  canOAuthMigrate = false,
  maxLinkedGmails = 1,
}: {
  onComplete: () => void;
  onViewVault: () => void;
  onViewPhotos: () => void;
  canOAuthMigrate?: boolean;
  maxLinkedGmails?: number;
}) {
  const {
    zipState,
    startTakeoutZip,
    pauseTakeoutZip,
    resumeTakeoutZip,
    stopTakeoutZip,
    dismissTakeoutZip,
    activeJob,
    jobs,
    loadJobs,
    trackMigrationJob,
    pauseMigrationJob,
    resumeMigrationJob,
    stopMigrationJob,
    deleteMigrationJob,
  } = useTransfers();

  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [destMode, setDestMode] = useState<"vault" | "gmail">("vault");
  const [destSessionId, setDestSessionId] = useState<string>("");
  const [crumbs, setCrumbs] = useState<SourceCrumb[]>([{ id: "root", name: "My Drive" }]);
  const [items, setItems] = useState<SourceItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [driveLink, setDriveLink] = useState("");
  const [skipTakeoutJSON, setSkipTakeoutJSON] = useState(true);
  const [mediaOnly, setMediaOnly] = useState(false);
  const [importingLink, setImportingLink] = useState(false);
  const [loadingTree, setLoadingTree] = useState(false);
  const [exportTargetId, setExportTargetId] = useState("");
  const [exportGmailQuota, setExportGmailQuota] = useState<{ free_bytes: number; limit_bytes: number } | null>(null);
  const [exportingToGmail, setExportingToGmail] = useState(false);
  const [dataRequest, setDataRequest] = useState<{
    id: string;
    status: "pending" | "ready" | "revoked";
    drive_url?: string | null;
    created_at: string;
  } | null>(null);
  const [requestingData, setRequestingData] = useState(false);

  const loadDataExportStatus = useCallback(async () => {
    try {
      const res = await apiFetch<{ request: typeof dataRequest }>("/account/export-request");
      setDataRequest(res.request);
    } catch {
      setDataRequest(null);
    }
  }, []);

  useEffect(() => {
    void loadDataExportStatus();
  }, [loadDataExportStatus]);

  useEffect(() => {
    if (!exportTargetId) {
      setExportGmailQuota(null);
      return;
    }
    apiFetch<{ free_bytes: number; limit_bytes: number }>(`/migrate/google/quota/${exportTargetId}`)
      .then((q) => setExportGmailQuota(q))
      .catch(() => setExportGmailQuota(null));
  }, [exportTargetId]);

  const [error, setError] = useState<string | null>(null);

  const zipInputRef = useRef<HTMLInputElement>(null);

  const activeSourceAccount = accounts.find((a) => a.session_id === sessionId) || null;
  const activeDestAccount = accounts.find((a) => a.session_id === destSessionId) || null;

  const loadAccounts = useCallback(async () => {
    try {
      const res = await apiFetch<{ accounts: { id: string; email: string }[] }>(
        "/migrate/accounts"
      );
      setAccounts(res.accounts.map((a) => ({ session_id: a.id, email: a.email })));
    } catch {
      // Ignore transient load error
    }
  }, []);

  useEffect(() => {
    void loadJobs();
    void loadAccounts();
  }, [loadJobs, loadAccounts]);

  const loadSourceFolder = useCallback(async (sid: string, folderId: string) => {
    setLoadingTree(true);
    setError(null);
    setSelectedIds(new Set());
    try {
      const res = await apiFetch<{ email: string; items: SourceItem[] }>(
        `/migrate/source-tree?session_id=${encodeURIComponent(sid)}&folder_id=${encodeURIComponent(folderId)}`
      );
      setItems(res.items);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingTree(false);
    }
  }, []);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: string; session_id?: string; email?: string } | null;
      if (data?.type === "dshare-migrate-auth" && data.session_id) {
        const email = data.email || "secondary-gmail";
        const sid = data.session_id;
        setAccounts((prev) => [
          ...prev.filter((a) => a.email !== email),
          { session_id: sid, email },
        ]);
        setSessionId(sid);
        setCrumbs([{ id: "root", name: "My Drive" }]);
        void loadSourceFolder(sid, "root");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [loadSourceFolder]);

  const handleConnectGmail = async () => {
    setError(null);
    try {
      const redirectUri = `${API_BASE}/migrate/google/callback`;
      const res = await apiFetch<{ auth_url: string }>(
        `/migrate/google/connect?redirect_uri=${encodeURIComponent(redirectUri)}`
      );
      window.open(res.auth_url, "dshare-gmail-oauth", "width=520,height=680");
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleStartMigration = async () => {
    if (!sessionId) return;
    if (destMode === "gmail" && (!destSessionId || destSessionId === sessionId)) {
      setError("Please select a different destination Gmail account.");
      return;
    }
    setError(null);
    const currentSource = crumbs[crumbs.length - 1];
    try {
      const job = await apiFetch<MigrationJob>("/migrate/start", {
        method: "POST",
        body: JSON.stringify({
          session_id: sessionId,
          destination_session_id: destMode === "gmail" ? destSessionId : "",
          source_folder_id: currentSource.id,
          selected_ids: Array.from(selectedIds),
          skip_takeout_json: skipTakeoutJSON,
          media_only: mediaOnly,
        }),
      });
      setSelectedIds(new Set());
      trackMigrationJob(job);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleImportLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!driveLink.trim()) return;
    setError(null);
    setImportingLink(true);
    try {
      const job = await apiFetch<MigrationJob>("/migrate/import-link", {
        method: "POST",
        body: JSON.stringify({
          url: driveLink.trim(),
          skip_takeout_json: skipTakeoutJSON,
          media_only: mediaOnly,
        }),
      });
      setDriveLink("");
      trackMigrationJob(job);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setImportingLink(false);
    }
  };

  const handleTakeoutZipSelect = (zipFile: File) => {
    setError(null);
    startTakeoutZip(zipFile);
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (items.length > 0 && selectedIds.size === items.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(items.map((i) => i.id)));
    }
  };

  const selectedTotalBytes = items
    .filter((i) => selectedIds.has(i.id))
    .reduce((sum, i) => sum + (Number(i.size) || 0), 0);

  const downloadToPC = async (item: SourceItem) => {
    if (!sessionId || item.mimeType === "application/vnd.google-apps.folder") return;
    const token = getToken();
    const url = `${API_BASE}/migrate/download?session_id=${encodeURIComponent(
      sessionId
    )}&file_id=${encodeURIComponent(item.id)}&name=${encodeURIComponent(
      item.name
    )}&mime_type=${encodeURIComponent(item.mimeType)}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      setError("Failed to download file to PC");
      return;
    }
    const blob = await res.blob();
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objUrl;
    a.download = item.name;
    a.click();
    URL.revokeObjectURL(objUrl);
  };

  const handleDownloadSelected = async () => {
    const selectedFiles = items.filter(
      (i) => selectedIds.has(i.id) && i.mimeType !== "application/vnd.google-apps.folder"
    );
    for (const f of selectedFiles) {
      await downloadToPC(f);
    }
  };

  const handleDisconnectAccount = async (acc: ConnectedAccount) => {
    await apiFetch(`/migrate/accounts/${acc.session_id}`, { method: "DELETE" }).catch(() => {});
    setAccounts((prev) => prev.filter((a) => a.session_id !== acc.session_id));
    if (sessionId === acc.session_id) {
      setSessionId(null);
      setItems([]);
    }
    if (destSessionId === acc.session_id) {
      setDestSessionId("");
    }
  };

  return (
    <div className="flex flex-1 flex-col gap-4">
      {/* Row 1: Google Takeout ZIP Importer + Drive Link Importer */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Google Takeout Photos ZIP Importer */}
        <section className="rounded-2xl border border-sky-500/30 bg-slate-900 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-sky-500/10 p-2.5 text-sky-400">
                <FileArchive className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Google Photos Takeout ZIP Import
                </h2>
                <p className="text-xs text-slate-400">
                  Select your downloaded <code className="text-slate-300">takeout-*.zip</code> — extracts &amp; uploads photos/videos directly to the <strong>Photos</strong> tab (zero server RAM)
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => zipInputRef.current?.click()}
              disabled={zipState?.status === "running" || zipState?.status === "scanning"}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <UploadCloud className="h-3.5 w-3.5" /> Select ZIP
            </button>
            <input
              ref={zipInputRef}
              type="file"
              accept=".zip,application/zip"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void handleTakeoutZipSelect(f);
              }}
            />
          </div>

          {zipState && (
            <div className="mt-3 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate font-medium text-slate-200">
                  {zipState.zipName} ·{" "}
                  <span className="uppercase text-sky-400">{zipState.status}</span>
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-slate-400">
                    {zipState.done} / {zipState.total} media
                    {zipState.skipped > 0 ? ` (${zipState.skipped} skipped)` : ""}
                  </span>
                  {zipState.status === "running" && (
                    <button
                      type="button"
                      onClick={pauseTakeoutZip}
                      className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-300 hover:bg-amber-500/30"
                    >
                      <Pause className="h-3 w-3" /> Pause
                    </button>
                  )}
                  {(zipState.status === "paused" || zipState.status === "paused_network") && (
                    <button
                      type="button"
                      onClick={resumeTakeoutZip}
                      className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-500"
                    >
                      <Play className="h-3 w-3" /> Resume
                    </button>
                  )}
                  {(zipState.status === "running" ||
                    zipState.status === "scanning" ||
                    zipState.status === "paused" ||
                    zipState.status === "paused_network") && (
                    <button
                      type="button"
                      onClick={stopTakeoutZip}
                      className="rounded bg-rose-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-rose-500"
                    >
                      Stop
                    </button>
                  )}
                  {(zipState.status === "completed" ||
                    zipState.status === "stopped" ||
                    zipState.status === "error") && (
                    <button
                      type="button"
                      onClick={dismissTakeoutZip}
                      title="Delete from status"
                      className="rounded border border-slate-700 p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                  {zipState.status === "completed" && (
                    <button
                      type="button"
                      onClick={onViewPhotos}
                      className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-emerald-500"
                    >
                      View in Photos <ArrowRight className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
              {zipState.total > 0 && (
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full bg-sky-500 transition-all duration-200"
                    style={{ width: `${Math.round((zipState.done / zipState.total) * 100)}%` }}
                  />
                </div>
              )}
              {zipState.currentFile && (
                <p className="mt-1 truncate text-[11px] text-slate-500">
                  Uploading: {zipState.currentFile}
                </p>
              )}
              {zipState.error && (
                <p className="mt-1 text-xs text-rose-400">{zipState.error}</p>
              )}
            </div>
          )}
        </section>

        {/* Zero-Warning Drive Link Importer */}
        <section className="rounded-2xl border border-emerald-500/30 bg-slate-900 p-4">
          <div className="flex items-center gap-3">
            <div className="rounded-xl bg-emerald-500/10 p-2.5 text-emerald-400">
              <CloudDownload className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Safe Import via Google Drive Link
              </h2>
              <p className="text-xs text-slate-400">
                Share any Drive folder or file as Viewer with the vault admin and paste URL below
              </p>
            </div>
          </div>

          <form onSubmit={handleImportLink} className="mt-3 flex flex-wrap gap-2">
            <input
              type="text"
              required
              value={driveLink}
              onChange={(e) => setDriveLink(e.target.value)}
              placeholder="https://drive.google.com/drive/folders/... or /file/d/..."
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={importingLink}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {importingLink ? "Starting..." : "Import"} <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </form>
        </section>
      </div>

      {/* Row 2: Separate Source Gmail & Destination Boxes */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* BOX 1: Source Gmail */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-sky-400" />
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-200">
                1. Source Gmail (From)
              </h3>
            </div>
            <button
              type="button"
              onClick={() => void handleConnectGmail()}
              disabled={!canOAuthMigrate || accounts.length >= maxLinkedGmails}
              title={
                !canOAuthMigrate
                  ? "Restricted by Admin — use Takeout ZIP or Drive Link above, or ask Admin to enable Gmail OAuth"
                  : accounts.length >= maxLinkedGmails
                    ? `Gmail limit reached (${accounts.length}/${maxLinkedGmails})`
                    : "Connect secondary Gmail via OAuth"
              }
              className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {canOAuthMigrate
                ? `+ Add Gmail (${accounts.length}/${maxLinkedGmails})`
                : "Gmail OAuth (Admin Approval)"}
            </button>
          </div>

          <p className="mt-1 text-xs text-slate-400">
            Active Source:{" "}
            <span className="font-semibold text-sky-300">
              {activeSourceAccount ? activeSourceAccount.email : "None selected"}
            </span>
          </p>

          <div className="mt-3 flex flex-wrap gap-2">
            {accounts.length === 0 ? (
              <p className="text-xs text-slate-500">
                No Gmail connected yet. Click &ldquo;+ Add Gmail&rdquo; to browse files.
              </p>
            ) : (
              accounts.map((acc) => (
                <div
                  key={acc.session_id}
                  className={`inline-flex items-center overflow-hidden rounded-lg border text-xs font-medium ${
                    sessionId === acc.session_id
                      ? "border-sky-500 bg-sky-500/15 text-sky-300"
                      : "border-slate-700 bg-slate-950 text-slate-300"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSessionId(acc.session_id);
                      setCrumbs([{ id: "root", name: "My Drive" }]);
                      void loadSourceFolder(acc.session_id, "root");
                    }}
                    className="px-3 py-1.5 hover:bg-slate-800/60"
                  >
                    {acc.email}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDisconnectAccount(acc)}
                    title="Disconnect Gmail"
                    className="border-l border-slate-700/70 px-1.5 py-1.5 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>

        {/* BOX 2: Destination */}
        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-4">
          <div className="flex items-center gap-2">
            <HardDrive className="h-4 w-4 text-emerald-400" />
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-200">
              2. Destination (Import Into)
            </h3>
          </div>

          <p className="mt-1 text-xs text-slate-400">
            Target:{" "}
            <span className="font-semibold text-emerald-300">
              {destMode === "vault"
                ? "My Dshare Vault (5TB)"
                : activeDestAccount
                ? activeDestAccount.email
                : "Select destination Gmail"}
            </span>
          </p>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setDestMode("vault")}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                destMode === "vault"
                  ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                  : "border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800"
              }`}
            >
              My Dshare Vault (5TB)
            </button>
            <button
              type="button"
              onClick={() => setDestMode("gmail")}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                destMode === "gmail"
                  ? "border-amber-500 bg-amber-500/15 text-amber-300"
                  : "border-slate-700 bg-slate-950 text-slate-300 hover:bg-slate-800"
              }`}
            >
              Direct Gmail → Gmail
            </button>

            {destMode === "gmail" && (
              <select
                value={destSessionId}
                onChange={(e) => setDestSessionId(e.target.value)}
                aria-label="Destination Gmail"
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 focus:border-amber-500 focus:outline-none"
              >
                <option value="">Choose target Gmail...</option>
                {accounts
                  .filter((a) => a.session_id !== sessionId)
                  .map((a) => (
                    <option key={a.session_id} value={a.session_id}>
                      {a.email}
                    </option>
                  ))}
              </select>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-4 text-xs text-slate-300">
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={skipTakeoutJSON}
                onChange={(e) => setSkipTakeoutJSON(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 text-emerald-500"
              />
              <span>Use .json for photo dates (don&apos;t upload .json)</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={mediaOnly}
                onChange={(e) => setMediaOnly(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 text-emerald-500"
              />
              <span>Photos &amp; Videos only</span>
            </label>
          </div>
        </section>
      </div>

      {error && (
        <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}

      {/* Live SSE Progress Card */}
      {activeJob && (
        <section className="rounded-2xl border border-sky-500/30 bg-slate-900 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-slate-100">
              Migrating ({activeJob.source_email}) —{" "}
              <span className="uppercase text-sky-400">{activeJob.status}</span>
            </span>
            <div className="flex items-center gap-3">
              <span className="text-slate-400">
                {activeJob.copied_files} / {activeJob.total_files} files (
                {formatBytes(activeJob.copied_bytes)} / {formatBytes(activeJob.total_bytes)})
              </span>
              {(activeJob.status === "running" || activeJob.status === "pending") && (
                <>
                  <button
                    type="button"
                    onClick={() => void pauseMigrationJob(activeJob.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-500/20 px-2.5 py-1 text-xs font-semibold text-amber-300 hover:bg-amber-500/30"
                  >
                    <Pause className="h-3.5 w-3.5" /> Pause
                  </button>
                  <button
                    type="button"
                    onClick={() => void stopMigrationJob(activeJob.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" /> Stop
                  </button>
                </>
              )}
              {(activeJob.status === "paused" || activeJob.status === "paused_rate_limit") && (
                <>
                  <button
                    type="button"
                    onClick={() => void resumeMigrationJob(activeJob.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    <Play className="h-3.5 w-3.5" /> Resume
                  </button>
                  <button
                    type="button"
                    onClick={() => void stopMigrationJob(activeJob.id)}
                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" /> Stop
                  </button>
                </>
              )}
              {activeJob.status === "completed" && (
                activeJob.source_email.includes(" -> ") ? (
                  <div className="flex items-center gap-2">
                    {(() => {
                      const destEmail = activeJob.source_email.split(" -> ")[1]?.trim();
                      const destAcc = accounts.find((a) => a.email === destEmail);
                      return destAcc ? (
                        <button
                          type="button"
                          onClick={() => {
                            setSessionId(destAcc.session_id);
                            setCrumbs([{ id: "root", name: "My Drive" }]);
                            void loadSourceFolder(destAcc.session_id, "root");
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-500"
                        >
                          View in {destEmail}
                        </button>
                      ) : null;
                    })()}
                    <a
                      href="https://drive.google.com/drive/my-drive"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700"
                    >
                      Open Drive <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={onViewVault}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    View in Vault <ArrowRight className="h-3 w-3" />
                  </button>
                )
              )}
            </div>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full bg-sky-500 transition-all duration-300"
              style={{
                width: `${
                  activeJob.total_files > 0
                    ? Math.round((activeJob.copied_files / activeJob.total_files) * 100)
                    : 10
                }%`,
              }}
            />
          </div>
          {activeJob.error_message && (
            <p className="mt-2 text-xs text-rose-400">{activeJob.error_message}</p>
          )}
        </section>
      )}

      {/* Source Drive Browser */}
      {sessionId && (
        <section className="flex flex-1 flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/60 px-4 py-3">
            <nav className="flex flex-wrap items-center gap-1 text-xs">
              {crumbs.map((c, idx) => (
                <React.Fragment key={c.id}>
                  {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-slate-600" />}
                  <button
                    type="button"
                    onClick={() => {
                      const next = crumbs.slice(0, idx + 1);
                      setCrumbs(next);
                      void loadSourceFolder(sessionId, c.id);
                    }}
                    className={`rounded px-2 py-1 font-medium ${
                      idx === crumbs.length - 1
                        ? "bg-slate-800 text-white"
                        : "text-slate-400 hover:bg-slate-800"
                    }`}
                  >
                    {c.name}
                  </button>
                </React.Fragment>
              ))}
            </nav>

            <div className="flex flex-wrap items-center gap-2">
              {selectedIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => void handleDownloadSelected()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                >
                  <Download className="h-3.5 w-3.5" /> Download PC
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleStartMigration()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                {selectedIds.size > 0
                  ? `Import (${selectedIds.size} · ${formatBytes(selectedTotalBytes)})`
                  : "Import"}{" "}
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {loadingTree ? (
            <p className="p-8 text-center text-sm text-slate-400">Loading source Drive...</p>
          ) : items.length === 0 ? (
            <p className="p-8 text-center text-sm text-slate-500">Empty folder.</p>
          ) : (
            <ul className="divide-y divide-slate-800 overflow-y-auto">
              <li className="flex items-center justify-between bg-slate-950/40 px-4 py-2 text-xs text-slate-400">
                <button
                  type="button"
                  onClick={toggleSelectAll}
                  className="inline-flex items-center gap-2.5 font-medium hover:text-slate-200"
                >
                  {items.length > 0 && selectedIds.size === items.length ? (
                    <CheckSquare className="h-4 w-4 text-sky-400" />
                  ) : (
                    <Square className="h-4 w-4" />
                  )}
                  Select All ({items.length})
                </button>
                {selectedIds.size > 0 && (
                  <span className="text-sky-300">
                    Selected: {selectedIds.size} · {formatBytes(selectedTotalBytes)}
                  </span>
                )}
              </li>
              {items.map((item) => {
                const isFolder = item.mimeType === "application/vnd.google-apps.folder";
                const isSelected = selectedIds.has(item.id);
                return (
                  <li
                    key={item.id}
                    className={`flex items-center justify-between gap-3 px-4 py-2.5 ${
                      isSelected ? "bg-sky-500/10" : "hover:bg-slate-800/40"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <button
                        type="button"
                        onClick={() => toggleSelect(item.id)}
                        aria-label={`Select ${item.name}`}
                        className={isSelected ? "text-sky-400" : "text-slate-500 hover:text-slate-300"}
                      >
                        {isSelected ? (
                          <CheckSquare className="h-4 w-4" />
                        ) : (
                          <Square className="h-4 w-4" />
                        )}
                      </button>
                      {isFolder ? (
                        <Folder className="h-4 w-4 shrink-0 text-sky-400" />
                      ) : (
                        <FileIcon className="h-4 w-4 shrink-0 text-slate-400" />
                      )}
                      {isFolder ? (
                        <button
                          type="button"
                          onClick={() => {
                            setCrumbs((prev) => [...prev, { id: item.id, name: item.name }]);
                            void loadSourceFolder(sessionId, item.id);
                          }}
                          className="truncate text-sm font-medium text-slate-100 hover:underline"
                        >
                          {item.name}
                        </button>
                      ) : (
                        <span className="truncate text-sm text-slate-200">{item.name}</span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <span className="text-xs text-slate-500">
                        {isFolder ? "Folder" : formatBytes(item.size || 0)}
                      </span>
                      {!isFolder && (
                        <button
                          type="button"
                          onClick={() => void downloadToPC(item)}
                          title="Download directly to PC"
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                        >
                          <Download className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* Export Vault & Request My Data */}
      <section className="grid gap-4 rounded-2xl border border-slate-800 bg-slate-900 p-4 md:grid-cols-2">
        <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
          <div className="flex items-center gap-2">
            <UploadCloud className="h-4 w-4 text-emerald-400" />
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-200">
              Export My Vault to Gmail
            </h3>
          </div>
          <p className="text-xs text-slate-400">
            Transfer your Dshare Vault files directly into a connected Gmail Drive (up to your Gmail&apos;s free space).
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={exportTargetId}
              onChange={(e) => setExportTargetId(e.target.value)}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200"
            >
              <option value="">Select target Gmail...</option>
              {accounts.map((a) => (
                <option key={a.session_id} value={a.session_id}>
                  {a.email}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!exportTargetId || exportingToGmail}
              onClick={async () => {
                setExportingToGmail(true);
                setError(null);
                try {
                  const res = await apiFetch<{ job: MigrationJob }>("/migrate/export-to-gmail", {
                    method: "POST",
                    body: JSON.stringify({ target_session_id: exportTargetId }),
                  });
                  trackMigrationJob(res.job);
                  void loadJobs();
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setExportingToGmail(false);
                }
              }}
              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {exportingToGmail ? "Starting..." : "Export to Gmail"}
            </button>
          </div>
          {exportGmailQuota && (
            <p className="text-[11px] text-emerald-300">
              Target Gmail Free Space: {formatBytes(exportGmailQuota.free_bytes)} / {formatBytes(exportGmailQuota.limit_bytes)}
            </p>
          )}
        </div>

        <div className="space-y-2.5 rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
          <div className="flex items-center gap-2">
            <CloudDownload className="h-4 w-4 text-amber-400" />
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-200">
              Request My Data (Full Vault Download)
            </h3>
          </div>
          <p className="text-xs text-slate-400">
            Need all your data at once? Send an urgent request to the 5TB Vault Owner to receive a direct Google Drive download link.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={requestingData || dataRequest?.status === "pending"}
              onClick={async () => {
                setRequestingData(true);
                setError(null);
                try {
                  await apiFetch("/account/export-request", { method: "POST" });
                  await loadDataExportStatus();
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setRequestingData(false);
                }
              }}
              className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
            >
              {dataRequest?.status === "pending"
                ? "Request Pending Admin..."
                : requestingData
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
      </section>

      {/* Migration History */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-300">
            Recent Migration Jobs
          </h3>
          <button
            type="button"
            onClick={() => void loadJobs()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
          >
            <RefreshCw className="h-3 w-3" /> Refresh
          </button>
        </div>

        {jobs.length === 0 ? (
          <p className="p-6 text-center text-xs text-slate-500">No migrations run yet.</p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {jobs.map((j) => (
              <li
                key={j.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs"
              >
                <div>
                  <span className="font-medium text-slate-200">{j.source_email}</span>
                  <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-sky-300">
                    {j.status}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-slate-400">
                    {j.copied_files}/{j.total_files} files · {formatBytes(j.copied_bytes)}
                  </span>
                  {(j.status === "paused" || j.status === "paused_rate_limit") && (
                    <button
                      type="button"
                      onClick={() => void resumeMigrationJob(j.id)}
                      title="Resume migration"
                      className="rounded p-1 text-emerald-300 hover:bg-emerald-500/20"
                    >
                      <Play className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {(j.status === "running" || j.status === "pending") && (
                    <button
                      type="button"
                      onClick={() => void pauseMigrationJob(j.id)}
                      title="Pause migration"
                      className="rounded p-1 text-amber-300 hover:bg-amber-500/20"
                    >
                      <Pause className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void deleteMigrationJob(j.id)}
                    title="Delete job from history"
                    className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
