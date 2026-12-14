"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import {
  Check,
  CheckSquare,
  CloudDownload,
  Download,
  FileArchive,
  FolderDown,
  Image as ImageIcon,
  Lock,
  Mail,
  Pause,
  Play,
  Square,
  Square as SquareIcon,
  X,
} from "lucide-react";
import { API_BASE, ensureApiBase, formatBytes, getToken } from "@/lib/api";

interface AlbumFile {
  id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  taken_at?: string;
}

interface AlbumResponse {
  title: string;
  password_protected: boolean;
  locked: boolean;
  expires_at?: string | null;
  files: AlbumFile[];
}

interface LinkedGmailAccount {
  id: string;
  email: string;
}

interface DirectoryHandleLike {
  getFileHandle: (
    name: string,
    opts?: { create?: boolean }
  ) => Promise<{
    createWritable: () => Promise<{
      write: (data: Blob) => Promise<void>;
      close: () => Promise<void>;
    }>;
  }>;
}

interface BatchDownloadState {
  mode: "browser" | "folder";
  files: AlbumFile[];
  nextIndex: number;
  done: number;
  total: number;
  currentName: string;
  status: "running" | "paused" | "completed" | "stopped";
  dirHandle?: DirectoryHandleLike;
  usedNames: Map<string, number>;
}

