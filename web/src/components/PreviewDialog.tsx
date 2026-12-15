"use client";

import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Copy, Download, Share2, X } from "lucide-react";
import { API_BASE, apiFetch, FileItem, formatBytes } from "@/lib/api";

const PREVIEW_BLOB_CACHE = new Map<string, string>();
const MAX_CACHE_SIZE = 30;

export function clearPreviewCache(): number {
  const count = PREVIEW_BLOB_CACHE.size;
  for (const url of PREVIEW_BLOB_CACHE.values()) {
    if (url.startsWith("blob:")) URL.revokeObjectURL(url);
  }
  PREVIEW_BLOB_CACHE.clear();
  return count;
}

async function fetchCachedImageUrl(fileId: string, streamUrl: string): Promise<string> {
  const cached = PREVIEW_BLOB_CACHE.get(fileId);
  if (cached) return cached;
  const res = await fetch(streamUrl);
  if (!res.ok) return streamUrl;
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  if (PREVIEW_BLOB_CACHE.size >= MAX_CACHE_SIZE) {
    const oldest = PREVIEW_BLOB_CACHE.keys().next().value;
    if (oldest) {
      const oldUrl = PREVIEW_BLOB_CACHE.get(oldest);
      if (oldUrl?.startsWith("blob:")) URL.revokeObjectURL(oldUrl);
      PREVIEW_BLOB_CACHE.delete(oldest);
    }
  }
  PREVIEW_BLOB_CACHE.set(fileId, objUrl);
  return objUrl;
}

interface PreviewDialogProps {
  file: FileItem | null;
  siblings: FileItem[];
  onSelectFile: (file: FileItem) => void;
  onDownload: (file: FileItem) => Promise<void>;
  onShare: (file: FileItem) => void;
  onClose: () => void;
}

function isTextFile(item: FileItem): boolean {
  const m = item.mime_type.toLowerCase();
  const n = item.name.toLowerCase();
  return (
    m.startsWith("text/") ||
    m.includes("json") ||
    n.endsWith(".md") ||
    n.endsWith(".txt") ||
    n.endsWith(".log") ||
    n.endsWith(".csv") ||
    n.endsWith(".json") ||
    n.endsWith(".yml") ||
    n.endsWith(".yaml")
  );
}

