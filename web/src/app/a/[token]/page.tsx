"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Download, Image as ImageIcon, Lock, Play, X } from "lucide-react";
import { API_BASE, ensureApiBase, formatBytes } from "@/lib/api";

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

export default function SharedAlbumPage() {
  const params = useParams<{ token: string }>();
  const token = params?.token;

  const [album, setAlbum] = useState<AlbumResponse | null>(null);
  const [password, setPassword] = useState("");
  const [activeFile, setActiveFile] = useState<AlbumFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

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
          className="w-full max-w-sm space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl"
        >
          <div className="flex items-center gap-2.5">
            <Lock className="h-5 w-5 text-amber-400" />
            <h1 className="text-base font-semibold text-slate-100">{album.title}</h1>
          </div>
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter album password"
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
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

  return (
    <main className="min-h-screen w-full space-y-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <ImageIcon className="h-5 w-5 text-sky-400" />
          <div>
            <h1 className="text-base font-bold text-slate-100">{album.title}</h1>
            <p className="text-xs text-slate-400">{album.files.length} items</p>
          </div>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
        {album.files.map((f) => {
          const isVideo = f.mime_type.toLowerCase().startsWith("video/");
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setActiveFile(f)}
              className="group relative aspect-square overflow-hidden rounded-xl border border-slate-800 bg-slate-950"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={fileUrl(f.id, true)}
                alt={f.name}
                loading="lazy"
                className="h-full w-full object-cover transition-transform group-hover:scale-105"
              />
              {isVideo && (
                <span className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10px] text-white">
                  <Play className="h-2.5 w-2.5 fill-white" /> Video
                </span>
              )}
            </button>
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
