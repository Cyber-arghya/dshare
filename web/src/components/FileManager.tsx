"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileText,
  FileVideo,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  LayoutGrid,
  List,
  MoreVertical,
  Pencil,
  Scissors,
  Search,
  Share2,
  Square,
  Star,
  Trash2,
  UploadCloud,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, FileItem, formatBytes, getToken } from "@/lib/api";
import { uploadFileDirect } from "@/lib/uploader";

export interface Crumb {
  id: string | null;
  name: string;
}

interface UploadTask {
  id: string;
  name: string;
  targetName: string;
  progress: number;
  stage: string;
  controller: AbortController;
  error?: string;
}

interface ContextMenuState {
  item: FileItem;
  x: number;
  y: number;
}

interface FileManagerProps {
  files: FileItem[];
  crumbs: Crumb[];
  onOpenFolder: (folder: FileItem) => void;
  onCrumbClick: (index: number) => void;
  onCreateFolder: (name: string) => Promise<void>;
  onPreview: (item: FileItem) => void;
  onDownload: (item: FileItem) => Promise<void>;
  onShare: (item: FileItem) => void;
  onRename: (item: FileItem, newName: string) => Promise<void>;
  onToggleStar: (item: FileItem) => Promise<void>;
  onMoveToBin: (item: FileItem) => Promise<void>;
  onBulkMoveToBin: (ids: string[]) => Promise<void>;
  onBulkStar: (ids: string[], starred: boolean) => Promise<void>;
  onRefresh: () => Promise<void>;
}

const INTERNAL_DRAG_MIME = "application/x-dshare-item-ids";

function renderItemIcon(item: FileItem, large: boolean) {
  const cls = large ? "h-12 w-12" : "h-5 w-5 shrink-0";
  if (item.is_folder) {
    return <Folder className={`${cls} fill-sky-400/25 text-sky-400`} />;
  }
  const m = item.mime_type.toLowerCase();
  if (m.startsWith("image/")) return <ImageIcon className={`${cls} text-emerald-400`} />;
  if (m.startsWith("video/")) return <FileVideo className={`${cls} text-purple-400`} />;
  if (m.startsWith("audio/")) return <FileAudio className={`${cls} text-pink-400`} />;
  if (m.includes("pdf") || m.includes("text") || m.includes("document")) {
    return <FileText className={`${cls} text-amber-400`} />;
  }
  if (m.includes("zip") || m.includes("tar") || m.includes("rar") || m.includes("gzip")) {
    return <FileArchive className={`${cls} text-orange-400`} />;
  }
  return <FileIcon className={`${cls} text-slate-300`} />;
}

