"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowRight,
  CheckSquare,
  ChevronRight,
  CloudDownload,
  Download,
  File as FileIcon,
  Folder,
  RefreshCw,
  Square,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, formatBytes, getToken } from "@/lib/api";

interface SourceItem {
  id: string;
  name: string;
  mimeType: string;
  size?: number;
}

interface MigrationJob {
  id: string;
  source_email: string;
  status: string;
  total_files: number;
  copied_files: number;
  total_bytes: number;
  copied_bytes: number;
  error_message?: string;
  created_at: string;
}

interface SourceCrumb {
  id: string;
  name: string;
}

interface ConnectedAccount {
  session_id: string;
  email: string;
}

export function MigrationPanel({ onComplete }: { onComplete: () => void }) {
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [destSessionId, setDestSessionId] = useState<string>("");
  const [sourceEmail, setSourceEmail] = useState<string | null>(null);
  const [crumbs, setCrumbs] = useState<SourceCrumb[]>([{ id: "root", name: "My Drive" }]);
  const [items, setItems] = useState<SourceItem[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [jobs, setJobs] = useState<MigrationJob[]>([]);
  const [activeJob, setActiveJob] = useState<MigrationJob | null>(null);
  const [driveLink, setDriveLink] = useState("");
  const [skipTakeoutJSON, setSkipTakeoutJSON] = useState(true);
  const [mediaOnly, setMediaOnly] = useState(false);
  const [importingLink, setImportingLink] = useState(false);
  const [loadingTree, setLoadingTree] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadJobs = useCallback(async () => {
    try {
      const res = await apiFetch<{ jobs: MigrationJob[] }>("/migrate/jobs");
      setJobs(res.jobs);
    } catch {
      // Ignore transient load error
    }
  }, []);

  const loadAccounts = useCallback(async () => {
    try {
      const res = await apiFetch<{ accounts: { id: string; email: string }[] }>(
        "/migrate/accounts"
      );
      const mapped = res.accounts.map((a) => ({ session_id: a.id, email: a.email }));
      setAccounts(mapped);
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
      setSourceEmail(res.email);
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
        setSourceEmail(email);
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

  const streamJobProgress = async (jobId: string) => {
    const token = getToken();
    if (!token) return;

    const res = await fetch(`${API_BASE}/migrate/status/${jobId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.body) return;

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n\n");
      buffer = lines.pop() || "";

      for (const block of lines) {
        const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
        if (!dataLine) continue;
        try {
          const parsed = JSON.parse(dataLine.slice(6)) as MigrationJob;
          setActiveJob(parsed);
          if (
            parsed.status === "completed" ||
            parsed.status === "failed" ||
            parsed.status === "paused_rate_limit"
          ) {
            void loadJobs();
            onComplete();
          }
        } catch {
          // Ignore malformed chunk
        }
      }
    }
  };

  const handleStartMigration = async () => {
    if (!sessionId) return;
    setError(null);
    const currentSource = crumbs[crumbs.length - 1];
    try {
      const job = await apiFetch<MigrationJob>("/migrate/start", {
        method: "POST",
        body: JSON.stringify({
          session_id: sessionId,
          destination_session_id: destSessionId,
          source_folder_id: currentSource.id,
          selected_ids: Array.from(selectedIds),
          skip_takeout_json: skipTakeoutJSON,
          media_only: mediaOnly,
        }),
      });
      setSelectedIds(new Set());
      setActiveJob(job);
      void streamJobProgress(job.id);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleStopJob = async (jobId: string) => {
    await apiFetch(`/migrate/cancel/${jobId}`, { method: "POST" });
    await loadJobs();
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
      setSourceEmail(null);
      setItems([]);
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
      setActiveJob(job);
      void streamJobProgress(job.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setImportingLink(false);
    }
  };

  const currentSource = crumbs[crumbs.length - 1];

  return (
    <div className="flex flex-1 flex-col gap-4">
      {/* Zero-Warning Link Import Card */}
      <section className="rounded-2xl border border-emerald-500/30 bg-slate-900 p-4">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-emerald-500/10 p-2.5 text-emerald-400">
            <CloudDownload className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Safe Import via Google Drive Link (No OAuth Warning)
            </h2>
            <p className="text-xs text-slate-400">
              Share any Drive folder or file as Viewer with the vault admin (or &ldquo;Anyone with the link&rdquo;) and paste the URL below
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
            {importingLink ? "Starting..." : "Import All Files"} <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </form>

        {/* Google Takeout & Media Filters */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3 text-xs text-slate-300">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={skipTakeoutJSON}
                onChange={(e) => setSkipTakeoutJSON(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950 text-emerald-500"
              />
              <span>Skip Google Takeout .json metadata files</span>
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
          <span className="text-[11px] text-slate-500">
            Google Photos: takeout.google.com → Select Google Photos → Delivery: Add to Drive → Import Takeout folder
          </span>
        </div>
      </section>

      {/* Optional OAuth Connect Card with Saved Account Switcher */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900 p-4">
        <div>
          <h3 className="text-xs font-semibold text-slate-200">
            Or Connect Secondary Gmail via OAuth
          </h3>
          <p className="text-[11px] text-slate-400">
            Browse another Gmail&apos;s Drive and pick specific files or folders
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {accounts.map((acc) => (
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
                  setSourceEmail(acc.email);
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
          ))}
          <button
            type="button"
            onClick={() => void handleConnectGmail()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            {accounts.length > 0 ? "+ Add Another Gmail" : "Connect Secondary Gmail"}
          </button>
        </div>
      </section>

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
              Migrating from {activeJob.source_email} —{" "}
              <span className="uppercase text-sky-400">{activeJob.status}</span>
            </span>
            <div className="flex items-center gap-3">
              <span className="text-slate-400">
                {activeJob.copied_files} / {activeJob.total_files} files (
                {formatBytes(activeJob.copied_bytes)} / {formatBytes(activeJob.total_bytes)})
              </span>
              {(activeJob.status === "running" || activeJob.status === "pending") && (
                <button
                  type="button"
                  onClick={() => void handleStopJob(activeJob.id)}
                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500"
                >
                  <Square className="h-3.5 w-3.5 fill-current" /> Stop
                </button>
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
              <select
                value={destSessionId}
                onChange={(e) => setDestSessionId(e.target.value)}
                aria-label="Transfer destination"
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
              >
                <option value="">To: My Dshare Vault</option>
                {accounts
                  .filter((a) => a.session_id !== sessionId)
                  .map((a) => (
                    <option key={a.session_id} value={a.session_id}>
                      To: {a.email} (Direct)
                    </option>
                  ))}
              </select>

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
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                {selectedIds.size > 0
                  ? `Import Selected (${selectedIds.size} · ${formatBytes(selectedTotalBytes)})`
                  : `Import "${currentSource.name}"`}{" "}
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
              {/* Bulk Select All Header Row */}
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
                <span className="text-slate-400">
                  {j.copied_files}/{j.total_files} files · {formatBytes(j.copied_bytes)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