export default function SharedAlbumPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token;

  const [album, setAlbum] = useState<AlbumResponse | null>(null);
  const [password, setPassword] = useState("");
  const [activeFile, setActiveFile] = useState<AlbumFile | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [batch, setBatch] = useState<BatchDownloadState | null>(null);
  const batchAbortRef = useRef<AbortController | null>(null);
  const batchReasonRef = useRef<"pause" | "stop" | null>(null);

  const [isMobileDevice, setIsMobileDevice] = useState(false);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [gmailAccounts, setGmailAccounts] = useState<LinkedGmailAccount[]>([]);
  const [selectedGmailId, setSelectedGmailId] = useState("");

  const [importingVault, setImportingVault] = useState(false);
  const [importingGmail, setImportingGmail] = useState(false);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    setIsMobileDevice(mobile);

    const authToken = getToken();
    setIsLoggedIn(Boolean(authToken));
    if (authToken) {
      ensureApiBase()
        .then((base) =>
          fetch(`${base}/migrate/accounts`, {
            headers: { Authorization: `Bearer ${authToken}` },
          })
        )
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { accounts?: LinkedGmailAccount[] } | null) => {
          const list = data?.accounts || [];
          setGmailAccounts(list);
          if (list.length > 0) setSelectedGmailId(list[0].id);
        })
        .catch(() => {});
    }
  }, []);

  const loadAlbum = useCallback(
    async (pw?: string) => {
      if (!token) return;
      setError(null);
      try {
        const base = await ensureApiBase();
        const headers = new Headers();
        if (pw) headers.set("X-Share-Password", pw);
        const res = await fetch(`${base}/a/${token}`, { headers });
        if (!res.ok) {
          const b = await res.json().catch(() => ({ error: "Album unavailable" }));
          throw new Error(b.error || "Album unavailable");
        }
        const data = (await res.json()) as AlbumResponse;
        setAlbum(data);
        if (data.locked && pw) {
          setError("Invalid album password");
        }
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [token]
  );

  useEffect(() => {
    void loadAlbum();
  }, [loadAlbum]);

  const fileUrl = (fileId: string, isThumb = false) => {
    const base = `${API_BASE}/a/${token}/${isThumb ? "thumb" : "file"}/${fileId}`;
    return password ? `${base}?password=${encodeURIComponent(password)}` : base;
  };

  const zipUrl = (ids?: string[]) => {
    const base = `${API_BASE}/a/${token}/zip`;
    const qs = new URLSearchParams();
    if (password) qs.set("password", password);
    if (ids && ids.length > 0) qs.set("ids", ids.join(","));
    const str = qs.toString();
    return str ? `${base}?${str}` : base;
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
    if (!album) return;
    if (selectedIds.size === album.files.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(album.files.map((f) => f.id)));
    }
  };

  // Resumable batch runner for both "Download" (browser Downloads folder) and "Save to Folder"
  const runBatchDownload = async (state: BatchDownloadState) => {
    const controller = new AbortController();
    batchAbortRef.current = controller;
    batchReasonRef.current = null;

    setBatch({ ...state, status: "running" });

    try {
      for (let i = state.nextIndex; i < state.files.length; i++) {
        if (controller.signal.aborted) return;

        const f = state.files[i];
        setBatch((prev) =>
          prev
            ? {
                ...prev,
                nextIndex: i,
                done: i,
                currentName: f.name,
                status: "running",
              }
            : null
        );

        const res = await fetch(fileUrl(f.id, false), { signal: controller.signal });
        if (res.ok) {
          const blob = await res.blob();

          if (state.mode === "folder" && state.dirHandle) {
            let safeName = f.name.replace(/[\\/:*?"<>|]/g, "_");
            const count = state.usedNames.get(safeName) ?? 0;
            state.usedNames.set(safeName, count + 1);
            if (count > 0) {
              const dot = safeName.lastIndexOf(".");
              safeName =
                dot > 0
                  ? `${safeName.slice(0, dot)}-${count + 1}${safeName.slice(dot)}`
                  : `${safeName}-${count + 1}`;
            }
            const fileHandle = await state.dirHandle.getFileHandle(safeName, { create: true });
            const writable = await fileHandle.createWritable();
            await writable.write(blob);
            await writable.close();
          } else {
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = f.name;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1500);
            if (i < state.files.length - 1) {
              await new Promise((r) => setTimeout(r, 250));
            }
          }
        }

        state.nextIndex = i + 1;
        setBatch((prev) =>
          prev ? { ...prev, nextIndex: i + 1, done: i + 1 } : null
        );
      }

      setBatch((prev) =>
        prev ? { ...prev, done: state.files.length, status: "completed", currentName: "" } : null
      );
      setNotice(
        state.mode === "folder"
          ? `Saved ${state.files.length} file(s) silently into your chosen folder.`
          : `Downloaded ${state.files.length} file(s) to your Downloads folder.`
      );
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        const reason = batchReasonRef.current;
        setBatch((prev) =>
          prev ? { ...prev, status: reason === "pause" ? "paused" : "stopped" } : null
        );
        return;
      }
      setNotice(`Download interrupted: ${(err as Error).message}`);
      setBatch((prev) => (prev ? { ...prev, status: "paused" } : null));
    } finally {
      batchAbortRef.current = null;
    }
  };

  const handleStartBrowserDownload = (filesToSave: AlbumFile[]) => {
    if (filesToSave.length === 0) return;
    setNotice(null);
    if (batchAbortRef.current) {
      batchReasonRef.current = "stop";
      batchAbortRef.current.abort();
    }
    void runBatchDownload({
      mode: "browser",
      files: filesToSave,
      nextIndex: 0,
      done: 0,
      total: filesToSave.length,
      currentName: filesToSave[0].name,
      status: "running",
      usedNames: new Map(),
    });
  };

  const handleStartFolderSave = async (filesToSave: AlbumFile[]) => {
    if (filesToSave.length === 0) return;
    setNotice(null);

    const picker = (
      window as unknown as {
        showDirectoryPicker?: (opts?: { mode?: "read" | "readwrite" }) => Promise<DirectoryHandleLike>;
      }
    ).showDirectoryPicker;

    if (typeof picker !== "function") {
      setNotice(
        "Your browser (Brave/Firefox) disables direct folder access by default. Use Chrome/Edge, enable brave://flags/#file-system-access-api in Brave, or use Download .ZIP."
      );
      return;
    }

    let dirHandle: DirectoryHandleLike;
    try {
      dirHandle = await picker({ mode: "readwrite" });
    } catch {
      return;
    }

    if (batchAbortRef.current) {
      batchReasonRef.current = "stop";
      batchAbortRef.current.abort();
    }
    void runBatchDownload({
      mode: "folder",
      files: filesToSave,
      nextIndex: 0,
      done: 0,
      total: filesToSave.length,
      currentName: filesToSave[0].name,
      status: "running",
      dirHandle,
      usedNames: new Map(),
    });
  };

  const handlePauseBatch = () => {
    if (batchAbortRef.current) {
      batchReasonRef.current = "pause";
      batchAbortRef.current.abort();
    }
  };

  const handleResumeBatch = () => {
    if (!batch || batch.status !== "paused") return;
    void runBatchDownload(batch);
  };

  const handleStopBatch = () => {
    if (batchAbortRef.current) {
      batchReasonRef.current = "stop";
      batchAbortRef.current.abort();
      return;
    }
    setBatch(null);
  };

  // Logged-in Dshare User: Server-to-Server Import directly into My Vault & Photos
  const handleImportToMyVault = async (idsToImport: string[]) => {
    const authToken = getToken();
    if (!authToken || !token) return;
    setImportingVault(true);
    setNotice(null);
    setImportSuccess(null);
    try {
      const base = await ensureApiBase();
      const res = await fetch(`${base}/a/${token}/import`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          password: password || undefined,
          file_ids: idsToImport.length > 0 ? idsToImport : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        imported_count?: number;
        folder_name?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Import failed");
      }
      setImportSuccess(
        `Imported ${data.imported_count ?? 0} item(s) into "${data.folder_name || "Imported Album"}"!`
      );
    } catch (err) {
      setNotice((err as Error).message);
    } finally {
      setImportingVault(false);
    }
  };

  // Logged-in Dshare User: Copy album directly into a selected connected Gmail's Drive
  const handleImportToGmailDrive = async (idsToImport: string[]) => {
    const authToken = getToken();
    if (!authToken || !token || !selectedGmailId) return;
    setImportingGmail(true);
    setNotice(null);
    setImportSuccess(null);
    try {
      const base = await ensureApiBase();
      const res = await fetch(`${base}/a/${token}/import-gmail`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${authToken}`,
        },
        body: JSON.stringify({
          account_id: selectedGmailId,
          password: password || undefined,
          file_ids: idsToImport.length > 0 ? idsToImport : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        imported_count?: number;
        email?: string;
        folder_name?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || "Gmail Drive copy failed");
      }
      setNotice(
        `Copied ${data.imported_count ?? 0} item(s) directly to ${data.email}'s Google Drive folder "${data.folder_name || "Shared Album"}"!`
      );
    } catch (err) {
      setNotice((err as Error).message);
    } finally {
      setImportingGmail(false);
    }
  };

  if (loading) {
    return (
      <main className="flex min-h-screen items-center justify-center text-sm text-slate-400">
        Loading shared album...
      </main>
    );
  }

  if (!album) {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <p className="text-sm text-rose-400">{error || "Shared album not found."}</p>
      </main>
    );
  }

  if (album.locked) {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void loadAlbum(password);
          }}
          className="w-full max-w-sm space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl"
        >
          <div className="flex items-center gap-2.5">
            <Lock className="h-5 w-5 text-amber-400" />
            <div>
              <h1 className="text-base font-bold text-slate-100">{album.title}</h1>
              <p className="text-xs text-slate-400">This album is password protected</p>
            </div>
          </div>

          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter album password"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
          />

          {error && <p className="text-xs text-rose-400">{error}</p>}

          <button
            type="submit"
            className="w-full rounded-lg bg-sky-600 py-2 text-sm font-semibold text-white hover:bg-sky-500"
          >
            Unlock Album
          </button>
        </form>
      </main>
    );
  }

  const totalBytes = album.files.reduce((acc, f) => acc + f.size_bytes, 0);
  const selectedFiles = album.files.filter((f) => selectedIds.has(f.id));
  const targetFiles = selectedFiles.length > 0 ? selectedFiles : album.files;
  const allSelected = album.files.length > 0 && selectedIds.size === album.files.length;

  return (
    <main className="min-h-screen w-full space-y-4 p-3 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <ImageIcon className="h-5 w-5 text-sky-400" />
          <div>
            <h1 className="text-base font-bold text-slate-100">{album.title}</h1>
            <p className="text-xs text-slate-400">
              {album.files.length} items · {formatBytes(totalBytes)}
              {selectedFiles.length > 0 ? ` · ${selectedFiles.length} selected` : ""}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleSelectAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            {allSelected ? (
              <CheckSquare className="h-3.5 w-3.5 text-sky-400" />
            ) : (
              <SquareIcon className="h-3.5 w-3.5" />
            )}
            {allSelected ? "Clear" : "Select All"}
          </button>

          {/* Direct Download (Desktop & Mobile Downloads folder, no warning/limit) */}
          <button
            type="button"
            onClick={() => handleStartBrowserDownload(targetFiles)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <Download className="h-3.5 w-3.5" />
            {selectedFiles.length > 0
              ? `Download (${selectedFiles.length})`
              : `Download (${album.files.length})`}
          </button>

          {/* Desktop: Always visible Save to Folder */}
          {!isMobileDevice && (
            <button
              type="button"
              onClick={() => void handleStartFolderSave(targetFiles)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-600/20 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-600/30"
            >
              <FolderDown className="h-3.5 w-3.5" />
              Save to Folder
            </button>
          )}

          {/* Fast single-file .ZIP download */}
          <a
            href={zipUrl(selectedFiles.length > 0 ? selectedFiles.map((f) => f.id) : undefined)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-600/20 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-600/30"
          >
            <FileArchive className="h-3.5 w-3.5" />
            {selectedFiles.length > 0 ? "Selected .ZIP" : "Download .ZIP"}
          </a>

          {/* Logged-in Dshare User: Import straight to My Vault */}
          {isLoggedIn && (
            <button
              type="button"
              disabled={importingVault}
              onClick={() => void handleImportToMyVault(selectedFiles.map((f) => f.id))}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <CloudDownload className="h-3.5 w-3.5" />
              {importingVault
                ? "Importing..."
                : selectedFiles.length > 0
                  ? `Import Selected to Vault (${selectedFiles.length})`
                  : "Import to My Vault"}
            </button>
          )}

          {/* Logged-in Dshare User: Copy straight to connected Gmail Drive */}
          {isLoggedIn && gmailAccounts.length > 0 && (
            <div className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 p-1">
              <Mail className="ml-1.5 h-3.5 w-3.5 text-sky-400" />
              <select
                value={selectedGmailId}
                onChange={(e) => setSelectedGmailId(e.target.value)}
                className="bg-transparent text-xs text-slate-200 focus:outline-none"
              >
                {gmailAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id} className="bg-slate-900 text-slate-100">
                    {acc.email}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={importingGmail}
                onClick={() => void handleImportToGmailDrive(selectedFiles.map((f) => f.id))}
                className="rounded-md bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {importingGmail ? "Copying..." : "Save to Gmail Drive"}
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Live Batch Download Progress Bar with Pause / Resume / Stop */}
      {batch && (
        <section className="rounded-2xl border border-emerald-500/30 bg-slate-900 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="min-w-0">
              <span className="font-semibold text-slate-100">
                {batch.mode === "folder" ? "Saving to Folder" : "Downloading"}:{" "}
                {batch.done} / {batch.total} ({Math.round((batch.done / Math.max(1, batch.total)) * 100)}%)
              </span>
              {batch.currentName && batch.status === "running" && (
                <p className="truncate text-[11px] text-slate-400">{batch.currentName}</p>
              )}
              {batch.status === "paused" && (
                <p className="text-[11px] text-amber-300">Paused at item {batch.nextIndex + 1}</p>
              )}
            </div>

            <div className="flex items-center gap-2">
              {batch.status === "running" && (
                <button
                  type="button"
                  onClick={handlePauseBatch}
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-500/20 px-2.5 py-1 text-xs font-semibold text-amber-300 hover:bg-amber-500/30"
                >
                  <Pause className="h-3.5 w-3.5" /> Pause
                </button>
              )}
              {batch.status === "paused" && (
                <button
                  type="button"
                  onClick={handleResumeBatch}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  <Play className="h-3.5 w-3.5" /> Resume
                </button>
              )}
              {(batch.status === "running" || batch.status === "paused") && (
                <button
                  type="button"
                  onClick={handleStopBatch}
                  className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500"
                >
                  <Square className="h-3.5 w-3.5 fill-current" /> Stop
                </button>
              )}
              {(batch.status === "completed" || batch.status === "stopped") && (
                <button
                  type="button"
                  onClick={() => setBatch(null)}
                  className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Close
                </button>
              )}
            </div>
          </div>

          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className={`h-full transition-all ${
                batch.status === "paused" ? "bg-amber-400" : "bg-emerald-400"
              }`}
              style={{ width: `${Math.round((batch.done / Math.max(1, batch.total)) * 100)}%` }}
            />
          </div>
        </section>
      )}

      {notice && (
        <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-2 text-xs text-sky-200">
          {notice}
        </div>
      )}

      {importSuccess && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-200">
          <span>{importSuccess}</span>
          <a href="/?tab=photos" className="font-semibold underline hover:text-white">
            Open in My Photos →
          </a>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
        {album.files.map((f) => {
          const isVideo = f.mime_type.toLowerCase().startsWith("video/");
          const isSelected = selectedIds.has(f.id);
          return (
            <div
              key={f.id}
              className={`group relative aspect-square overflow-hidden rounded-xl border bg-slate-950 transition ${
                isSelected
                  ? "border-sky-400 ring-2 ring-sky-400/50"
                  : "border-slate-800 hover:border-slate-600"
              }`}
            >
              <button
                type="button"
                onClick={() => setActiveFile(f)}
                className="h-full w-full"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={fileUrl(f.id, true)}
                  alt={f.name}
                  loading="lazy"
                  className="h-full w-full object-cover transition-transform group-hover:scale-105"
                />
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleSelect(f.id);
                }}
                aria-label={`Select ${f.name}`}
                className={`absolute left-2 top-2 flex h-6 w-6 items-center justify-center rounded-full border transition ${
                  isSelected
                    ? "border-sky-400 bg-sky-500 text-white"
                    : "border-white/50 bg-black/50 text-transparent group-hover:text-white/70"
                }`}
              >
                <Check className="h-3.5 w-3.5" />
              </button>

              {isVideo && (
                <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10px] text-white">
                  <Play className="h-2.5 w-2.5 fill-white" /> Video
                </span>
              )}
            </div>
          );
        })}
      </div>

      {activeFile && (
        <div
          onClick={() => setActiveFile(null)}
          className="fixed inset-0 z-50 flex flex-col bg-black/90 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex items-center justify-between pb-3 text-slate-100"
          >
            <div>
              <p className="text-sm font-semibold">{activeFile.name}</p>
              <p className="text-xs text-slate-400">{formatBytes(activeFile.size_bytes)}</p>
            </div>
            <div className="flex items-center gap-2">
              <a
                href={fileUrl(activeFile.id, false)}
                download={activeFile.name}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
              >
                <Download className="h-3.5 w-3.5" /> Download
              </a>
              <button
                type="button"
                onClick={() => setActiveFile(null)}
                className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          <div
            onClick={(e) => e.stopPropagation()}
            className="flex flex-1 items-center justify-center overflow-hidden"
          >
            {activeFile.mime_type.toLowerCase().startsWith("video/") ? (
              <video
                src={fileUrl(activeFile.id, false)}
                controls
                autoPlay
                playsInline
                className="max-h-full max-w-full rounded-lg"
              />
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={fileUrl(activeFile.id, false)}
                alt={activeFile.name}
                className="max-h-full max-w-full rounded-lg object-contain"
              />
            )}
          </div>
        </div>
      )}
    </main>
  );
}