function FileThumbnail({ item }: { item: FileItem }) {
  const [src, setSrc] = useState<string | null>(null);
  const m = item.mime_type.toLowerCase();
  const supportsThumb = !item.is_folder && (m.startsWith("image/") || m.startsWith("video/"));

  useEffect(() => {
    if (!supportsThumb) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    const token = getToken();
    if (!token) return;

    fetch(`${API_BASE}/files/${item.id}/thumbnail`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob || cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [item.id, supportsThumb]);

  if (src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={item.name}
        loading="lazy"
        className="h-28 w-full rounded-lg object-cover bg-slate-900"
      />
    );
  }
  return <div className="flex h-28 w-full items-center justify-center">{renderItemIcon(item, true)}</div>;
}

export function FileManager({
  files,
  crumbs,
  onOpenFolder,
  onCrumbClick,
  onCreateFolder,
  onPreview,
  onDownload,
  onShare,
  onRename,
  onToggleStar,
  onMoveToBin,
  onBulkMoveToBin,
  onBulkStar,
  onRefresh,
}: FileManagerProps) {
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [search, setSearch] = useState("");
  const [globalResults, setGlobalResults] = useState<FileItem[] | null>(null);
  const [onlyStarred, setOnlyStarred] = useState(false);
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [dropTargetId, setDropTargetId] = useState<string | null | "canvas">(null);
  const [uploads, setUploads] = useState<UploadTask[]>([]);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [clipboard, setClipboard] = useState<{
    mode: "cut" | "copy";
    items: FileItem[];
  } | null>(null);
  const [renameTarget, setRenameTarget] = useState<FileItem | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const currentFolder = crumbs[crumbs.length - 1];

  // Clear selection when folder changes
  useEffect(() => {
    setSelectedIds(new Set());
  }, [currentFolder.id]);

  const pasteClipboardTo = async (targetFolderId: string | null) => {
    if (!clipboard || clipboard.items.length === 0) return;
    const { mode, items } = clipboard;
    if (mode === "cut") {
      setClipboard(null);
      await handleMoveItems(
        items.map((i) => i.id),
        targetFolderId
      );
      return;
    }

    const fileItems = items.filter((i) => !i.is_folder);
    await Promise.all(
      fileItems.map((i) =>
        apiFetch(`/files/${i.id}/copy`, {
          method: "POST",
          body: JSON.stringify({ parent_folder_id: targetFolderId }),
        })
      )
    );
    await onRefresh();
  };

  // Support Ctrl+X (cut), Ctrl+C (copy), and Ctrl+V (paste OS files or internal clipboard)
  useEffect(() => {
    const isTypingTarget = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if ((e.ctrlKey || e.metaKey) && selectedIds.size > 0) {
        const key = e.key.toLowerCase();
        if (key === "x") {
          e.preventDefault();
          const items = files.filter((f) => selectedIds.has(f.id));
          if (items.length > 0) setClipboard({ mode: "cut", items });
        } else if (key === "c") {
          const items = files.filter((f) => selectedIds.has(f.id) && !f.is_folder);
          if (items.length > 0) {
            e.preventDefault();
            setClipboard({ mode: "copy", items });
          }
        }
      }
    };

    const onPaste = (e: ClipboardEvent) => {
      if (isTypingTarget(e.target)) return;

      const dtFiles = e.clipboardData?.files;
      if (dtFiles && dtFiles.length > 0) {
        e.preventDefault();
        const normalized = Array.from(dtFiles).map((f) => {
          if (f.name === "image.png" || !f.name) {
            const ext = f.type.split("/")[1] || "png";
            const stamp = new Date().toISOString().replace(/[:.]/g, "-");
            return new File([f], `pasted-${stamp}.${ext}`, { type: f.type });
          }
          return f;
        });
        void queueUploads(normalized, currentFolder.id, currentFolder.name);
        return;
      }

      if (clipboard && clipboard.items.length > 0) {
        e.preventDefault();
        void pasteClipboardTo(currentFolder.id);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("paste", onPaste);
    };
  });

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const openMenuAt = (item: FileItem, clientX: number, clientY: number) => {
    const menuWidth = 195;
    const menuHeight = item.is_folder ? 185 : 225;
    const x = Math.min(clientX, window.innerWidth - menuWidth - 12);
    const y = Math.min(clientY, window.innerHeight - menuHeight - 12);
    setMenu({ item, x: Math.max(8, x), y: Math.max(8, y) });
  };

  // Global vault search when query is non-empty
  useEffect(() => {
    const q = search.trim();
    if (!q) {
      setGlobalResults(null);
      return;
    }
    const timer = setTimeout(() => {
      apiFetch<{ files: FileItem[] }>(`/files/search?q=${encodeURIComponent(q)}`)
        .then((res) => setGlobalResults(res.files))
        .catch(() => setGlobalResults(null));
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  const filteredFiles = useMemo(() => {
    const source = globalResults ?? files;
    return source.filter((f) => {
      if (onlyStarred && !f.is_starred) return false;
      return true;
    });
  }, [files, globalResults, onlyStarred]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (filteredFiles.length > 0 && selectedIds.size === filteredFiles.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredFiles.map((f) => f.id)));
    }
  };

  const queueUploads = async (
    fileList: FileList | File[],
    targetFolderId: string | null,
    targetName: string
  ) => {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;

    for (const file of arr) {
      const taskId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const controller = new AbortController();
      setUploads((prev) => [
        ...prev,
        { id: taskId, name: file.name, targetName, progress: 0, stage: "Queued", controller },
      ]);

      try {
        await uploadFileDirect(
          file,
          targetFolderId,
          (progress, stage) => {
            setUploads((prev) =>
              prev.map((t) => (t.id === taskId ? { ...t, progress, stage } : t))
            );
          },
          controller.signal
        );
        setUploads((prev) => prev.filter((t) => t.id !== taskId));
        await onRefresh();
      } catch (err) {
        if ((err as Error).name === "AbortError") {
          setUploads((prev) => prev.filter((t) => t.id !== taskId));
          continue;
        }
        setUploads((prev) =>
          prev.map((t) =>
            t.id === taskId ? { ...t, stage: "Failed", error: (err as Error).message } : t
          )
        );
      }
    }
  };

  const handleMoveItems = async (itemIds: string[], targetFolderId: string | null) => {
    const validIds = itemIds.filter((id) => id !== targetFolderId);
    if (validIds.length === 0) return;
    await Promise.all(
      validIds.map((id) =>
        apiFetch(`/files/${id}/move`, {
          method: "PATCH",
          body: JSON.stringify({ parent_folder_id: targetFolderId }),
        })
      )
    );
    setSelectedIds(new Set());
    await onRefresh();
  };

  const handleDropOnTarget = async (
    e: React.DragEvent,
    targetFolderId: string | null,
    targetName: string
  ) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTargetId(null);

    const rawMoved = e.dataTransfer.getData(INTERNAL_DRAG_MIME);
    if (rawMoved) {
      try {
        const ids = JSON.parse(rawMoved) as string[];
        await handleMoveItems(ids, targetFolderId);
      } catch {
        // Ignore malformed drag payload
      }
      return;
    }

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      await queueUploads(e.dataTransfer.files, targetFolderId, targetName);
    }
  };

  const handleCreateFolderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newFolderName.trim();
    if (!trimmed) return;
    await onCreateFolder(trimmed);
    setNewFolderName("");
    setShowNewFolder(false);
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renameTarget) return;
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === renameTarget.name) {
      setRenameTarget(null);
      return;
    }
    await onRename(renameTarget, trimmed);
    setRenameTarget(null);
  };

  const startDrag = (e: React.DragEvent, item: FileItem) => {
    const ids = selectedIds.has(item.id)
      ? Array.from(selectedIds)
      : [item.id];
    e.dataTransfer.setData(INTERNAL_DRAG_MIME, JSON.stringify(ids));
    e.dataTransfer.effectAllowed = "move";
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (dropTargetId === null) setDropTargetId("canvas");
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) {
          setDropTargetId(null);
        }
      }}
      onDrop={(e) => void handleDropOnTarget(e, currentFolder.id, currentFolder.name)}
      className={`flex flex-1 flex-col overflow-hidden rounded-2xl border bg-slate-900/95 shadow-2xl transition-colors ${
        dropTargetId === "canvas"
          ? "border-sky-400 ring-2 ring-sky-500/30"
          : "border-slate-800"
      }`}
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-800 bg-slate-950/70 px-3 py-2.5 sm:px-4 sm:py-3">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            disabled={crumbs.length <= 1}
            onClick={() => onCrumbClick(crumbs.length - 2)}
            title="Back"
            className="rounded-lg border border-slate-800 bg-slate-900 p-2 text-slate-300 hover:bg-slate-800 disabled:opacity-35"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          <nav aria-label="Breadcrumb" className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
            {crumbs.map((c, idx) => {
              const targetKey = `crumb:${c.id ?? "root"}`;
              const isDrop = dropTargetId === targetKey;
              return (
                <React.Fragment key={c.id ?? "root"}>
                  {idx > 0 && <ChevronRight className="h-3.5 w-3.5 text-slate-600" />}
                  <button
                    type="button"
                    onClick={() => onCrumbClick(idx)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDropTargetId(targetKey);
                    }}
                    onDragLeave={() => setDropTargetId(null)}
                    onDrop={(e) => void handleDropOnTarget(e, c.id, c.name)}
                    className={`rounded-md px-2 py-1 font-medium transition-colors ${
                      isDrop
                        ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-400"
                        : idx === crumbs.length - 1
                        ? "bg-slate-800 text-slate-100"
                        : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-200"
                    }`}
                  >
                    {c.name}
                  </button>
                </React.Fragment>
              );
            })}
          </nav>
        </div>

        {/* Right Controls */}
        <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end">
          <div className="relative flex-1 sm:flex-initial">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search..."
              className="w-full rounded-lg border border-slate-800 bg-slate-900 py-1.5 pl-8 pr-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none sm:w-44"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setOnlyStarred((v) => !v)}
              title="Filter Starred"
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                onlyStarred
                  ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                  : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
              }`}
            >
              <Star className={`h-3.5 w-3.5 ${onlyStarred ? "fill-amber-400" : ""}`} />
              <span className="hidden md:inline">Starred</span>
            </button>

            <button
              type="button"
              onClick={toggleSelectAll}
              title="Select All"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              {filteredFiles.length > 0 && selectedIds.size === filteredFiles.length ? (
                <CheckSquare className="h-3.5 w-3.5 text-sky-400" />
              ) : (
                <Square className="h-3.5 w-3.5" />
              )}
              <span className="hidden md:inline">Select</span>
            </button>

            <div className="flex rounded-lg border border-slate-800 bg-slate-900 p-0.5">
              <button
                type="button"
                onClick={() => setViewMode("grid")}
                title="Icon View"
                className={`rounded-md p-1.5 ${
                  viewMode === "grid"
                    ? "bg-slate-800 text-sky-400"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode("list")}
                title="List View"
                className={`rounded-md p-1.5 ${
                  viewMode === "list"
                    ? "bg-slate-800 text-sky-400"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowNewFolder((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">New Folder</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
            >
              <UploadCloud className="h-3.5 w-3.5" /> Upload
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="sr-only"
              onChange={(e) => {
                if (e.target.files) {
                  void queueUploads(e.target.files, currentFolder.id, currentFolder.name);
                  e.target.value = "";
                }
              }}
            />
          </div>
        </div>
      </div>

      {/* Bulk Action Bar */}
      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-500/30 bg-sky-500/10 px-4 py-2">
          <span className="text-xs font-semibold text-sky-200">
            {selectedIds.size} selected (drag any selected item onto a folder to move all)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void onBulkStar(Array.from(selectedIds), true)}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/20"
            >
              <Star className="h-3.5 w-3.5" /> Star
            </button>
            <button
              type="button"
              onClick={() => {
                const ids = Array.from(selectedIds);
                setSelectedIds(new Set());
                void onBulkMoveToBin(ids);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500"
            >
              <Trash2 className="h-3.5 w-3.5" /> Move to Bin
            </button>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              aria-label="Clear selection"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Inline New Folder Bar */}
      {showNewFolder && (
        <form
          onSubmit={handleCreateFolderSubmit}
          className="flex items-center gap-2 border-b border-slate-800 bg-slate-950/40 px-4 py-2.5"
        >
          <Folder className="h-4 w-4 text-sky-400" />
          <input
            type="text"
            autoFocus
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            placeholder="Enter folder name..."
            className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => setShowNewFolder(false)}
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
        </form>
      )}

      {/* Inline Rename Bar */}
      {renameTarget && (
        <form
          onSubmit={handleRenameSubmit}
          className="flex items-center gap-2 border-b border-sky-500/30 bg-slate-950/60 px-4 py-2.5"
        >
          <Pencil className="h-4 w-4 text-sky-400" />
          <input
            type="text"
            autoFocus
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            placeholder="New name..."
            className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
          >
            Save
          </button>
          <button
            type="button"
            onClick={() => setRenameTarget(null)}
            className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            Cancel
          </button>
        </form>
      )}

      {/* Active Upload Queue */}
      {uploads.length > 0 && (
        <div className="space-y-2 border-b border-slate-800 bg-slate-950/50 px-4 py-3">
          {uploads.map((u) => (
            <div key={u.id} className="space-y-1">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate font-medium text-slate-200">
                  {u.name} <span className="text-slate-500">→ {u.targetName}</span>
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <span className={u.error ? "text-rose-400" : "text-sky-400"}>
                    {u.error ? u.error : `${u.stage} ${u.progress}%`}
                  </span>
                  <button
                    type="button"
                    onClick={() => u.controller.abort()}
                    title="Stop upload"
                    className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-slate-800"
                  >
                    Stop
                  </button>
                </div>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full transition-all duration-200 ${
                    u.error ? "bg-rose-500" : "bg-sky-500"
                  }`}
                  style={{ width: `${u.progress}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Clipboard Banner (Cut / Copy) */}
      {clipboard && clipboard.items.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200">
          <span>
            {clipboard.items.length} item(s) {clipboard.mode === "cut" ? "cut" : "copied"}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void pasteClipboardTo(currentFolder.id)}
              className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-amber-500"
            >
              <ClipboardPaste className="h-3.5 w-3.5" /> Paste in {currentFolder.name}
            </button>
            <button
              type="button"
              onClick={() => setClipboard(null)}
              className="text-amber-300 underline hover:text-amber-100"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Drop Hint Banner */}
      {dropTargetId === "canvas" && (
        <div className="border-b border-sky-500/30 bg-sky-500/10 px-4 py-2 text-center text-xs font-medium text-sky-300">
          Drop files here to upload directly into &ldquo;{currentFolder.name}&rdquo; (or drop onto any folder)
        </div>
      )}

      {/* Full-Height Canvas Content */}
      <div className="flex-1 overflow-y-auto p-3 sm:p-5">
        {filteredFiles.length === 0 ? (
          <div className="flex h-full min-h-[260px] flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 text-center">
            <UploadCloud className="h-10 w-10 text-slate-600" />
            <p className="mt-3 text-sm font-medium text-slate-300">
              {onlyStarred
                ? "No starred items in this folder"
                : search
                ? "No matching files or folders"
                : "Drag & drop files anywhere here"}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Right-click or tap ⋮ on any item for options
            </p>
          </div>
        ) : viewMode === "grid" ? (
          <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {filteredFiles.map((item) => {
              const isDropTarget = item.is_folder && dropTargetId === item.id;
              const isSelected = selectedIds.has(item.id);
              return (
                <div
                  key={item.id}
                  draggable
                  onDragStart={(e) => startDrag(e, item)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openMenuAt(item, e.clientX, e.clientY);
                  }}
                  onDoubleClick={() => {
                    if (item.is_folder) onOpenFolder(item);
                    else onPreview(item);
                  }}
                  onDragOver={(e) => {
                    if (!item.is_folder) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setDropTargetId(item.id);
                  }}
                  onDragLeave={() => {
                    if (item.is_folder && dropTargetId === item.id) {
                      setDropTargetId(null);
                    }
                  }}
                  onDrop={(e) => {
                    if (!item.is_folder) return;
                    void handleDropOnTarget(e, item.id, item.name);
                  }}
                  className={`group relative flex flex-col items-center rounded-xl border p-3.5 text-center transition-all select-none ${
                    isDropTarget
                      ? "border-sky-400 bg-sky-500/15 ring-2 ring-sky-400/40"
                      : isSelected
                      ? "border-sky-500 bg-sky-500/10 ring-1 ring-sky-500/40"
                      : "border-slate-800/80 bg-slate-950/40 hover:border-slate-700 hover:bg-slate-800/50"
                  }`}
                >
                  {/* Checkbox (Top-Left) */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSelect(item.id);
                    }}
                    aria-label={`Select ${item.name}`}
                    className={`absolute left-1.5 top-1.5 rounded-lg p-1.5 transition-opacity ${
                      isSelected
                        ? "opacity-100 text-sky-400"
                        : "opacity-60 hover:opacity-100 text-slate-500 sm:opacity-0 sm:group-hover:opacity-100"
                    }`}
                  >
                    {isSelected ? (
                      <CheckSquare className="h-4 w-4" />
                    ) : (
                      <Square className="h-4 w-4" />
                    )}
                  </button>

                  {/* Three-dot Menu Button (Top-Right) */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      const r = e.currentTarget.getBoundingClientRect();
                      openMenuAt(item, r.left, r.bottom + 4);
                    }}
                    aria-label={`Options for ${item.name}`}
                    className="absolute right-1.5 top-1.5 rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                  >
                    <MoreVertical className="h-4 w-4" />
                  </button>

                  {/* Star Badge (Bottom-Right Corner of Card) */}
                  {item.is_starred && (
                    <Star
                      aria-label="Starred"
                      className="pointer-events-none absolute bottom-2.5 right-2.5 h-3.5 w-3.5 fill-amber-400 text-amber-400"
                    />
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      if (item.is_folder) onOpenFolder(item);
                      else onPreview(item);
                    }}
                    className="flex w-full flex-col items-center pt-5 focus:outline-none"
                  >
                    <div className="mb-2 w-full">
                      <FileThumbnail item={item} />
                    </div>
                    <p className="mt-1 w-full truncate text-xs font-medium text-slate-100">
                      {item.name}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {item.is_folder ? "Folder" : formatBytes(item.size_bytes)}
                    </p>
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-slate-800">
            <ul className="divide-y divide-slate-800">
              {filteredFiles.map((item) => {
                const isDropTarget = item.is_folder && dropTargetId === item.id;
                const isSelected = selectedIds.has(item.id);
                return (
                  <li
                    key={item.id}
                    draggable
                    onDragStart={(e) => startDrag(e, item)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      openMenuAt(item, e.clientX, e.clientY);
                    }}
                    onDragOver={(e) => {
                      if (!item.is_folder) return;
                      e.preventDefault();
                      e.stopPropagation();
                      setDropTargetId(item.id);
                    }}
                    onDragLeave={() => {
                      if (item.is_folder && dropTargetId === item.id) {
                        setDropTargetId(null);
                      }
                    }}
                    onDrop={(e) => {
                      if (!item.is_folder) return;
                      void handleDropOnTarget(e, item.id, item.name);
                    }}
                    className={`flex items-center justify-between gap-3 px-3 py-2.5 transition-colors select-none sm:px-4 ${
                      isDropTarget
                        ? "bg-sky-500/15 ring-1 ring-inset ring-sky-400"
                        : isSelected
                        ? "bg-sky-500/10"
                        : "hover:bg-slate-800/40"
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

                      {renderItemIcon(item, false)}

                      <div className="flex min-w-0 items-center gap-1.5">
                        {item.is_folder ? (
                          <button
                            type="button"
                            onClick={() => onOpenFolder(item)}
                            className="truncate text-sm font-medium text-slate-100 hover:underline"
                          >
                            {item.name}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onPreview(item)}
                            className="truncate text-left text-sm font-medium text-slate-100 hover:underline"
                          >
                            {item.name}
                          </button>
                        )}
                        {item.is_starred && (
                          <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400" />
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-3">
                      <span className="text-xs text-slate-500">
                        {item.is_folder ? "Folder" : formatBytes(item.size_bytes)}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          const r = e.currentTarget.getBoundingClientRect();
                          openMenuAt(item, r.left - 140, r.bottom + 4);
                        }}
                        aria-label={`Options for ${item.name}`}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                      >
                        <MoreVertical className="h-4 w-4" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>

      {/* Right-Click / Three-Dot Context Menu */}
      {menu && (
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          style={{ left: menu.x, top: menu.y }}
          className="fixed z-50 w-48 overflow-hidden rounded-xl border border-slate-700 bg-slate-900 p-1.5 shadow-2xl"
        >
          {menu.item.is_folder ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onOpenFolder(menu.item);
                setMenu(null);
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              <FolderOpen className="h-4 w-4 text-sky-400" /> Open Folder
            </button>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onPreview(menu.item);
                  setMenu(null);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                <Eye className="h-4 w-4 text-sky-400" /> Preview
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void onDownload(menu.item);
                  setMenu(null);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                <Download className="h-4 w-4 text-emerald-400" /> Download
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onShare(menu.item);
                  setMenu(null);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
              >
                <Share2 className="h-4 w-4 text-sky-400" /> Share Link
              </button>
            </>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              void onToggleStar(target);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Star
              className={`h-4 w-4 text-amber-400 ${
                menu.item.is_starred ? "fill-amber-400" : ""
              }`}
            />
            {menu.item.is_starred ? "Unstar" : "Add Star"}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setClipboard({ mode: "cut", items: [menu.item] });
              setMenu(null);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Scissors className="h-4 w-4 text-slate-300" /> Cut
          </button>
          {!menu.item.is_folder && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setClipboard({ mode: "copy", items: [menu.item] });
                setMenu(null);
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              <Copy className="h-4 w-4 text-slate-300" /> Copy
            </button>
          )}
          {menu.item.is_folder && clipboard && clipboard.items.length > 0 && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const targetId = menu.item.id;
                setMenu(null);
                void pasteClipboardTo(targetId);
              }}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-amber-300 hover:bg-slate-800"
            >
              <ClipboardPaste className="h-4 w-4" /> Paste Here
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setRenameTarget(menu.item);
              setRenameValue(menu.item.name);
              setMenu(null);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Pencil className="h-4 w-4 text-slate-300" /> Rename
          </button>
          <div className="my-1 border-t border-slate-800" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              void onMoveToBin(target);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-rose-400 hover:bg-rose-500/10"
          >
            <Trash2 className="h-4 w-4" /> Move to Bin
          </button>
        </div>
      )}
    </div>
  );
}
