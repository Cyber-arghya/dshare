"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  Check,
  CheckSquare,
  Copy,
  ExternalLink,
  FolderHeart,
  Image as ImageIcon,
  Lock,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, FileItem, formatBytes, getToken } from "@/lib/api";

import { ConfirmDialog } from "@/components/ConfirmDialog";

interface AlbumSummary {
  id: string;
  title: string;
  short_token: string;
  password_protected: boolean;
  expires_at?: string | null;
  file_ids: string[];
  item_count: number;
  total_bytes: number;
  cover_file_id?: string | null;
  created_at: string;
}

function AuthThumb({ fileId, alt, isVideo }: { fileId: string; alt: string; isVideo?: boolean }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    const token = getToken();
    if (!token || !fileId) return;

    fetch(`${API_BASE}/files/${fileId}/thumbnail`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!active || !blob) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {});

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [fileId]);

  if (!src) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-slate-950 text-slate-600">
        {isVideo ? <Play className="h-7 w-7" /> : <ImageIcon className="h-7 w-7" />}
      </div>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} loading="lazy" className="h-full w-full object-cover" />
  );
}

export function AlbumsPanel({
  onPreview,
}: {
  onPreview: (item: FileItem, siblings: FileItem[]) => void;
}) {
  const [albums, setAlbums] = useState<AlbumSummary[]>([]);
  const [allMedia, setAllMedia] = useState<FileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [openAlbum, setOpenAlbum] = useState<AlbumSummary | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleInput, setTitleInput] = useState("");
  const [selectedInAlbum, setSelectedInAlbum] = useState<Set<string>>(new Set());

  // Add Photos to Existing Album Modal State
  const [showAddPicker, setShowAddPicker] = useState(false);
  const [selectedToAdd, setSelectedToAdd] = useState<Set<string>>(new Set());
  const [savingAlbum, setSavingAlbum] = useState(false);

  // Create Album Modal State
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [selectedNewIds, setSelectedNewIds] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const [albumRes, mediaRes] = await Promise.all([
        apiFetch<{ albums: AlbumSummary[] }>("/share/albums"),
        apiFetch<{ files: FileItem[] }>("/files/photos"),
      ]);
      setAlbums(albumRes.albums || []);
      setAllMedia(mediaRes.files || []);
      setOpenAlbum((prev) =>
        prev ? (albumRes.albums || []).find((a) => a.id === prev.id) || null : null
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleCopy = async (album: AlbumSummary) => {
    const url = `${window.location.origin}/a/${album.short_token}`;
    await navigator.clipboard.writeText(url);
    setCopiedId(album.id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const [confirmState, setConfirmState] = useState<{ title: string; message: string; confirmLabel?: string; onConfirm: () => void } | null>(null);

  const handleDeleteAlbum = (album: AlbumSummary) => {
    setConfirmState({
      title: "Delete Album?",
      message: `Delete album "${album.title}"? (Your photos will stay safe in Photos/Vault)`,
      confirmLabel: "Delete Album",
      onConfirm: async () => {
        setConfirmState(null);
        await apiFetch(`/share/album/${album.id}`, { method: "DELETE" });
        if (openAlbum?.id === album.id) setOpenAlbum(null);
        await loadData();
      },
    });
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openAlbum || !titleInput.trim()) return;
    await apiFetch(`/share/album/${openAlbum.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        title: titleInput.trim(),
        file_ids: openAlbum.file_ids,
      }),
    });
    setEditingTitle(false);
    await loadData();
  };

  const handleRemoveSelectedFromAlbum = () => {
    if (!openAlbum || selectedInAlbum.size === 0) return;
    setConfirmState({
      title: "Remove from Album?",
      message: `Remove ${selectedInAlbum.size} item(s) from "${openAlbum.title}"? (Your files will stay safe in Photos/Drive)`,
      confirmLabel: "Remove",
      onConfirm: async () => {
        setConfirmState(null);
        const remaining = openAlbum.file_ids.filter((id) => !selectedInAlbum.has(id));
        await apiFetch(`/share/album/${openAlbum.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            title: openAlbum.title,
            file_ids: remaining,
          }),
        });
        setSelectedInAlbum(new Set());
        await loadData();
      },
    });
  };

  const handleAddSelectedToAlbum = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openAlbum || selectedToAdd.size === 0) return;
    setSavingAlbum(true);
    try {
      const merged = Array.from(new Set([...openAlbum.file_ids, ...Array.from(selectedToAdd)]));
      await apiFetch(`/share/album/${openAlbum.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          title: openAlbum.title,
          file_ids: merged,
        }),
      });
      setShowAddPicker(false);
      setSelectedToAdd(new Set());
      await loadData();
    } finally {
      setSavingAlbum(false);
    }
  };

  const handleCreateAlbum = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedNewIds.size === 0) return;
    setCreating(true);
    try {
      await apiFetch("/share/album", {
        method: "POST",
        body: JSON.stringify({
          title: newTitle.trim() || "Shared Album",
          password: newPassword.trim() || undefined,
          file_ids: Array.from(selectedNewIds),
        }),
      });
      setShowCreate(false);
      setNewTitle("");
      setNewPassword("");
      setSelectedNewIds(new Set());
      await loadData();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  if (loading) {
    return <p className="p-8 text-center text-sm text-slate-400">Loading albums...</p>;
  }

  // Inside Album View
  if (openAlbum) {
    const albumFiles = allMedia.filter((f) => openAlbum.file_ids.includes(f.id));
    const availableToAdd = allMedia.filter((f) => !openAlbum.file_ids.includes(f.id));
    const allSelectedInAlbum =
      albumFiles.length > 0 && selectedInAlbum.size === albumFiles.length;

    return (
      <section className="flex flex-1 flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/60 px-4 py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setOpenAlbum(null);
                setEditingTitle(false);
                setSelectedInAlbum(new Set());
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Albums
            </button>

            {editingTitle ? (
              <form onSubmit={handleRenameSubmit} className="flex items-center gap-2">
                <input
                  type="text"
                  autoFocus
                  value={titleInput}
                  onChange={(e) => setTitleInput(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="rounded-lg bg-sky-600 px-2.5 py-1 text-xs font-semibold text-white"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setEditingTitle(false)}
                  className="rounded-lg border border-slate-700 px-2 py-1 text-xs text-slate-400"
                >
                  Cancel
                </button>
              </form>
            ) : (
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-slate-100">{openAlbum.title}</h2>
                <button
                  type="button"
                  onClick={() => {
                    setTitleInput(openAlbum.title);
                    setEditingTitle(true);
                  }}
                  title="Rename album"
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <span className="text-xs text-slate-500">
                  {albumFiles.length} items · {formatBytes(openAlbum.total_bytes)}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedToAdd(new Set());
                setShowAddPicker(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              <Plus className="h-3.5 w-3.5" /> Add Photos / Videos
            </button>

            {albumFiles.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (allSelectedInAlbum) {
                    setSelectedInAlbum(new Set());
                  } else {
                    setSelectedInAlbum(new Set(albumFiles.map((f) => f.id)));
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
              >
                {allSelectedInAlbum ? (
                  <CheckSquare className="h-3.5 w-3.5 text-sky-400" />
                ) : (
                  <Square className="h-3.5 w-3.5" />
                )}
                {allSelectedInAlbum ? "Clear" : "Select All"}
              </button>
            )}

            {selectedInAlbum.size > 0 && (
              <button
                type="button"
                onClick={() => void handleRemoveSelectedFromAlbum()}
                title="Removes only from this album (keeps files in Photos & Drive)"
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
              >
                <X className="h-3.5 w-3.5" /> Remove from Album ({selectedInAlbum.size})
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleCopy(openAlbum)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              {copiedId === openAlbum.id ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-400" /> Copied
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" /> Copy Share Link
                </>
              )}
            </button>
            <a
              href={`/a/${openAlbum.short_token}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
            >
              Open <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <button
              type="button"
              onClick={() => void handleDeleteAlbum(openAlbum)}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
            >
              <Trash2 className="h-3.5 w-3.5" /> Delete Album
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {albumFiles.length === 0 ? (
            <div className="py-12 text-center">
              <p className="text-sm text-slate-400">No items in this album yet.</p>
              <button
                type="button"
                onClick={() => {
                  setSelectedToAdd(new Set());
                  setShowAddPicker(true);
                }}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                <Plus className="h-3.5 w-3.5" /> Add Photos / Videos
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
              {albumFiles.map((item) => {
                const isVideo = item.mime_type.startsWith("video/");
                const isSelected = selectedInAlbum.has(item.id);
                return (
                  <div
                    key={item.id}
                    className={`group relative aspect-square overflow-hidden rounded-xl border bg-slate-950 transition ${
                      isSelected
                        ? "border-sky-400 ring-2 ring-sky-400/50"
                        : "border-slate-800 hover:border-slate-600"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onPreview(item, albumFiles)}
                      className="h-full w-full"
                    >
                      <AuthThumb fileId={item.id} alt={item.name} isVideo={isVideo} />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedInAlbum((prev) => {
                          const next = new Set(prev);
                          if (next.has(item.id)) next.delete(item.id);
                          else next.add(item.id);
                          return next;
                        });
                      }}
                      aria-label={`Select ${item.name}`}
                      className={`absolute left-2 top-2 flex h-6 w-6 items-center justify-center rounded-full border transition ${
                        isSelected
                          ? "border-sky-400 bg-sky-500 text-white"
                          : "border-white/50 bg-black/50 text-transparent group-hover:text-white/75"
                      }`}
                    >
                      <Check className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Add Photos / Videos to Album Modal */}
        {showAddPicker && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
            <form
              onSubmit={handleAddSelectedToAlbum}
              className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl"
            >
              <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
                <h3 className="text-sm font-semibold text-slate-100">
                  Add Photos / Videos to &quot;{openAlbum.title}&quot;
                </h3>
                <button
                  type="button"
                  onClick={() => setShowAddPicker(false)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto p-4">
                {availableToAdd.length === 0 ? (
                  <p className="py-10 text-center text-xs text-slate-500">
                    All photos and videos from your Photos library are already in this album.
                  </p>
                ) : (
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                    {availableToAdd.map((item) => {
                      const selected = selectedToAdd.has(item.id);
                      const isVideo = item.mime_type.startsWith("video/");
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setSelectedToAdd((prev) => {
                              const next = new Set(prev);
                              if (next.has(item.id)) next.delete(item.id);
                              else next.add(item.id);
                              return next;
                            });
                          }}
                          className={`relative aspect-square overflow-hidden rounded-xl border transition ${
                            selected
                              ? "border-emerald-400 ring-2 ring-emerald-400/50"
                              : "border-slate-800 hover:border-slate-600"
                          }`}
                        >
                          <AuthThumb fileId={item.id} alt={item.name} isVideo={isVideo} />
                          {selected && (
                            <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-white">
                              <Check className="h-3 w-3" />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-slate-800 px-5 py-3">
                <button
                  type="button"
                  onClick={() => setShowAddPicker(false)}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingAlbum || selectedToAdd.size === 0}
                  className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  {savingAlbum ? "Adding..." : `Add Selected (${selectedToAdd.size})`}
                </button>
              </div>
            </form>
          </div>
        )}
      </section>
    );
  }

  // Albums Grid View
  return (
    <section className="flex flex-1 flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/60 px-4 py-3">
        <div className="flex items-center gap-2">
          <FolderHeart className="h-4 w-4 text-sky-400" />
          <h2 className="text-sm font-semibold text-slate-100">Albums ({albums.length})</h2>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" /> Create Album
          </button>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {error && (
        <p className="border-b border-slate-800 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          {error}
        </p>
      )}

      <div className="flex-1 overflow-y-auto p-4">
        {albums.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <FolderHeart className="h-10 w-10 text-slate-600" />
            <p className="mt-3 text-sm font-medium text-slate-300">No albums created yet</p>
            <p className="mt-1 text-xs text-slate-500">
              Click &quot;Create Album&quot; or select photos in the Photos tab to build a shareable album.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
            {albums.map((album) => (
              <div
                key={album.id}
                className="group overflow-hidden rounded-2xl border border-slate-800 bg-slate-950/70 transition hover:border-sky-500/40"
              >
                <button
                  type="button"
                  onClick={() => setOpenAlbum(album)}
                  className="relative block aspect-[4/3] w-full overflow-hidden bg-slate-900"
                >
                  {album.cover_file_id ? (
                    <AuthThumb fileId={album.cover_file_id} alt={album.title} />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-600">
                      <FolderHeart className="h-10 w-10" />
                    </div>
                  )}
                  {album.password_protected && (
                    <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-slate-950/80 px-2 py-0.5 text-[10px] font-medium text-amber-300">
                      <Lock className="h-3 w-3" /> Locked
                    </span>
                  )}
                </button>

                <div className="p-3">
                  <button
                    type="button"
                    onClick={() => setOpenAlbum(album)}
                    className="block w-full truncate text-left text-sm font-semibold text-slate-100 hover:text-sky-300"
                  >
                    {album.title}
                  </button>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {album.item_count} items · {formatBytes(album.total_bytes)}
                  </p>

                  <div className="mt-3 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleCopy(album)}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                    >
                      {copiedId === album.id ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-400" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" /> Copy Link
                        </>
                      )}
                    </button>
                    <a
                      href={`/a/${album.short_token}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open album link"
                      className="rounded-lg border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={() => void handleDeleteAlbum(album)}
                      title="Delete album"
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create Album Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <form
            onSubmit={handleCreateAlbum}
            className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <h3 className="text-sm font-semibold text-slate-100">Create New Album</h3>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 border-b border-slate-800 p-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <input
                  type="text"
                  required
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Album title (e.g., Cox's Bazar Trip)"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                />
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Optional viewer password"
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <p className="text-xs text-slate-400">
                Select photos/videos ({selectedNewIds.size} selected):
              </p>
            </div>

            <div className="flex-1 overflow-y-auto p-4">
              {allMedia.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">
                  No photos or videos in your vault yet.
                </p>
              ) : (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                  {allMedia.map((item) => {
                    const selected = selectedNewIds.has(item.id);
                    const isVideo = item.mime_type.startsWith("video/");
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setSelectedNewIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.id)) next.delete(item.id);
                            else next.add(item.id);
                            return next;
                          });
                        }}
                        className={`relative aspect-square overflow-hidden rounded-xl border transition ${
                          selected
                            ? "border-sky-400 ring-2 ring-sky-400/50"
                            : "border-slate-800 hover:border-slate-600"
                        }`}
                      >
                        <AuthThumb fileId={item.id} alt={item.name} isVideo={isVideo} />
                        {selected && (
                          <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-sky-500 text-white">
                            <Check className="h-3 w-3" />
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-800 px-5 py-3">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating || selectedNewIds.size === 0}
                className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {creating ? "Creating..." : `Create Album (${selectedNewIds.size})`}
              </button>
            </div>
          </form>
        </div>
      )}
      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title || ""}
        message={confirmState?.message || ""}
        confirmLabel={confirmState?.confirmLabel || "Confirm"}
        variant="danger"
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />
    </section>
  );
}