export function PreviewDialog({
  file,
  siblings,
  onSelectFile,
  onDownload,
  onShare,
  onClose,
}: PreviewDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const touchStartX = useRef<number | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [textContent, setTextContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const previewableSiblings = siblings.filter((s) => !s.is_folder);
  const currentIdx = file
    ? previewableSiblings.findIndex((s) => s.id === file.id)
    : -1;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (file) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [file]);

  useEffect(() => {
    if (!file) {
      setMediaUrl(null);
      setTextContent(null);
      return;
    }

    let cancelled = false;
    const isImg = file.mime_type.toLowerCase().startsWith("image/");
    const cachedBlob = isImg ? PREVIEW_BLOB_CACHE.get(file.id) : undefined;
    if (cachedBlob) {
      setMediaUrl(cachedBlob);
      setLoading(false);
    } else {
      setLoading(true);
      setMediaUrl(null);
    }
    setError(null);
    setTextContent(null);
    setCopied(false);

    apiFetch<{ token: string }>(`/files/${file.id}/media-token`, {
      method: "POST",
    })
      .then(async ({ token }) => {
        if (cancelled) return;
        const url = `${API_BASE}/files/${file.id}/stream?token=${encodeURIComponent(token)}`;
        if (isImg) {
          const resolved = await fetchCachedImageUrl(file.id, url);
          if (!cancelled) setMediaUrl(resolved);
        } else {
          setMediaUrl(url);
        }

        if (isTextFile(file) && file.size_bytes <= 2 * 1024 * 1024) {
          const res = await fetch(url);
          if (res.ok && !cancelled) {
            setTextContent(await res.text());
          }
        }

        // Preload adjacent image neighbors for instant swipe/next
        for (const offset of [-1, 1]) {
          const neighbor = previewableSiblings[currentIdx + offset];
          if (
            neighbor &&
            neighbor.mime_type.toLowerCase().startsWith("image/") &&
            !PREVIEW_BLOB_CACHE.has(neighbor.id)
          ) {
            void apiFetch<{ token: string }>(`/files/${neighbor.id}/media-token`, {
              method: "POST",
            })
              .then((nTok) =>
                fetchCachedImageUrl(
                  neighbor.id,
                  `${API_BASE}/files/${neighbor.id}/stream?token=${encodeURIComponent(nTok.token)}`
                )
              )
              .catch(() => {});
          }
        }
      })
      .catch((err) => {
        if (!cancelled) setError((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [file]);

  useEffect(() => {
    if (!file) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft" && currentIdx > 0) {
        onSelectFile(previewableSiblings[currentIdx - 1]);
      } else if (
        e.key === "ArrowRight" &&
        currentIdx >= 0 &&
        currentIdx < previewableSiblings.length - 1
      ) {
        onSelectFile(previewableSiblings[currentIdx + 1]);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [file, currentIdx, previewableSiblings, onSelectFile]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDialogElement>) => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const rect = dialog.getBoundingClientRect();
    const outside =
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom;
    if (outside) onClose();
  };

  const mime = file?.mime_type.toLowerCase() || "";
  const isImage = mime.startsWith("image/");
  const isVideo = mime.startsWith("video/");
  const isAudio = mime.startsWith("audio/");
  const isPDF = mime === "application/pdf" || file?.name.toLowerCase().endsWith(".pdf");

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="preview-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onPointerDown={handlePointerDown}
      onTouchStart={(e) => {
        touchStartX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchStartX.current === null) return;
        const dx = (e.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
        touchStartX.current = null;
        if (dx > 60 && currentIdx > 0) {
          onSelectFile(previewableSiblings[currentIdx - 1]);
        } else if (
          dx < -60 &&
          currentIdx >= 0 &&
          currentIdx < previewableSiblings.length - 1
        ) {
          onSelectFile(previewableSiblings[currentIdx + 1]);
        }
      }}
      className="m-auto hidden open:flex h-[90vh] w-[95vw] max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-950 p-0 text-slate-100 shadow-2xl"
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-900 px-4 py-3">
        <div className="min-w-0">
          <h1 id="preview-dialog-title" className="truncate text-sm font-semibold">
            {file?.name}
          </h1>
          {file && (
            <p className="text-[11px] text-slate-400">
              {formatBytes(file.size_bytes)} · {file.mime_type}
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {currentIdx > 0 && (
            <button
              type="button"
              onClick={() => onSelectFile(previewableSiblings[currentIdx - 1])}
              className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
              title="Previous"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
          )}
          {currentIdx >= 0 && currentIdx < previewableSiblings.length - 1 && (
            <button
              type="button"
              onClick={() => onSelectFile(previewableSiblings[currentIdx + 1])}
              className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
              title="Next"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          )}
          {file && (
            <>
              <button
                type="button"
                onClick={() => {
                  void (async () => {
                    try {
                      if (isImage && mediaUrl && typeof ClipboardItem !== "undefined") {
                        const res = await fetch(mediaUrl);
                        const blob = await res.blob();
                        await navigator.clipboard.write([
                          new ClipboardItem({ [blob.type || "image/png"]: blob }),
                        ]);
                      } else if (mediaUrl) {
                        await navigator.clipboard.writeText(mediaUrl);
                      }
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1800);
                    } catch {
                      if (mediaUrl) {
                        await navigator.clipboard.writeText(mediaUrl);
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1800);
                      }
                    }
                  })();
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                title="Copy Image or Link"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{copied ? "Copied!" : "Copy"}</span>
              </button>
              <button
                type="button"
                onClick={() => void onDownload(file)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Download</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = file;
                  onClose();
                  onShare(target);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-sky-500"
              >
                <Share2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Share</span>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close preview"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Preview Body */}
      <div className="flex flex-1 items-center justify-center overflow-auto p-4">
        {loading ? (
          <p className="text-sm text-slate-400">Loading preview...</p>
        ) : error ? (
          <p className="text-sm text-rose-400">{error}</p>
        ) : !mediaUrl || !file ? null : isImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={mediaUrl}
            alt={file.name}
            className="max-h-full max-w-full rounded-lg object-contain"
          />
        ) : isVideo ? (
          <video
            src={mediaUrl}
            controls
            autoPlay
            playsInline
            className="max-h-full max-w-full rounded-lg bg-black"
          />
        ) : isAudio ? (
          <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center">
            <p className="mb-4 truncate text-sm font-medium text-slate-200">{file.name}</p>
            <audio src={mediaUrl} controls autoPlay className="w-full" />
          </div>
        ) : isPDF ? (
          <iframe
            src={mediaUrl}
            title={file.name}
            className="h-full w-full rounded-lg border border-slate-800 bg-white"
          />
        ) : textContent !== null ? (
          <pre className="h-full w-full overflow-auto rounded-xl border border-slate-800 bg-slate-900 p-4 font-mono text-xs text-slate-200 whitespace-pre-wrap">
            {textContent}
          </pre>
        ) : (
          <div className="text-center">
            <p className="text-sm text-slate-300">
              Inline preview is not available for this file type.
            </p>
            <button
              type="button"
              onClick={() => void onDownload(file)}
              className="mt-3 inline-flex items-center gap-2 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
            >
              <Download className="h-4 w-4" /> Download File
            </button>
          </div>
        )}
      </div>
    </dialog>
  );
}
