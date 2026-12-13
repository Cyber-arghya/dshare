"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileText,
  FileVideo,
  Folder,
  FolderPlus,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Search,
  Share2,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { apiFetch, FileItem, formatBytes } from "@/lib/api";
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
  error?: string;
}

interface FileManagerProps {
  files: FileItem[];
  crumbs: Crumb[];
  onOpenFolder: (folder: FileItem) => void;
  onCrumbClick: (index: number) => void;
  onCreateFolder: (name: string) => Promise<void>;
  onDownload: (item: FileItem) => Promise<void>;
  onShare: (item: FileItem) => void;
  onDelete: (item: FileItem) => Promise<void>;
  onRefresh: () => Promise<void>;
}

const INTERNAL_DRAG_MIME = "application/x-dshare-item-id";

function renderItemIcon(item: FileItem, large: boolean) {
  const cls = large ? "h-11 w-11" : "h-5 w-5 shrink-0";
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

export function FileManager({
  files,
  crumbs,
  onOpenFolder,
  onCrumbClick,
  onCreateFolder,
  onDownload,
  onShare,
  onDelete,
  onRefresh,
}: FileManagerProps) {
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [search, setSearch] = useState("");
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [dropTargetId, setDropTargetId] = useState<string | null | "canvas">(null);
  const [uploads, setUploads] = useState<UploadTask[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const currentFolder = crumbs[crumbs.length - 1];

  const filteredFiles = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return files;
    return files.filter((f) => f.name.toLowerCase().includes(q));
  }, [files, search]);

  const queueUploads = async (
    fileList: FileList | File[],
    targetFolderId: string | null,
    targetName: string
  ) => {
    const arr = Array.from(fileList);
    if (arr.length === 0) return;

    for (const file of arr) {
      const taskId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setUploads((prev) => [
        ...prev,
        { id: taskId, name: file.name, targetName, progress: 0, stage: "Queued" },
      ]);

      try {
        await uploadFileDirect(file, targetFolderId, (progress, stage) => {
          setUploads((prev) =>
            prev.map((t) => (t.id === taskId ? { ...t, progress, stage } : t))
          );
        });
        setUploads((prev) => prev.filter((t) => t.id !== taskId));
        await onRefresh();
      } catch (err) {
        setUploads((prev) =>
          prev.map((t) =>
            t.id === taskId ? { ...t, stage: "Failed", error: (err as Error).message } : t
          )
        );
      }
    }
  };

  const handleMoveItem = async (itemId: string, targetFolderId: string | null) => {
    if (itemId === targetFolderId) return;
    await apiFetch(`/files/${itemId}/move`, {
      method: "PATCH",
      body: JSON.stringify({ parent_folder_id: targetFolderId }),
    });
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

    const movedItemId = e.dataTransfer.getData(INTERNAL_DRAG_MIME);
    if (movedItemId) {
      await handleMoveItem(movedItemId, targetFolderId);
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
      className={`overflow-hidden rounded-2xl border bg-slate-900/95 shadow-2xl transition-colors ${
        dropTargetId === "canvas"
          ? "border-sky-400 ring-2 ring-sky-500/30"
          : "border-slate-800"
      }`}
    >
      {/* macOS Finder-style Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/70 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <div className="hidden items-center gap-1.5 pr-2 sm:flex" aria-hidden="true">
            <span className="h-3 w-3 rounded-full bg-rose-500/80" />
            <span className="h-3 w-3 rounded-full bg-amber-500/80" />
            <span className="h-3 w-3 rounded-full bg-emerald-500/80" />
          </div>

          <button
            type="button"
            disabled={crumbs.length <= 1}
            onClick={() => onCrumbClick(crumbs.length - 2)}
            title="Back"
            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-35"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>

          {/* Interactive Breadcrumbs (also Drop Targets!) */}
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
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search..."
              className="w-36 rounded-lg border border-slate-800 bg-slate-900 py-1.5 pl-8 pr-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none sm:w-44"
            />
          </div>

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
            <FolderPlus className="h-3.5 w-3.5" /> New Folder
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

      {/* Active Upload Queue */}
      {uploads.length > 0 && (
        <div className="space-y-2 border-b border-slate-800 bg-slate-950/50 px-4 py-3">
          {uploads.map((u) => (
            <div key={u.id} className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="truncate font-medium text-slate-200">
                  {u.name} <span className="text-slate-500">→ {u.targetName}</span>
                </span>
                <span className={u.error ? "text-rose-400" : "text-sky-400"}>
                  {u.error ? u.error : `${u.stage} ${u.progress}%`}
                </span>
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

      {/* Drop Hint Banner */}
      {dropTargetId === "canvas" && (
        <div className="border-b border-sky-500/30 bg-sky-500/10 px-4 py-2 text-center text-xs font-medium text-sky-300">
          Drop files here to upload directly into &ldquo;{currentFolder.name}&rdquo; (or drop onto any folder)
        </div>
      )}

      {/* Canvas Content */}
      <div className="min-h-[320px] p-4">
        {filteredFiles.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-dashed border-slate-800 text-center">
            <UploadCloud className="h-10 w-10 text-slate-600" />
            <p className="mt-3 text-sm font-medium text-slate-300">
              {search ? "No matching files or folders" : "Drag & drop files anywhere here"}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Or drop directly onto any folder to upload straight inside it
            </p>
          </div>
        ) : viewMode === "grid" ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
            {filteredFiles.map((item) => {
              const isDropTarget = item.is_folder && dropTargetId === item.id;
              return (
                <div
                  key={item.id}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData(INTERNAL_DRAG_MIME, item.id);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDoubleClick={() => {
                    if (item.is_folder) onOpenFolder(item);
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
                  className={`group relative flex flex-col items-center rounded-xl border p-3.5 text-center transition-all ${
                    isDropTarget
                      ? "border-sky-400 bg-sky-500/15 ring-2 ring-sky-400/40"
                      : "border-slate-800/80 bg-slate-950/40 hover:border-slate-700 hover:bg-slate-800/50"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      if (item.is_folder) onOpenFolder(item);
                    }}
                    className="flex w-full flex-col items-center focus:outline-none"
                  >
                    <div className="my-2">{renderItemIcon(item, true)}</div>
                    <p className="mt-1 w-full truncate text-xs font-medium text-slate-100">
                      {item.name}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {item.is_folder ? "Folder" : formatBytes(item.size_bytes)}
                    </p>
                  </button>

                  {/* Quick Hover Actions */}
                  <div className="mt-2.5 flex items-center gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                    {!item.is_folder && (
                      <>
                        <button
                          type="button"
                          onClick={() => void onDownload(item)}
                          title="Download"
                          className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onShare(item)}
                          title="Share"
                          className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-sky-400"
                        >
                          <Share2 className="h-3.5 w-3.5" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => void onDelete(item)}
                      title="Delete"
                      className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-slate-800">
            <ul className="divide-y divide-slate-800">
              {filteredFiles.map((item) => {
                const isDropTarget = item.is_folder && dropTargetId === item.id;
                return (
                  <li
                    key={item.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(INTERNAL_DRAG_MIME, item.id);
                      e.dataTransfer.effectAllowed = "move";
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
                    className={`flex items-center justify-between gap-4 px-4 py-2.5 transition-colors ${
                      isDropTarget
                        ? "bg-sky-500/15 ring-1 ring-inset ring-sky-400"
                        : "hover:bg-slate-800/40"
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {renderItemIcon(item, false)}
                      <div className="min-w-0">
                        {item.is_folder ? (
                          <button
                            type="button"
                            onClick={() => onOpenFolder(item)}
                            className="truncate text-sm font-medium text-slate-100 hover:underline"
                          >
                            {item.name}
                          </button>
                        ) : (
                          <p className="truncate text-sm font-medium text-slate-100">
                            {item.name}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-4">
                      <span className="hidden text-xs text-slate-500 sm:inline">
                        {item.is_folder ? "Folder" : formatBytes(item.size_bytes)}
                      </span>
                      <div className="flex items-center gap-1">
                        {!item.is_folder && (
                          <>
                            <button
                              type="button"
                              onClick={() => void onDownload(item)}
                              title="Download"
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                            >
                              <Download className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onShare(item)}
                              title="Share"
                              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-sky-400"
                            >
                              <Share2 className="h-4 w-4" />
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => void onDelete(item)}
                          title="Delete"
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
