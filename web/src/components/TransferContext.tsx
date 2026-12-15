"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { API_BASE, apiFetch, getToken } from "@/lib/api";
import {
  computeSampleHash,
  isNetworkError,
  ResumableUploadState,
  uploadFileDirect,
} from "@/lib/uploader";
import {
  extractTakeoutTakenAt,
  extractZipEntryFile,
  listTakeoutZipEntries,
  ZipEntryInfo,
} from "@/lib/takeoutZip";

export type UploadTaskStatus =
  | "queued"
  | "running"
  | "paused"
  | "paused_network"
  | "completed"
  | "failed";

export interface GlobalUploadTask {
  id: string;
  name: string;
  targetFolderId: string | null;
  targetName: string;
  file: File;
  progress: number;
  stage: string;
  status: UploadTaskStatus;
  error?: string;
  resumeState?: ResumableUploadState;
}

export type TakeoutZipStatus =
  | "scanning"
  | "running"
  | "paused"
  | "paused_network"
  | "completed"
  | "stopped"
  | "error";

export interface TakeoutZipState {
  zipName: string;
  total: number;
  done: number;
  skipped: number;
  currentFile: string;
  currentFileProgress: number;
  status: TakeoutZipStatus;
  error?: string;
}

export interface MigrationJob {
  id: string;
  source_email: string;
  status: "pending" | "running" | "paused" | "paused_rate_limit" | "completed" | "failed";
  total_files: number;
  copied_files: number;
  total_bytes: number;
  copied_bytes: number;
  error_message?: string;
  created_at: string;
}

interface TakeoutInternalSession {
  zipFile: File;
  entries: ZipEntryInfo[];
  targetFolderId: string | null;
  currentIndex: number;
  skipped: number;
  resumeState?: ResumableUploadState;
}

interface TransferContextValue {
  uploads: GlobalUploadTask[];
  enqueueUploads: (
    files: FileList | File[],
    targetFolderId: string | null,
    targetName: string
  ) => void;
  pauseUpload: (id: string) => void;
  resumeUpload: (id: string) => void;
  removeUpload: (id: string) => void;
  clearCompletedUploads: () => void;

  zipState: TakeoutZipState | null;
  startTakeoutZip: (zipFile: File) => void;
  pauseTakeoutZip: () => void;
  resumeTakeoutZip: () => void;
  stopTakeoutZip: () => void;
  dismissTakeoutZip: () => void;

  activeJob: MigrationJob | null;
  jobs: MigrationJob[];
  loadJobs: () => Promise<void>;
  trackMigrationJob: (job: MigrationJob) => void;
  pauseMigrationJob: (jobId: string) => Promise<void>;
  resumeMigrationJob: (jobId: string) => Promise<void>;
  stopMigrationJob: (jobId: string) => Promise<void>;
  deleteMigrationJob: (jobId: string) => Promise<void>;
  dismissActiveJob: () => void;
}

const TransferContext = createContext<TransferContextValue | null>(null);

export function useTransfers(): TransferContextValue {
  const ctx = useContext(TransferContext);
  if (!ctx) {
    throw new Error("useTransfers must be used inside TransferProvider");
  }
  return ctx;
}

