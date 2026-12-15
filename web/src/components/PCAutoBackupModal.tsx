"use client";

import React, { useEffect, useRef, useState } from "react";
import { FolderSync, Pause, Play, RefreshCw, Trash2, X } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { computeSampleHash, isNetworkError, uploadFileDirect } from "@/lib/uploader";

interface PCAutoBackupModalProps {
  open: boolean;
  onClose: () => void;
  targetFolderId: string | null;
  targetFolderName: string;
  defaultMediaOnly?: boolean;
  onCompleted?: () => void;
}

interface DirHandleEntry {
  name: string;
  handle: FileSystemDirectoryHandle;
}

const SYNCED_STORAGE_KEY = "dshare_pc_backup_synced_v1";
const MEDIA_EXTS = new Set([
  "jpg", "jpeg", "png", "webp", "heic", "heif", "gif", "bmp", "svg",
  "mp4", "mov", "mkv", "webm", "avi",
]);

function isMediaFile(file: File): boolean {
  if (file.type.startsWith("image/") || file.type.startsWith("video/")) return true;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return MEDIA_EXTS.has(ext);
}

function loadSyncedSet(): Set<string> {
  try {
    const raw = localStorage.getItem(SYNCED_STORAGE_KEY);
    if (!raw) return new Set();
    return new Set(JSON.parse(raw) as string[]);
  } catch {
    return new Set();
  }
}

function saveSyncedSet(set: Set<string>): void {
  try {
    const arr = Array.from(set);
    const trimmed = arr.length > 8000 ? arr.slice(arr.length - 8000) : arr;
    localStorage.setItem(SYNCED_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }
}

async function collectFilesFromHandle(
  dir: FileSystemDirectoryHandle,
  prefix = ""
): Promise<{ file: File; relPath: string }[]> {
  const out: { file: File; relPath: string }[] = [];
  const entries = (dir as unknown as {
    values: () => AsyncIterable<FileSystemHandle>;
  }).values();
  for await (const entry of entries) {
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === "file") {
      const file = await (entry as FileSystemFileHandle).getFile();
      out.push({ file, relPath });
    } else if (entry.kind === "directory") {
      const nested = await collectFilesFromHandle(
        entry as FileSystemDirectoryHandle,
        relPath
      );
      out.push(...nested);
    }
  }
  return out;
}

