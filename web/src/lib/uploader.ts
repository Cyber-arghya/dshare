import { apiFetch } from "@/lib/api";

const CHUNK_SIZE = 20 * 1024 * 1024; // 20MB (256KB-aligned for Google Drive)

export interface ResumableUploadState {
  uploadUrl?: string;
  offset?: number;
  fileHash?: string;
}

export function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return true;
  }
  if (err instanceof TypeError) {
    return true;
  }
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes("failed to fetch") ||
    msg.includes("network") ||
    msg.includes("err_internet_disconnected") ||
    msg.includes("load failed")
  );
}

export async function computeSampleHash(file: File): Promise<string> {
  const slice = file.slice(0, Math.min(file.size, 1024 * 1024));
  const buffer = await slice.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function queryDriveResumeOffset(uploadUrl: string, totalSize: number, signal?: AbortSignal): Promise<{ offset: number; driveId?: string } | null> {
  const res = await fetch(uploadUrl, {
    method: "PUT",
    signal,
    headers: {
      "Content-Range": `bytes */${totalSize}`,
    },
  });
  if (res.status === 200 || res.status === 201) {
    const data = (await res.json()) as { id: string };
    return { offset: totalSize, driveId: data.id };
  }
  if (res.status === 308) {
    const range = res.headers.get("Range");
    if (range) {
      const match = /bytes=0-(\d+)/.exec(range);
      if (match) {
        return { offset: Number(match[1]) + 1 };
      }
    }
    return { offset: 0 };
  }
  return null;
}

export async function uploadFileDirect(
  file: File,
  targetFolderId: string | null,
  onProgress?: (percent: number, stage: string) => void,
  signal?: AbortSignal,
  takenAt?: string,
  resumeState?: ResumableUploadState,
  onSessionUpdate?: (state: ResumableUploadState) => void
): Promise<void> {
  const mimeType = file.type || "application/octet-stream";
  onProgress?.(0, "Preparing...");
  const fileHash = resumeState?.fileHash || (await computeSampleHash(file));

  let uploadUrl = resumeState?.uploadUrl;
  let offset = resumeState?.offset ?? 0;
  let driveData: { id: string } | null = null;

  if (uploadUrl) {
    onProgress?.(Math.round((offset / Math.max(1, file.size)) * 100), "Resuming...");
    const probed = await queryDriveResumeOffset(uploadUrl, file.size, signal);
    if (probed) {
      offset = probed.offset;
      if (probed.driveId) {
        driveData = { id: probed.driveId };
      }
    } else {
      uploadUrl = undefined;
      offset = 0;
    }
  }

  if (!uploadUrl) {
    const init = await apiFetch<{ upload_url: string }>("/files/upload-init", {
      method: "POST",
      body: JSON.stringify({
        name: file.name,
        mime_type: mimeType,
        size_bytes: file.size,
        file_hash: fileHash,
        parent_folder_id: targetFolderId,
      }),
    });
    uploadUrl = init.upload_url;
    offset = 0;
  }

  onSessionUpdate?.({ uploadUrl, offset, fileHash });

  while (offset < file.size && !driveData) {
    const end = Math.min(offset + CHUNK_SIZE, file.size);
    const chunk = file.slice(offset, end);

    onProgress?.(Math.round((offset / file.size) * 100), "Uploading...");

    const res = await fetch(uploadUrl, {
      method: "PUT",
      signal,
      headers: {
        "Content-Type": mimeType,
        "Content-Range": `bytes ${offset}-${end - 1}/${file.size}`,
      },
      body: chunk,
    });

    if (res.status === 308) {
      offset = end;
      onSessionUpdate?.({ uploadUrl, offset, fileHash });
      onProgress?.(Math.round((offset / file.size) * 100), "Uploading...");
      continue;
    }

    if (res.status === 200 || res.status === 201) {
      driveData = (await res.json()) as { id: string };
      offset = file.size;
      onSessionUpdate?.({ uploadUrl, offset, fileHash });
      onProgress?.(100, "Verifying...");
      break;
    }

    const errText = await res.text();
    throw new Error(`Google Drive upload failed (${res.status}): ${errText}`);
  }

  if (!driveData?.id) {
    throw new Error("Missing Drive file ID after upload");
  }

  const resolvedTakenAt =
    takenAt || (file.lastModified ? new Date(file.lastModified).toISOString() : undefined);

  await apiFetch("/files/upload-complete", {
    method: "POST",
    body: JSON.stringify({
      drive_file_id: driveData.id,
      name: file.name,
      mime_type: mimeType,
      file_hash: fileHash,
      parent_folder_id: targetFolderId,
      is_photo: mimeType.startsWith("image/") || mimeType.startsWith("video/"),
      taken_at: resolvedTakenAt,
    }),
  });
}
