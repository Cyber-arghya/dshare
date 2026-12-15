"use client";

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  CheckSquare,
  Copy,
  Download,
  Eye,
  Film,
  FolderSync,
  Image as ImageIcon,
  MoreVertical,
  Pencil,
  Play,
  RefreshCw,
  Share2,
  Square,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, ensureApiBase, FileItem, getToken } from "@/lib/api";
import { uploadFileDirect } from "@/lib/uploader";
import { clampFixedMenuPosition } from "@/lib/menuPos";
import PCAutoBackupModal from "@/components/PCAutoBackupModal";

interface PhotosPanelProps {
  onPreview: (item: FileItem, allMedia: FileItem[]) => void;
  onChanged?: () => void;
}

function PhotoTile({
  item,
  selected,
  selectionMode,
  onToggleSelect,
  onClick,
  onContextMenu,
  onThreeDot,
}: {
  item: FileItem;
  selected: boolean;
  selectionMode: boolean;
  onToggleSelect: () => void;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onThreeDot: (e: React.MouseEvent) => void;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const isVideo = item.mime_type.toLowerCase().startsWith("video/");

  useEffect(() => {
    let objUrl: string | null = null;
    let cancelled = false;
    const token = getToken();
    if (!token) return;

    fetch(`${API_BASE}/files/${item.id}/thumbnail`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob || cancelled) return;
        objUrl = URL.createObjectURL(blob);
        setSrc(objUrl);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [item.id]);

  return (
    <div
      onContextMenu={onContextMenu}
      className={`group relative aspect-square w-full overflow-hidden rounded-xl border bg-slate-950 transition-all ${
        selected
          ? "border-sky-400 ring-2 ring-sky-500/50"
          : "border-slate-800/80"
      }`}
    >
      {/* Selection Checkbox */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggleSelect();
        }}
        aria-label={`Select ${item.name}`}
        className={`absolute left-1.5 top-1.5 z-10 rounded-lg bg-black/55 p-1 backdrop-blur-sm transition-opacity ${
          selected || selectionMode
            ? "opacity-100 text-sky-400"
            : "opacity-60 hover:opacity-100 text-white sm:opacity-0 sm:group-hover:opacity-100"
        }`}
      >
        {selected ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
      </button>

      <button
        type="button"
        onClick={() => {
          if (selectionMode) onToggleSelect();
          else onClick();
        }}
        className="h-full w-full focus:outline-none"
      >
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={item.name}
            loading="lazy"
            className={`h-full w-full object-cover transition-transform duration-200 ${
              selected ? "scale-95 opacity-85" : "group-hover:scale-105"
            }`}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1 p-2 text-slate-500">
            {isVideo ? (
              <Film className="h-7 w-7 text-purple-400" />
            ) : (
              <ImageIcon className="h-7 w-7 text-emerald-400" />
            )}
            <span className="w-full truncate text-[10px]">{item.name}</span>
          </div>
        )}
      </button>

      {isVideo && (
        <span className="pointer-events-none absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
          <Play className="h-2.5 w-2.5 fill-white" /> Video
        </span>
      )}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onThreeDot(e);
        }}
        aria-label={`Actions for ${item.name}`}
        className="absolute right-1.5 top-1.5 z-10 rounded-lg bg-black/55 p-1 text-white opacity-70 backdrop-blur-sm transition-opacity hover:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
      >
        <MoreVertical className="h-4 w-4" />
      </button>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent p-2 opacity-0 transition-opacity group-hover:opacity-100">
        <p className="truncate text-left text-[11px] font-medium text-white">{item.name}</p>
      </div>
    </div>
  );
}