export function TransferProvider({
  children,
  onVaultChanged,
}: {
  children: React.ReactNode;
  onVaultChanged?: () => void;
}) {
  const [uploads, setUploads] = useState<GlobalUploadTask[]>([]);
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const uploadAbortReasonRef = useRef<Map<string, "pause" | "remove">>(new Map());
  const activeUploadIdsRef = useRef<Set<string>>(new Set());
  const MAX_CONCURRENT_UPLOADS = 3;
  const uploadsRef = useRef<GlobalUploadTask[]>([]);
  uploadsRef.current = uploads;

  const [zipState, setZipState] = useState<TakeoutZipState | null>(null);
  const zipSessionRef = useRef<TakeoutInternalSession | null>(null);
  const zipAbortRef = useRef<AbortController | null>(null);
  const zipAbortReasonRef = useRef<"pause" | "stop" | null>(null);

  const [activeJob, setActiveJob] = useState<MigrationJob | null>(null);
  const [jobs, setJobs] = useState<MigrationJob[]>([]);

  const onVaultChangedRef = useRef(onVaultChanged);
  onVaultChangedRef.current = onVaultChanged;

  const notifyVaultChanged = useCallback(() => {
    onVaultChangedRef.current?.();
  }, []);

  // --- Normal Resumable Uploads (3x Parallel Workers) ---
  const processNextUpload = useCallback(async () => {
    const runWorker = async () => {
      while (true) {
        const nextTask = uploadsRef.current.find(
          (t) => t.status === "queued" && !activeUploadIdsRef.current.has(t.id)
        );
        if (!nextTask) break;

        activeUploadIdsRef.current.add(nextTask.id);
        const controller = new AbortController();
        uploadControllersRef.current.set(nextTask.id, controller);
        uploadAbortReasonRef.current.delete(nextTask.id);

        setUploads((prev) =>
          prev.map((t) =>
            t.id === nextTask.id ? { ...t, status: "running", stage: "Uploading...", error: undefined } : t
          )
        );

        try {
          await uploadFileDirect(
            nextTask.file,
            nextTask.targetFolderId,
            (progress, stage) => {
              setUploads((prev) =>
                prev.map((t) => (t.id === nextTask.id ? { ...t, progress, stage } : t))
              );
            },
            controller.signal,
            undefined,
            nextTask.resumeState,
            (session) => {
              setUploads((prev) =>
                prev.map((t) => (t.id === nextTask.id ? { ...t, resumeState: session } : t))
              );
            }
          );

          setUploads((prev) =>
            prev.map((t) =>
              t.id === nextTask.id
                ? { ...t, status: "completed", progress: 100, stage: "Completed" }
                : t
            )
          );
          notifyVaultChanged();
        } catch (err) {
          const reason = uploadAbortReasonRef.current.get(nextTask.id);
          if ((err as Error).name === "AbortError") {
            if (reason === "remove") {
              setUploads((prev) => prev.filter((t) => t.id !== nextTask.id));
            } else {
              setUploads((prev) =>
                prev.map((t) =>
                  t.id === nextTask.id ? { ...t, status: "paused", stage: "Paused" } : t
                )
              );
            }
          } else if (isNetworkError(err)) {
            setUploads((prev) =>
              prev.map((t) =>
                t.id === nextTask.id
                  ? {
                      ...t,
                      status: "paused_network",
                      stage: "Paused (Network offline)",
                      error: "Waiting for network...",
                    }
                  : t
              )
            );
          } else {
            setUploads((prev) =>
              prev.map((t) =>
                t.id === nextTask.id
                  ? { ...t, status: "failed", stage: "Failed", error: (err as Error).message }
                  : t
              )
            );
          }
        } finally {
          activeUploadIdsRef.current.delete(nextTask.id);
          uploadControllersRef.current.delete(nextTask.id);
          uploadAbortReasonRef.current.delete(nextTask.id);
        }
      }
    };

    const needed = Math.max(0, MAX_CONCURRENT_UPLOADS - activeUploadIdsRef.current.size);
    if (needed === 0) return;
    await Promise.all(Array.from({ length: needed }, () => runWorker()));
  }, [notifyVaultChanged]);

  const enqueueUploads = useCallback(
    (files: FileList | File[], targetFolderId: string | null, targetName: string) => {
      const arr = Array.from(files);
      if (arr.length === 0) return;
      const newTasks: GlobalUploadTask[] = arr.map((file) => ({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        name: file.name,
        targetFolderId,
        targetName,
        file,
        progress: 0,
        stage: "Queued",
        status: "queued",
      }));
      setUploads((prev) => [...prev, ...newTasks]);
      setTimeout(() => {
        void processNextUpload();
      }, 0);
    },
    [processNextUpload]
  );

  const pauseUpload = useCallback((id: string) => {
    const controller = uploadControllersRef.current.get(id);
    if (controller) {
      uploadAbortReasonRef.current.set(id, "pause");
      controller.abort();
      return;
    }
    setUploads((prev) =>
      prev.map((t) => (t.id === id && t.status === "queued" ? { ...t, status: "paused", stage: "Paused" } : t))
    );
  }, []);

  const resumeUpload = useCallback(
    (id: string) => {
      setUploads((prev) =>
        prev.map((t) =>
          t.id === id && (t.status === "paused" || t.status === "paused_network" || t.status === "failed")
            ? { ...t, status: "queued", stage: "Resuming...", error: undefined }
            : t
        )
      );
      setTimeout(() => {
        void processNextUpload();
      }, 0);
    },
    [processNextUpload]
  );

  const removeUpload = useCallback((id: string) => {
    const controller = uploadControllersRef.current.get(id);
    if (controller) {
      uploadAbortReasonRef.current.set(id, "remove");
      controller.abort();
      return;
    }
    setUploads((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const clearCompletedUploads = useCallback(() => {
    setUploads((prev) => prev.filter((t) => t.status !== "completed" && t.status !== "failed"));
  }, []);

  // --- Takeout ZIP Background Runner ---
  const runTakeoutLoop = useCallback(async () => {
    const session = zipSessionRef.current;
    if (!session) return;

    const controller = new AbortController();
    zipAbortRef.current = controller;
    zipAbortReasonRef.current = null;

    setZipState((prev) =>
      prev
        ? {
            ...prev,
            status: "running",
            error: undefined,
            currentFile: session.entries[session.currentIndex]?.baseName || "",
          }
        : null
    );

    try {
      for (let i = session.currentIndex; i < session.entries.length; i++) {
        session.currentIndex = i;
        const entry = session.entries[i];

        if (controller.signal.aborted) {
          return;
        }

        setZipState((prev) =>
          prev
            ? {
                ...prev,
                currentFile: entry.baseName,
                currentFileProgress: 0,
                done: i,
                skipped: session.skipped,
              }
            : null
        );

        const [extracted, takenAt] = await Promise.all([
          extractZipEntryFile(session.zipFile, entry),
          extractTakeoutTakenAt(session.zipFile, entry),
        ]);

        // Fast hash deduplication so resumed or re-imported Takeout ZIPs skip already-uploaded files
        const fileHash = session.resumeState?.fileHash || (await computeSampleHash(extracted));
        if (!session.resumeState?.uploadUrl) {
          try {
            const check = await apiFetch<{ exists: boolean }>(`/files/check-hash/${fileHash}`);
            if (check.exists) {
              session.skipped += 1;
              session.resumeState = undefined;
              setZipState((prev) =>
                prev
                  ? { ...prev, done: i + 1, skipped: session.skipped, currentFileProgress: 100 }
                  : null
              );
              continue;
            }
          } catch {
            // Proceed with upload if hash check fails
          }
        }

        await uploadFileDirect(
          extracted,
          session.targetFolderId,
          (percent) => {
            setZipState((prev) => (prev ? { ...prev, currentFileProgress: percent } : null));
          },
          controller.signal,
          takenAt,
          session.resumeState,
          (nextSession) => {
            session.resumeState = nextSession;
          }
        );

        session.resumeState = undefined;
        setZipState((prev) =>
          prev ? { ...prev, done: i + 1, currentFileProgress: 100 } : null
        );
      }

      setZipState((prev) =>
        prev
          ? {
              ...prev,
              done: session.entries.length,
              skipped: session.skipped,
              status: "completed",
              currentFile: "",
              currentFileProgress: 100,
            }
          : null
      );
      zipSessionRef.current = null;
      notifyVaultChanged();
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        const reason = zipAbortReasonRef.current;
        if (reason === "pause") {
          setZipState((prev) => (prev ? { ...prev, status: "paused" } : null));
        } else {
          setZipState((prev) => (prev ? { ...prev, status: "stopped" } : null));
          zipSessionRef.current = null;
        }
        return;
      }
      if (isNetworkError(err)) {
        setZipState((prev) =>
          prev
            ? {
                ...prev,
                status: "paused_network",
                error: "Network disconnected — will auto-resume when online.",
              }
            : null
        );
        return;
      }
      setZipState((prev) =>
        prev
          ? {
              ...prev,
              status: "error",
              error: (err as Error).message,
            }
          : null
      );
    } finally {
      zipAbortRef.current = null;
    }
  }, [notifyVaultChanged]);

  const startTakeoutZip = useCallback(
    async (zipFile: File) => {
      if (zipAbortRef.current) {
        zipAbortReasonRef.current = "stop";
        zipAbortRef.current.abort();
      }
      zipSessionRef.current = null;

      setZipState({
        zipName: zipFile.name,
        total: 0,
        done: 0,
        skipped: 0,
        currentFile: "Reading ZIP index...",
        currentFileProgress: 0,
        status: "scanning",
      });

      try {
        const entries = await listTakeoutZipEntries(zipFile, true, true);
        if (entries.length === 0) {
          setZipState({
            zipName: zipFile.name,
            total: 0,
            done: 0,
            skipped: 0,
            currentFile: "",
            currentFileProgress: 0,
            status: "error",
            error: "No photos or videos found inside this ZIP archive.",
          });
          return;
        }

        let targetFolderId: string | null = null;
        try {
          const rootList = await apiFetch<{
            files: { id: string; name: string; is_folder: boolean }[];
          }>("/files");
          const existing = rootList.files.find(
            (f) => f.is_folder && f.name.toLowerCase() === "google photos"
          );
          if (existing) {
            targetFolderId = existing.id;
          } else {
            const created = await apiFetch<{ id: string }>("/files/folders", {
              method: "POST",
              body: JSON.stringify({ name: "Google Photos", parent_folder_id: null }),
            });
            targetFolderId = created.id;
          }
        } catch {
          targetFolderId = null;
        }

        zipSessionRef.current = {
          zipFile,
          entries,
          targetFolderId,
          currentIndex: 0,
          skipped: 0,
        };

        setZipState({
          zipName: zipFile.name,
          total: entries.length,
          done: 0,
          skipped: 0,
          currentFile: entries[0].baseName,
          currentFileProgress: 0,
          status: "running",
        });

        await runTakeoutLoop();
      } catch (err) {
        setZipState({
          zipName: zipFile.name,
          total: 0,
          done: 0,
          skipped: 0,
          currentFile: "",
          currentFileProgress: 0,
          status: "error",
          error: (err as Error).message,
        });
      }
    },
    [runTakeoutLoop]
  );

  const pauseTakeoutZip = useCallback(() => {
    if (zipAbortRef.current) {
      zipAbortReasonRef.current = "pause";
      zipAbortRef.current.abort();
    }
  }, []);

  const resumeTakeoutZip = useCallback(() => {
    if (!zipSessionRef.current) return;
    void runTakeoutLoop();
  }, [runTakeoutLoop]);

  const stopTakeoutZip = useCallback(() => {
    if (zipAbortRef.current) {
      zipAbortReasonRef.current = "stop";
      zipAbortRef.current.abort();
      return;
    }
    zipSessionRef.current = null;
    setZipState((prev) => (prev ? { ...prev, status: "stopped" } : null));
  }, []);

  const dismissTakeoutZip = useCallback(() => {
    if (zipAbortRef.current) {
      zipAbortReasonRef.current = "stop";
      zipAbortRef.current.abort();
    }
    zipSessionRef.current = null;
    setZipState(null);
  }, []);

  // Auto-resume network-paused uploads and Takeout ZIP when internet returns
  useEffect(() => {
    const handleOnline = () => {
      const hasNetPausedUpload = uploadsRef.current.some((t) => t.status === "paused_network");
      if (hasNetPausedUpload) {
        setUploads((prev) =>
          prev.map((t) =>
            t.status === "paused_network"
              ? { ...t, status: "queued", stage: "Reconnecting...", error: undefined }
              : t
          )
        );
        setTimeout(() => {
          void processNextUpload();
        }, 500);
      }

      if (zipSessionRef.current) {
        setZipState((prev) => {
          if (prev?.status === "paused_network") {
            setTimeout(() => {
              void runTakeoutLoop();
            }, 500);
          }
          return prev;
        });
      }
    };

    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [processNextUpload, runTakeoutLoop]);

  // --- Server-to-Server Migration Job Tracking ---
  const loadJobs = useCallback(async () => {
    try {
      const data = await apiFetch<{ jobs: MigrationJob[] }>("/migrate/jobs");
      setJobs(data.jobs || []);
    } catch {
      // Ignore if logged out
    }
  }, []);

  const streamJobProgress = useCallback(
    async (jobId: string) => {
      const token = getToken();
      if (!token) return;

      try {
        const res = await fetch(`${API_BASE}/migrate/status/${jobId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.body) return;

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n\n");
          buffer = lines.pop() || "";

          for (const block of lines) {
            const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
            if (!dataLine) continue;
            try {
              const parsed = JSON.parse(dataLine.slice(6)) as MigrationJob;
              setActiveJob(parsed);
              if (
                parsed.status === "completed" ||
                parsed.status === "failed" ||
                parsed.status === "paused" ||
                parsed.status === "paused_rate_limit"
              ) {
                void loadJobs();
                if (parsed.status === "completed") {
                  notifyVaultChanged();
                }
              }
            } catch {
              // Ignore malformed SSE chunk
            }
          }
        }
      } catch {
        // Ignore stream interruption
      }
    },
    [loadJobs, notifyVaultChanged]
  );

  const trackMigrationJob = useCallback(
    (job: MigrationJob) => {
      setActiveJob(job);
      void streamJobProgress(job.id);
    },
    [streamJobProgress]
  );

  const pauseMigrationJob = useCallback(
    async (jobId: string) => {
      await apiFetch(`/migrate/pause/${jobId}`, { method: "POST" });
      setActiveJob((prev) => (prev && prev.id === jobId ? { ...prev, status: "paused" } : prev));
      await loadJobs();
    },
    [loadJobs]
  );

  const resumeMigrationJob = useCallback(
    async (jobId: string) => {
      await apiFetch(`/migrate/resume/${jobId}`, { method: "POST" });
      setActiveJob((prev) => (prev && prev.id === jobId ? { ...prev, status: "running" } : prev));
      void streamJobProgress(jobId);
      await loadJobs();
    },
    [loadJobs, streamJobProgress]
  );

  const stopMigrationJob = useCallback(
    async (jobId: string) => {
      await apiFetch(`/migrate/cancel/${jobId}`, { method: "POST" });
      setActiveJob((prev) => (prev && prev.id === jobId ? { ...prev, status: "failed" } : prev));
      await loadJobs();
    },
    [loadJobs]
  );

  const deleteMigrationJob = useCallback(
    async (jobId: string) => {
      await apiFetch(`/migrate/jobs/${jobId}`, { method: "DELETE" });
      setJobs((prev) => prev.filter((j) => j.id !== jobId));
      setActiveJob((prev) => (prev && prev.id === jobId ? null : prev));
    },
    []
  );

  const dismissActiveJob = useCallback(() => {
    setActiveJob(null);
  }, []);

  return (
    <TransferContext.Provider
      value={{
        uploads,
        enqueueUploads,
        pauseUpload,
        resumeUpload,
        removeUpload,
        clearCompletedUploads,
        zipState,
        startTakeoutZip,
        pauseTakeoutZip,
        resumeTakeoutZip,
        stopTakeoutZip,
        dismissTakeoutZip,
        activeJob,
        jobs,
        loadJobs,
        trackMigrationJob,
        pauseMigrationJob,
        resumeMigrationJob,
        stopMigrationJob,
        deleteMigrationJob,
        dismissActiveJob,
      }}
    >
      {children}
    </TransferContext.Provider>
  );
}
