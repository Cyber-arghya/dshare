export interface ZipEntryInfo {
  name: string;
  baseName: string;
  mimeType: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  metadataEntry?: ZipEntryInfo;
}

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".dng": "image/x-adobe-dng",
  ".raw": "image/x-raw",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
  ".webm": "video/webm",
  ".m4v": "video/x-m4v",
};

export function guessMediaMime(filename: string): string | null {
  const lower = filename.toLowerCase();
  for (const [ext, mime] of Object.entries(MIME_BY_EXT)) {
    if (lower.endsWith(ext)) return mime;
  }
  return null;
}

function readUint64(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 4294967296 + lo;
}

/**
 * Parses only the Central Directory at the end of a standard or ZIP64 archive
 * using File.slice(), so even 16GB+ Google Takeout ZIPs use minimal memory.
 */
export async function listTakeoutZipEntries(
  zipFile: File,
  skipJson = true,
  mediaOnly = true
): Promise<ZipEntryInfo[]> {
  const tailSize = Math.min(zipFile.size, 65558);
  const tailStart = zipFile.size - tailSize;
  const tailBuf = await zipFile.slice(tailStart, zipFile.size).arrayBuffer();
  const tailView = new DataView(tailBuf);

  let eocdOffset = -1;
  for (let i = tailBuf.byteLength - 22; i >= 0; i--) {
    if (tailView.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid ZIP archive: End of Central Directory not found");
  }

  let cdSize = tailView.getUint32(eocdOffset + 12, true);
  let cdOffset = tailView.getUint32(eocdOffset + 16, true);

  // Check for ZIP64 End of Central Directory Locator (20 bytes before EOCD)
  if (eocdOffset >= 20 && tailView.getUint32(eocdOffset - 20, true) === 0x07064b50) {
    const zip64EocdOffset = readUint64(tailView, eocdOffset - 12);
    const z64Buf = await zipFile.slice(zip64EocdOffset, zip64EocdOffset + 56).arrayBuffer();
    const z64View = new DataView(z64Buf);
    if (z64View.getUint32(0, true) === 0x06064b50) {
      cdSize = readUint64(z64View, 40);
      cdOffset = readUint64(z64View, 48);
    }
  }

  const cdBuf = await zipFile.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdView = new DataView(cdBuf);
  const decoder = new TextDecoder("utf-8");

  const mediaEntries: ZipEntryInfo[] = [];
  const jsonByPath = new Map<string, ZipEntryInfo>();
  let pos = 0;

  while (pos + 46 <= cdBuf.byteLength) {
    if (cdView.getUint32(pos, true) !== 0x02014b50) break;

    const method = cdView.getUint16(pos + 10, true);
    let compSize = cdView.getUint32(pos + 20, true);
    let uncompSize = cdView.getUint32(pos + 24, true);
    const nameLen = cdView.getUint16(pos + 28, true);
    const extraLen = cdView.getUint16(pos + 30, true);
    const commentLen = cdView.getUint16(pos + 32, true);
    let localOffset = cdView.getUint32(pos + 42, true);

    const nameBytes = new Uint8Array(cdBuf, pos + 46, nameLen);
    const name = decoder.decode(nameBytes);

    if (
      extraLen > 0 &&
      (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff)
    ) {
      let exPos = pos + 46 + nameLen;
      const exEnd = exPos + extraLen;
      while (exPos + 4 <= exEnd) {
        const headerId = cdView.getUint16(exPos, true);
        const dataSize = cdView.getUint16(exPos + 2, true);
        if (headerId === 0x0001) {
          let fieldPos = exPos + 4;
          if (uncompSize === 0xffffffff && fieldPos + 8 <= exPos + 4 + dataSize) {
            uncompSize = readUint64(cdView, fieldPos);
            fieldPos += 8;
          }
          if (compSize === 0xffffffff && fieldPos + 8 <= exPos + 4 + dataSize) {
            compSize = readUint64(cdView, fieldPos);
            fieldPos += 8;
          }
          if (localOffset === 0xffffffff && fieldPos + 8 <= exPos + 4 + dataSize) {
            localOffset = readUint64(cdView, fieldPos);
          }
          break;
        }
        exPos += 4 + dataSize;
      }
    }

    pos += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/") || uncompSize === 0) continue;
    const lower = name.toLowerCase();
    const parts = name.split("/");
    const baseName = parts[parts.length - 1] || name;

    if (lower.endsWith(".json")) {
      jsonByPath.set(lower, {
        name,
        baseName,
        mimeType: "application/json",
        compressionMethod: method,
        compressedSize: compSize,
        uncompressedSize: uncompSize,
        localHeaderOffset: localOffset,
      });
      continue;
    }
    if (skipJson && lower.endsWith(".html")) continue;

    const mediaMime = guessMediaMime(name);
    if (mediaOnly && !mediaMime) continue;

    mediaEntries.push({
      name,
      baseName,
      mimeType: mediaMime || "application/octet-stream",
      compressionMethod: method,
      compressedSize: compSize,
      uncompressedSize: uncompSize,
      localHeaderOffset: localOffset,
    });
  }

  for (const m of mediaEntries) {
    const lower = m.name.toLowerCase();
    m.metadataEntry =
      jsonByPath.get(`${lower}.json`) ||
      jsonByPath.get(`${lower}.supplemental-metadata.json`);
  }

  return mediaEntries;
}

/**
 * Reads a Takeout sidecar .json entry and extracts photoTakenTime as ISO string.
 */
export async function extractTakeoutTakenAt(
  zipFile: File,
  entry: ZipEntryInfo
): Promise<string | undefined> {
  if (!entry.metadataEntry) return undefined;
  try {
    const jsonFile = await extractZipEntryFile(zipFile, entry.metadataEntry);
    const parsed = JSON.parse(await jsonFile.text()) as {
      photoTakenTime?: { timestamp?: string };
      creationTime?: { timestamp?: string };
    };
    const ts = Number(parsed.photoTakenTime?.timestamp || parsed.creationTime?.timestamp);
    if (Number.isFinite(ts) && ts > 0) {
      return new Date(ts * 1000).toISOString();
    }
  } catch {
    // Ignore malformed JSON sidecar
  }
  return undefined;
}

/**
 * Extracts a single entry from the ZIP file without reading the rest of the archive.
 */
export async function extractZipEntryFile(zipFile: File, entry: ZipEntryInfo): Promise<File> {
  const lhBuf = await zipFile
    .slice(entry.localHeaderOffset, entry.localHeaderOffset + 30)
    .arrayBuffer();
  const lhView = new DataView(lhBuf);
  if (lhView.getUint32(0, true) !== 0x04034b50) {
    throw new Error(`Invalid local header for ${entry.baseName}`);
  }
  const nameLen = lhView.getUint16(26, true);
  const extraLen = lhView.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
  const compressedBlob = zipFile.slice(dataStart, dataStart + entry.compressedSize);

  if (entry.compressionMethod === 0) {
    return new File([compressedBlob], entry.baseName, { type: entry.mimeType });
  }
  if (entry.compressionMethod === 8) {
    const decompressedStream = compressedBlob
      .stream()
      .pipeThrough(new DecompressionStream("deflate-raw"));
    const blob = await new Response(decompressedStream).blob();
    return new File([blob], entry.baseName, { type: entry.mimeType });
  }
  throw new Error(`Unsupported ZIP compression method (${entry.compressionMethod})`);
}
