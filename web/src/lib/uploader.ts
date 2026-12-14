import { apiFetch } from "@/lib/api";

const CHUNK_SIZE = 4 * 1024 * 1024; // 4MB (256KB-aligned for Google Drive)

async function computeSampleHash(file: File): Promise<string> {
  const slice = file.slice(0, Math.min(file.size, 1024 * 1024));
  const buffer = await slice.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function uploadFileDirect(
  file: File,
  targetFolderId: string | null,
  onProgress?: (percent: number, stage: string) => void,
  signal?: AbortSignal,
  takenAt?: string
): Promise<void> {
  const mimeType = file.type || "application/octet-stream";
  onProgress?.(0, "Preparing...");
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
        parent_folder_id: targetFolderId,
      }),
    }
  );

  let offset = 0;
  let driveData: { id: string } | null = null;

  while (offset < file.size) {
    const end = Math.min(offset + CHUNK_SIZE, file.size);
    const chunk = file.slice(offset, end);

    onProgress?.(Math.round((offset / file.size) * 100), "Uploading...");

    const res = await fetch(upload_url, {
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
      onProgress?.(Math.round((offset / file.size) * 100), "Uploading...");
      continue;
    }

    if (res.status === 200 || res.status === 201) {
      driveData = (await res.json()) as { id: string };
      offset = file.size;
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