function formatDateGroup(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const todayKey = now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  if (d.toDateString() === todayKey) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function PhotosPanel({ onPreview, onChanged }: PhotosPanelProps) {
  const [items, setItems] = useState<FileItem[]>([]);
  const [filter, setFilter] = useState<"all" | "photos" | "videos">("all");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Album Share Dialog state
  const albumDialogRef = useRef<HTMLDialogElement>(null);
  const [albumOpen, setAlbumOpen] = useState(false);
  const [albumTitle, setAlbumTitle] = useState("My Shared Album");
  const [albumPassword, setAlbumPassword] = useState("");
  const [albumExpiryHours, setAlbumExpiryHours] = useState("168");
  const [albumUrl, setAlbumUrl] = useState<string | null>(null);
  const [albumLoading, setAlbumLoading] = useState(false);
  const [albumCopied, setAlbumCopied] = useState(false);
  const [pcBackupOpen, setPcBackupOpen] = useState(false);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ item: FileItem; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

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

  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const { left, top } = clampFixedMenuPosition(menuRef.current, menu.x, menu.y);
    if (left !== menu.x || top !== menu.y) {
      setMenu((prev) => (prev ? { ...prev, x: left, y: top } : null));
    }
  }, [menu]);

  const openMenuAt = (item: FileItem, clientX: number, clientY: number) => {
    const pos = clampFixedMenuPosition(null, clientX, clientY);
    setMenu({ item, x: pos.left, y: pos.top });
  };

  const [copyToast, setCopyToast] = useState<string | null>(null);
  const showCopyToast = (msg: string) => {
    setCopyToast(msg);
    setTimeout(() => setCopyToast((prev) => (prev === msg ? null : prev)), 2500);
  };

  const handleCopyItem = async (target: FileItem) => {
    try {
      sessionStorage.setItem(
        "dshare_vault_clipboard",
        JSON.stringify({ mode: "copy", items: [target] })
      );
    } catch {
      // ignore storage quota errors
    }
    if (
      target.mime_type.startsWith("image/") &&
      typeof ClipboardItem !== "undefined" &&
      navigator.clipboard?.write
    ) {
      try {
        await ensureApiBase();
        const t = getToken() || "";
        const res = await fetch(`${API_BASE}/files/${target.id}/stream`, {
          headers: t ? { Authorization: `Bearer ${t}` } : undefined,
        });
        if (res.ok) {
          const blob = await res.blob();
          const imgUrl = URL.createObjectURL(blob);
          const pngBlob = await new Promise<Blob | null>((resolve) => {
            const img = new Image();
            img.onload = () => {
              const canvas = document.createElement("canvas");
              canvas.width = img.naturalWidth;
              canvas.height = img.naturalHeight;
              const ctx = canvas.getContext("2d");
              ctx?.drawImage(img, 0, 0);
              canvas.toBlob((b) => resolve(b), "image/png");
              URL.revokeObjectURL(imgUrl);
            };
            img.onerror = () => {
              URL.revokeObjectURL(imgUrl);
              resolve(null);
            };
            img.src = imgUrl;
          });
          if (pngBlob) {
            await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
            showCopyToast(`Copied "${target.name}" to clipboard`);
            return;
          }
        }
      } catch {
        // fallback below
      }
    }
    showCopyToast(`Copied "${target.name}" — Paste in My Vault (Ctrl+V)`);
  };

  const loadPhotos = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<{ files: FileItem[] }>("/files/photos");
      setItems(res.files);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPhotos();
  }, [loadPhotos]);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      const files = e.clipboardData?.files;
      if (!files || files.length === 0) return;
      e.preventDefault();
      void (async () => {
        setPasteNotice(`Uploading ${files.length} pasted file(s) to Vault...`);
        for (const f of Array.from(files)) {
          await uploadFileDirect(f, null);
        }
        await loadPhotos();
        onChanged?.();
        setPasteNotice(`Uploaded ${files.length} pasted photo(s) to Vault & Photos.`);
        setTimeout(() => setPasteNotice(null), 3000);
      })();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && selectedIds.size > 0) {
        const first = items.find((i) => selectedIds.has(i.id));
        if (first) {
          void navigator.clipboard.writeText(first.name).catch(() => {});
          setPasteNotice(`Copied ${selectedIds.size} selected photo(s).`);
          setTimeout(() => setPasteNotice(null), 2000);
        }
      }
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [items, selectedIds, loadPhotos, onChanged]);

  useEffect(() => {
    const d = albumDialogRef.current;
    if (!d) return;
    if (albumOpen && !d.open) d.showModal();
    else if (!albumOpen && d.open) d.close();
  }, [albumOpen]);

  const filtered = useMemo(() => {
    return items.filter((item) => {
      const m = item.mime_type.toLowerCase();
      if (filter === "photos") return !m.startsWith("video/");
      if (filter === "videos") return m.startsWith("video/");
      return true;
    });
  }, [items, filter]);

  const grouped = useMemo(() => {
    const map = new Map<string, FileItem[]>();
    for (const item of filtered) {
      const dateStr = item.taken_at || item.created_at;
      const label = formatDateGroup(dateStr);
      const list = map.get(label) || [];
      list.push(item);
      map.set(label, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (filtered.length > 0 && selectedIds.size === filtered.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filtered.map((i) => i.id)));
    }
  };

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    await Promise.all(ids.map((id) => apiFetch(`/files/${id}`, { method: "DELETE" })));
    setSelectedIds(new Set());
    await loadPhotos();
    onChanged?.();
  };

  const handleCreateAlbumShare = async (e: React.FormEvent) => {
    e.preventDefault();
    setAlbumLoading(true);
    setError(null);
    try {
      const hours = Number(albumExpiryHours);
      const expiresAt =
        hours > 0 ? new Date(Date.now() + hours * 3600 * 1000).toISOString() : null;

      const res = await apiFetch<{ short_token: string }>("/share/album", {
        method: "POST",
        body: JSON.stringify({
          title: albumTitle.trim() || "Shared Album",
          file_ids: Array.from(selectedIds),
          password: albumPassword.trim(),
          expires_at: expiresAt,
        }),
      });
      setAlbumUrl(`${window.location.origin}/a/${res.short_token}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setAlbumLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
        Loading Photos &amp; Videos...
      </div>
    );
  }

  return (
    <section className="flex flex-1 flex-col overflow-visible rounded-2xl border border-slate-800 bg-slate-900">
      {/* Sticky Toolbar & Bulk Action Bar (Mobile + PC) */}
      <div className="sticky top-0 z-20 rounded-t-2xl bg-slate-950/95 backdrop-blur-md">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-3 py-2.5 sm:px-4 sm:py-3">
        <div className="flex items-center gap-2">
          <ImageIcon className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-100">Photos &amp; Videos</h2>
          <span className="text-xs text-slate-500">({filtered.length})</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleSelectAll}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            {filtered.length > 0 && selectedIds.size === filtered.length ? (
              <CheckSquare className="h-3.5 w-3.5 text-sky-400" />
            ) : (
              <Square className="h-3.5 w-3.5" />
            )}
            Select All
          </button>

          <div className="flex rounded-lg border border-slate-700 bg-slate-950 p-0.5 text-xs">
            {(["all", "photos", "videos"] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setFilter(mode)}
                className={`rounded-md px-2.5 py-1 capitalize ${
                  filter === mode
                    ? "bg-slate-800 font-medium text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {mode}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setPcBackupOpen(true)}
            title="PC Folder Auto-Backup (Photos & Videos)"
            className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-500/20"
          >
            <FolderSync className="h-3.5 w-3.5" /> PC Backup
          </button>

          <button
            type="button"
            onClick={() => void loadPhotos()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {/* Bulk Action Bar */}
      {selectedIds.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-sky-500/30 bg-sky-500/10 px-4 py-2">
          <span className="text-xs font-semibold text-sky-200">
            {selectedIds.size} selected
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setAlbumTitle("Shared Album");
                setAlbumPassword("");
                setAlbumUrl(null);
                setAlbumCopied(false);
                setAlbumOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1 text-xs font-semibold text-white hover:bg-sky-500"
            >
              <Share2 className="h-3.5 w-3.5" /> Share as Album
            </button>
            <button
              type="button"
              onClick={() => void handleBulkDelete()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-500"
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
      </div>

      {pasteNotice && (
        <p className="border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-300">
          {pasteNotice}
        </p>
      )}

      {error && (
        <p className="border-b border-slate-800 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          {error}
        </p>
      )}

      {filtered.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
          <ImageIcon className="h-10 w-10 text-slate-700" />
          <p className="mt-3 text-sm font-medium text-slate-300">No photos or videos yet</p>
          <p className="mt-1 text-xs text-slate-500">
            Upload media, import a Google Takeout ZIP, or sync from the mobile app to see your timeline here.
          </p>
        </div>
      ) : (
        <div className="flex-1 space-y-6 overflow-y-auto p-4">
          {grouped.map(([dateLabel, groupItems]) => (
            <div key={dateLabel} className="space-y-2.5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                {dateLabel}
              </h3>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
                {groupItems.map((item) => (
                  <PhotoTile
                    key={item.id}
                    item={item}
                    selected={selectedIds.has(item.id)}
                    selectionMode={selectedIds.size > 0}
                    onToggleSelect={() => toggleSelect(item.id)}
                    onClick={() => onPreview(item, filtered)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openMenuAt(item, e.clientX, e.clientY);
                    }}
                    onThreeDot={(e) => openMenuAt(item, e.clientX, e.clientY)}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Share Album Modal */}
      <dialog
        ref={albumDialogRef}
        aria-labelledby="album-dialog-title"
        onCancel={(e) => {
          e.preventDefault();
          setAlbumOpen(false);
        }}
        className="m-auto w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 text-slate-100 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2">
          <h1 id="album-dialog-title" className="text-base font-semibold">
            Share Album ({selectedIds.size} items)
          </h1>
          <button
            type="button"
            onClick={() => setAlbumOpen(false)}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {!albumUrl ? (
          <form onSubmit={handleCreateAlbumShare} className="mt-4 space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-300">Album Title</label>
              <input
                type="text"
                required
                value={albumTitle}
                onChange={(e) => setAlbumTitle(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">
                Optional Password (min 8 chars)
              </label>
              <input
                type="password"
                value={albumPassword}
                onChange={(e) => setAlbumPassword(e.target.value)}
                placeholder="Leave blank for public album"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-300">Expiration</label>
              <select
                value={albumExpiryHours}
                onChange={(e) => setAlbumExpiryHours(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
              >
                <option value="24">24 Hours</option>
                <option value="168">7 Days</option>
                <option value="0">Never Expires</option>
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAlbumOpen(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={albumLoading}
                className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {albumLoading ? "Creating..." : "Create Album Link"}
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-4 space-y-3">
            <div className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 p-2.5">
              <input
                type="text"
                readOnly
                value={albumUrl}
                className="w-full bg-transparent text-xs text-slate-200 focus:outline-none"
              />
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(albumUrl);
                  setAlbumCopied(true);
                  setTimeout(() => setAlbumCopied(false), 1500);
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-md bg-sky-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
              >
                {albumCopied ? (
                  <>
                    <Check className="h-3.5 w-3.5" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" /> Copy
                  </>
                )}
              </button>
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setAlbumOpen(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs text-slate-300 hover:bg-slate-800"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </dialog>

      <PCAutoBackupModal
        open={pcBackupOpen}
        onClose={() => setPcBackupOpen(false)}
        targetFolderId={null}
        targetFolderName="Photos / Root Vault"
        defaultMediaOnly={true}
        onCompleted={() => {
          void loadPhotos();
          onChanged?.();
        }}
      />

      {menu && (
        <div
          ref={menuRef}
          role="menu"
          onClick={(e) => e.stopPropagation()}
          style={{ left: menu.x, top: menu.y }}
          className="fixed z-50 max-h-[calc(100vh-16px)] w-48 overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 p-1.5 shadow-2xl"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              void handleCopyItem(target);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Copy className="h-4 w-4 text-cyan-400" /> Copy
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              onPreview(target, filtered);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Eye className="h-4 w-4 text-sky-400" /> Preview
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              void handleCopyItem(target);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Copy className="h-4 w-4 text-cyan-400" /> Copy
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              const t = encodeURIComponent(getToken() || "");
              window.open(`${API_BASE}/files/${target.id}/stream?download=1&token=${t}`, "_blank");
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Download className="h-4 w-4 text-emerald-400" /> Download
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              void handleCopyItem(target);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Copy className="h-4 w-4 text-cyan-400" /> Copy
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              toggleSelect(target.id);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <CheckSquare className="h-4 w-4 text-sky-400" />{" "}
            {selectedIds.has(menu.item.id) ? "Deselect" : "Select"}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              void handleCopyItem(target);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Copy className="h-4 w-4 text-cyan-400" /> Copy
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              void (async () => {
                await apiFetch(`/files/${target.id}/star`, {
                  method: "PATCH",
                  body: JSON.stringify({ is_starred: !target.is_starred }),
                });
                await loadPhotos();
                onChanged?.();
              })();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Star
              className={`h-4 w-4 text-amber-400 ${menu.item.is_starred ? "fill-amber-400" : ""}`}
            />
            {menu.item.is_starred ? "Remove Star" : "Add Star"}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              void handleCopyItem(target);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Copy className="h-4 w-4 text-cyan-400" /> Copy
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              const next = window.prompt("Rename photo:", target.name);
              if (next && next.trim() && next.trim() !== target.name) {
                void (async () => {
                  await apiFetch(`/files/${target.id}`, {
                    method: "PATCH",
                    body: JSON.stringify({ name: next.trim() }),
                  });
                  await loadPhotos();
                  onChanged?.();
                })();
              }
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
              void handleCopyItem(target);
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Copy className="h-4 w-4 text-cyan-400" /> Copy
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = menu.item;
              setMenu(null);
              void (async () => {
                await apiFetch(`/files/${target.id}`, { method: "DELETE" });
                await loadPhotos();
                onChanged?.();
              })();
            }}
            className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-rose-400 hover:bg-rose-500/10"
          >
            <Trash2 className="h-4 w-4" /> Move to Bin
          </button>
        </div>
      )}
      {copyToast && (
        <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-xl border border-cyan-500/40 bg-slate-900/95 px-4 py-2 text-xs font-medium text-cyan-200 shadow-xl">
          {copyToast}
        </div>
      )}
    </section>
  );
}