export default function PCAutoBackupModal({
  open,
  onClose,
  targetFolderId,
  targetFolderName,
  defaultMediaOnly = false,
  onCompleted,
}: PCAutoBackupModalProps) {
  const [folders, setFolders] = useState<DirHandleEntry[]>([]);
  const [mediaOnly, setMediaOnly] = useState(defaultMediaOnly);
  const [autoIntervalMin, setAutoIntervalMin] = useState<number>(0);
  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [waitingNet, setWaitingNet] = useState(false);
  const [stats, setStats] = useState({ total: 0, done: 0, skipped: 0, failed: 0 });
  const [statusText, setStatusText] = useState<string>("Select PC folder(s) to back up.");
  const [hasDirPicker, setHasDirPicker] = useState(false);

  const pausedRef = useRef(false);
  const cancelledRef = useRef(false);
  const fallbackInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setHasDirPicker(typeof window !== "undefined" && "showDirectoryPicker" in window);
  }, []);

  useEffect(() => {
    setMediaOnly(defaultMediaOnly);
  }, [defaultMediaOnly]);

  useEffect(() => {
    if (!autoIntervalMin || folders.length === 0) return;
    const timer = setInterval(() => {
      if (!running) void syncPickedFolders();
    }, autoIntervalMin * 60 * 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoIntervalMin, folders, mediaOnly, running]);

  if (!open) return null;

  const pickDirectory = async () => {
    if (!hasDirPicker) {
      fallbackInputRef.current?.click();
      return;
    }
    try {
      const picker = (window as unknown as {
        showDirectoryPicker: (opts?: { mode?: string }) => Promise<FileSystemDirectoryHandle>;
      }).showDirectoryPicker;
      const handle = await picker({ mode: "read" });
      setFolders((prev) =>
        prev.some((f) => f.name === handle.name)
          ? prev
          : [...prev, { name: handle.name, handle }]
      );
      setStatusText(`Ready to sync ${folders.length + 1} folder(s) into "${targetFolderName}".`);
    } catch {
      // User cancelled picker
    }
  };

  const runBatchUpload = async (items: { file: File; relPath: string }[]) => {
    const filtered = mediaOnly ? items.filter((i) => isMediaFile(i.file)) : items;
    if (filtered.length === 0) {
      setStatusText("No matching files found in selected folder(s).");
      return;
    }

    pausedRef.current = false;
    cancelledRef.current = false;
    setPaused(false);
    setWaitingNet(false);
    setRunning(true);

    const synced = loadSyncedSet();
    const queue = [...filtered];
    let done = 0;
    let skipped = 0;
    let failed = 0;
    let unsaved = 0;

    const updateUi = (msg: string) => {
      setStats({ total: filtered.length, done, skipped, failed });
      setStatusText(msg);
    };

    const waitIfPausedOrOffline = async () => {
      while ((pausedRef.current || waitingNet) && !cancelledRef.current) {
        await new Promise((r) => setTimeout(r, 2000));
        if (!pausedRef.current && !cancelledRef.current) {
          try {
            await apiFetch("/health");
            setWaitingNet(false);
            break;
          } catch {
            // Keep waiting until network returns
          }
        }
      }
    };

    const worker = async () => {
      while (!cancelledRef.current) {
        await waitIfPausedOrOffline();
        if (cancelledRef.current || queue.length === 0) return;

        const next = queue.shift();
        if (!next) return;
        const { file, relPath } = next;
        const key = `${relPath}|${file.size}|${file.lastModified}`;

        if (synced.has(key)) {
          skipped++;
          updateUi(`Backing up ${done + skipped}/${filtered.length} (${done} new)...`);
          continue;
        }

        let uploaded = false;
        while (!uploaded && !cancelledRef.current) {
          await waitIfPausedOrOffline();
          if (cancelledRef.current) {
            queue.unshift(next);
            return;
          }
          try {
            const hash = await computeSampleHash(file);
            const check = await apiFetch<{ exists: boolean }>(`/files/check-hash/${hash}`);
            if (!check.exists) {
              await uploadFileDirect(file, targetFolderId);
            }
            synced.add(key);
            done++;
            unsaved++;
            uploaded = true;
            if (unsaved >= 5) {
              unsaved = 0;
              saveSyncedSet(synced);
            }
            updateUi(`Uploaded ${done + skipped}/${filtered.length}: ${file.name}`);
          } catch (err) {
            if (isNetworkError(err)) {
              setWaitingNet(true);
              updateUi("Network lost — waiting to resume automatically...");
              await new Promise((r) => setTimeout(r, 4000));
              setWaitingNet(false);
            } else {
              failed++;
              break;
            }
          }
        }
      }
    };

    const workers = Array.from({ length: Math.min(3, filtered.length) }, () => worker());
    await Promise.all(workers);
    saveSyncedSet(synced);

    setRunning(false);
    setPaused(false);
    setWaitingNet(false);
    setStats({ total: filtered.length, done, skipped, failed });
    setStatusText(
      cancelledRef.current
        ? `Cancelled: ${done} uploaded, ${skipped} skipped.`
        : `Completed: ${done} uploaded, ${skipped} already backed up${failed > 0 ? `, ${failed} failed` : ""}.`
    );
    onCompleted?.();
  };

  const syncPickedFolders = async () => {
    if (folders.length === 0 || running) return;
    setStatusText("Scanning selected PC folders...");
    const all: { file: File; relPath: string }[] = [];
    for (const f of folders) {
      const list = await collectFilesFromHandle(f.handle, f.name);
      all.push(...list);
    }
    await runBatchUpload(all);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
      <div className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900 p-5 text-slate-100 shadow-2xl">
        <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <FolderSync className="h-5 w-5 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold">PC Auto-Backup (Files &amp; Photos)</h2>
              <p className="text-xs text-slate-400">Target Vault: {targetFolderName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={mediaOnly}
                onChange={(e) => setMediaOnly(e.target.checked)}
                className="rounded border-slate-700 bg-slate-950"
              />
              Photos &amp; Videos only (uncheck for All Files)
            </label>

            {hasDirPicker && (
              <select
                value={autoIntervalMin}
                onChange={(e) => setAutoIntervalMin(Number(e.target.value))}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
              >
                <option value={0}>Auto-sync: Manual</option>
                <option value={5}>Auto-sync: Every 5 min</option>
                <option value={15}>Auto-sync: Every 15 min</option>
                <option value={30}>Auto-sync: Every 30 min</option>
              </select>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={running}
              onClick={() => void pickDirectory()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              <FolderSync className="h-3.5 w-3.5" />
              {hasDirPicker ? "+ Add PC Folder" : "Pick PC Folder to Sync"}
            </button>

            {hasDirPicker && folders.length > 0 && (
              <button
                type="button"
                disabled={running}
                onClick={() => void syncPickedFolders()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${running ? "animate-spin" : ""}`} />
                Sync Now ({folders.length})
              </button>
            )}
          </div>

          <input
            ref={fallbackInputRef}
            type="file"
            multiple
            webkitdirectory=""
            className="sr-only"
            onChange={(e) => {
              const files = e.target.files;
              if (files && files.length > 0) {
                const list = Array.from(files).map((file) => ({
                  file,
                  relPath: file.webkitRelativePath || file.name,
                }));
                void runBatchUpload(list);
              }
              e.target.value = "";
            }}
          />

          {folders.length > 0 && (
            <div className="max-h-32 space-y-1 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-2">
              {folders.map((f) => (
                <div key={f.name} className="flex items-center justify-between text-xs">
                  <span className="truncate text-slate-200">{f.name}</span>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => setFolders((prev) => prev.filter((x) => x.name !== f.name))}
                    className="rounded p-1 text-slate-400 hover:text-rose-400 disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div
            className={`rounded-xl border px-3 py-2.5 text-xs ${
              waitingNet || paused
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                : "border-slate-800 bg-slate-950 text-slate-300"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="truncate">{statusText}</span>
              {running && (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      pausedRef.current = !pausedRef.current;
                      setPaused(pausedRef.current);
                    }}
                    className="rounded border border-slate-700 p-1 hover:bg-slate-800"
                    title={paused ? "Resume" : "Pause"}
                  >
                    {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      cancelledRef.current = true;
                      pausedRef.current = false;
                    }}
                    className="rounded border border-rose-500/40 p-1 text-rose-300 hover:bg-rose-500/20"
                    title="Cancel"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
            {stats.total > 0 && (
              <div className="mt-1.5 text-[11px] text-slate-400">
                Total: {stats.total} · Uploaded: {stats.done} · Skipped: {stats.skipped}
                {stats.failed > 0 ? ` · Failed: ${stats.failed}` : ""}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
