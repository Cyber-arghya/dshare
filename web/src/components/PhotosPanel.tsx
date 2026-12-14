"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Film, Image as ImageIcon, Play, RefreshCw } from "lucide-react";
import { API_BASE, apiFetch, FileItem, getToken } from "@/lib/api";

interface PhotosPanelProps {
  onPreview: (item: FileItem, allMedia: FileItem[]) => void;
}

function PhotoTile({
  item,
  onClick,
}: {
  item: FileItem;
  onClick: () => void;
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
    <button
      type="button"
      onClick={onClick}
      className="group relative aspect-square w-full overflow-hidden rounded-xl border border-slate-800/80 bg-slate-950 focus:outline-none focus:ring-2 focus:ring-sky-500"
    >
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt={item.name}
          loading="lazy"
          className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105"
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-1 p-2 text-slate-500">
          {isVideo ? <Film className="h-7 w-7 text-purple-400" /> : <ImageIcon className="h-7 w-7 text-emerald-400" />}
          <span className="w-full truncate text-[10px]">{item.name}</span>
        </div>
      )}

      {isVideo && (
        <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm">
          <Play className="h-2.5 w-2.5 fill-white" /> Video
        </span>
      )}

      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 to-transparent p-2 opacity-0 transition-opacity group-hover:opacity-100">
        <p className="truncate text-left text-[11px] font-medium text-white">{item.name}</p>
      </div>
    </button>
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

export function PhotosPanel({ onPreview }: PhotosPanelProps) {
  const [items, setItems] = useState<FileItem[]>([]);
  const [filter, setFilter] = useState<"all" | "photos" | "videos">("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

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
      const label = formatDateGroup(item.created_at);
      const list = map.get(label) || [];
      list.push(item);
      map.set(label, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
        Loading Photos &amp; Videos...
      </div>
    );
  }

  return (
    <section className="flex flex-1 flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <ImageIcon className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-slate-100">Photos &amp; Videos</h2>
          <span className="text-xs text-slate-500">({filtered.length})</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
            onClick={() => void loadPhotos()}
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
                    onClick={() => onPreview(item, filtered)}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
