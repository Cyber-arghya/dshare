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
  Play,
  Smartphone,
  Square,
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

const GALLERY_BATCH_SIZE = 10;

export default function SharedAlbumPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token;

  const [album, setAlbum] = useState<AlbumResponse | null>(null);
  const [password, setPassword] = useState("");
  const [activeFile, setActiveFile] = useState<AlbumFile | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [savingProgress, setSavingProgress] = useState<{
    done: number;
    total: number;
    label: string;
  } | null>(null);
  const cancelSaveRef = useRef(false);

  const [hasFolderPicker, setHasFolderPicker] = useState(false);
  const [isMobileDevice, setIsMobileDevice] = useState(false);
  const [isLoggedIn, setIsLoggedIn] = useState(false);

  const [galleryBatchIndex, setGalleryBatchIndex] = useState(0);
  const [galleryPendingFiles, setGalleryPendingFiles] = useState<AlbumFile[] | null>(null);

  const [importingVault, setImportingVault] = useState(false);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const win = window as unknown as { showDirectoryPicker?: unknown };
    const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    setIsMobileDevice(mobile);
    setHasFolderPicker(typeof win.showDirectoryPicker === "function" && !mobile);
    setIsLoggedIn(Boolean(getToken()));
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

  // Desktop: Pick ONE folder via showDirectoryPicker and write all files silently (zero popups!)
  const handleSaveToFolder = async (filesToSave: AlbumFile[]) => {
    if (filesToSave.length === 0) return;
    setNotice(null);
    const picker = (
      window as unknown as {
        showDirectoryPicker?: (opts?: { mode?: "read" | "readwrite" }) => Promise<DirectoryHandleLike>;
      }
    ).showDirectoryPicker;

    if (!picker) return;

    let dirHandle: DirectoryHandleLike;
    try {
      dirHandle = await picker({ mode: "readwrite" });
    } catch {
      return; // User cancelled folder picker
    }

    cancelSaveRef.current = false;
    setSavingProgress({ done: 0, total: filesToSave.length, label: "Saving to folder" });

    const usedNames = new Map<string, number>();
    let saved = 0;
    try {
      for (let i = 0; i < filesToSave.length; i++) {
        if (cancelSaveRef.current) break;
        const f = filesToSave[i];
        const res = await fetch(fileUrl(f.id, false));
        if (!res.ok) continue;
        const blob = await res.blob();

        let safeName = f.name.replace(/[\\/:*?"<>|]/g, "_");
        const count = usedNames.get(safeName) ?? 0;
        usedNames.set(safeName, count + 1);
        if (count > 0) {
          const dot = safeName.lastIndexOf(".");
          safeName =
            dot > 0
              ? `${safeName.slice(0, dot)}-${count + 1}${safeName.slice(dot)}`
              : `${safeName}-${count + 1}`;
        }

        const fileHandle = await dirHandle.getFileHandle(safeName, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(blob);
        await writable.close();
        saved += 1;
        setSavingProgress({ done: i + 1, total: filesToSave.length, label: "Saving to folder" });
      }
      if (!cancelSaveRef.current) {
        setNotice(`Saved ${saved} file(s) silently into your selected folder.`);
      }
    } catch (err) {
      setNotice(`Folder save interrupted: ${(err as Error).message}`);
    } finally {
      setSavingProgress(null);
    }
  };

  // Mobile: Save directly to Phone Gallery via Web Share API (batched) or direct download fallback
  const handleSaveToGalleryBatch = async (filesToSave: AlbumFile[], startIdx = 0) => {
    if (filesToSave.length === 0) return;
    setNotice(null);
    const slice = filesToSave.slice(startIdx, startIdx + GALLERY_BATCH_SIZE);
    if (slice.length === 0) {
      setGalleryPendingFiles(null);
      setGalleryBatchIndex(0);
      return;
    }

    cancelSaveRef.current = false;
    setSavingProgress({
      done: 0,
      total: slice.length,
      label: `Preparing gallery batch`,
    });

    try {
      const prepared: File[] = [];
      for (let i = 0; i < slice.length; i++) {
        if (cancelSaveRef.current) break;
        const f = slice[i];
        const res = await fetch(fileUrl(f.id, false));
        if (res.ok) {
          const blob = await res.blob();
          prepared.push(new File([blob], f.name, { type: f.mime_type || blob.type }));
        }
        setSavingProgress({
          done: i + 1,
          total: slice.length,
          label: `Preparing gallery batch`,
        });
      }
      setSavingProgress(null);

      if (cancelSaveRef.current || prepared.length === 0) return;

      const nav = navigator as Navigator & {
        canShare?: (data: { files?: File[] }) => boolean;
      };
      if (typeof nav.share === "function" && nav.canShare?.({ files: prepared })) {
        await nav.share({
          files: prepared,
          title: album?.title || "Shared Album",
        });
        const nextIdx = startIdx + GALLERY_BATCH_SIZE;
        if (nextIdx < filesToSave.length) {
          setGalleryPendingFiles(filesToSave);
          setGalleryBatchIndex(nextIdx);
          setNotice(
            `Batch saved! Tap "Next Gallery Batch" to save ${Math.min(
              GALLERY_BATCH_SIZE,
              filesToSave.length - nextIdx
            )} more.`
          );
        } else {
          setGalleryPendingFiles(null);
          setGalleryBatchIndex(0);
          setNotice(`All ${filesToSave.length} item(s) sent to your phone gallery!`);
        }
        return;
      }

      // Fallback if Web Share with files isn't supported on this mobile browser
      if (filesToSave.length > 5) {
        setNotice("Your browser blocks bulk gallery share. Use Download .ZIP for fast 1-tap save.");
        return;
      }
      for (const file of prepared) {
        const url = URL.createObjectURL(file);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        await new Promise((r) => setTimeout(r, 350));
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setNotice((err as Error).message);
      }
    } finally {
      setSavingProgress(null);
    }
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
              <Square className="h-3.5 w-3.5" />
            )}
            {allSelected ? "Clear" : "Select All"}
          </button>

          {savingProgress ? (
            <button
              type="button"
              onClick={() => {
                cancelSaveRef.current = true;
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
            >
              {savingProgress.label} {savingProgress.done}/{savingProgress.total} (Cancel)
            </button>
          ) : (
            <>
              {/* Desktop: Silent 1-click folder save (no popup per file) */}
              {hasFolderPicker && (
                <button
                  type="button"
                  onClick={() => void handleSaveToFolder(targetFiles)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  <FolderDown className="h-3.5 w-3.5" />
                  {selectedFiles.length > 0
                    ? `Save Selected to Folder (${selectedFiles.length})`
                    : `Save to Folder (${album.files.length})`}
                </button>
              )}

              {/* Mobile: Save directly to Phone Gallery */}
              {isMobileDevice && (
                galleryPendingFiles ? (
                  <button
                    type="button"
                    onClick={() =>
                      void handleSaveToGalleryBatch(galleryPendingFiles, galleryBatchIndex)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    <Smartphone className="h-3.5 w-3.5" />
                    Next Gallery Batch ({galleryBatchIndex + 1}–
                    {Math.min(
                      galleryBatchIndex + GALLERY_BATCH_SIZE,
                      galleryPendingFiles.length
                    )}
                    )
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void handleSaveToGalleryBatch(targetFiles, 0)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    <Smartphone className="h-3.5 w-3.5" />
                    {selectedFiles.length > 0
                      ? `Save to Gallery (${selectedFiles.length})`
                      : `Save to Gallery (${album.files.length})`}
                  </button>
                )
              )}
            </>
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
                  : "Import Album to My Vault"}
            </button>
          )}
        </div>
      </header>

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
