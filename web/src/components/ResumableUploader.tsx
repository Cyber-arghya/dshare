"use client";

import React, { useState } from "react";
import { UploadCloud } from "lucide-react";
import { apiFetch } from "@/lib/api";

interface ResumableUploaderProps {
  currentFolderId: string | null;
  onUploadComplete: () => void;
}

const CHUNK_SIZE = 4 * 1024 * 1024; // 4MB (256KB-aligned for Google Drive resumable API)

async function computeSampleHash(file: File): Promise<string> {
  const slice = file.slice(0, Math.min(file.size, 1024 * 1024));
  const buffer = await slice.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function ResumableUploader({
  currentFolderId,
  onUploadComplete,
}: ResumableUploaderProps) {
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState("");
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";

    setError(null);
    setIsUploading(true);
    setProgress(0);
    setStatusText(`Preparing ${file.name}...`);

    try {
      const mimeType = file.type || "application/octet-stream";
      const fileHash = await computeSampleHash(file);

      const { upload_url } = await apiFetch<{ upload_url: string }>(
        "/files/upload-init",
        {
          method: "POST",
          body: JSON.stringify({
            name: file.name,
            mime_type: mimeType,
            size_bytes: file.size,
            file_hash: fileHash,
            parent_folder_id: currentFolderId,
          }),
        }
      );

      let offset = 0;
      let driveData: { id: string } | null = null;

      while (offset < file.size) {
        const end = Math.min(offset + CHUNK_SIZE, file.size);
        const chunk = file.slice(offset, end);

        setStatusText(`Uploading ${file.name} directly to 5TB Vault...`);

        const res = await fetch(upload_url, {
          method: "PUT",
          headers: {
            "Content-Type": mimeType,
            "Content-Range": `bytes ${offset}-${end - 1}/${file.size}`,
          },
          body: chunk,
        });

        if (res.status === 308) {
          offset = end;
          setProgress(Math.round((offset / file.size) * 100));
          continue;
        }

        if (res.status === 200 || res.status === 201) {
          driveData = (await res.json()) as { id: string };
          offset = file.size;
          setProgress(100);
          break;
        }

        const errText = await res.text();
        throw new Error(`Google Drive upload failed (${res.status}): ${errText}`);
      }

      if (!driveData?.id) {
        throw new Error("Missing Drive file ID after upload");
      }

      setStatusText("Verifying & saving metadata...");
      await apiFetch("/files/upload-complete", {
        method: "POST",
        body: JSON.stringify({
          drive_file_id: driveData.id,
          name: file.name,
          mime_type: mimeType,
          file_hash: fileHash,
          parent_folder_id: currentFolderId,
          is_photo: mimeType.startsWith("image/"),
        }),
      });

      setStatusText("");
      onUploadComplete();
    } catch (err) {
      setError((err as Error).message);
      setStatusText("");
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <label className="flex cursor-pointer items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="rounded-lg bg-sky-500/10 p-2.5 text-sky-400">
            <UploadCloud className="h-5 w-5" />
          </div>
          <div>
            <p className="text-sm font-medium text-slate-100">
              Direct Resumable Upload
            </p>
            <p className="text-xs text-slate-400">
              4MB chunked stream directly to Google 5TB storage
            </p>
          </div>
        </div>
        <span className="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500">
          {isUploading ? "Uploading..." : "Select File"}
        </span>
        <input
          type="file"
          className="sr-only"
          disabled={isUploading}
          onChange={handleFileChange}
        />
      </label>

      {isUploading && (
        <div className="mt-3">
          <div className="mb-1 flex justify-between text-xs text-slate-400">
            <span>{statusText}</span>
            <span>{progress}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
            <div
              className="h-full bg-sky-500 transition-all duration-200"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      {error && (
        <p className="mt-2 text-xs text-rose-400" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
