"use client";

import React, { useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  CloudUpload,
  FileArchive,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { useTransfers } from "@/components/TransferContext";

export function TransferDrawer({
  onOpenPhotos,
}: {
  onOpenPhotos?: () => void;
}) {
  const {
    uploads,
    pauseUpload,
    resumeUpload,
    removeUpload,
    clearCompletedUploads,
    zipState,
    pauseTakeoutZip,
    resumeTakeoutZip,
    stopTakeoutZip,
    dismissTakeoutZip,
    activeJob,
    pauseMigrationJob,
    resumeMigrationJob,
    stopMigrationJob,
    dismissActiveJob,
  } = useTransfers();

  const [collapsed, setCollapsed] = useState(false);

  const hasContent = uploads.length > 0 || zipState !== null || activeJob !== null;
  if (!hasContent) return null;

  const activeUploadCount = uploads.filter(
    (u) => u.status === "queued" || u.status === "running"
  ).length;
  const pausedCount =
    uploads.filter((u) => u.status === "paused" || u.status === "paused_network").length +
    (zipState && (zipState.status === "paused" || zipState.status === "paused_network") ? 1 : 0) +
    (activeJob && (activeJob.status === "paused" || activeJob.status === "paused_rate_limit") ? 1 : 0);

  const totalItems =
    uploads.length + (zipState ? 1 : 0) + (activeJob ? 1 : 0);

  const headerLabel =
    activeUploadCount > 0 ||
    zipState?.status === "running" ||
    zipState?.status === "scanning" ||
    activeJob?.status === "running"
      ? `Transfers active (${totalItems})`
      : pausedCount > 0
        ? `Transfers paused (${pausedCount})`
        : `Transfers (${totalItems})`;

  return (
    <div className="fixed bottom-4 right-4 z-50 w-[min(92vw,390px)] overflow-hidden rounded-2xl border border-slate-700/90 bg-slate-900/95 shadow-2xl shadow-black/60 backdrop-blur-md">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/70 px-4 py-2.5">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="flex flex-1 items-center gap-2 text-left text-xs font-semibold text-slate-100"
        >
          <CloudUpload className="h-4 w-4 text-sky-400" />
          <span>{headerLabel}</span>
          {collapsed ? (
            <ChevronUp className="h-3.5 w-3.5 text-slate-400" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          )}
        </button>

        {uploads.some((u) => u.status === "completed" || u.status === "failed") && (
          <button
            type="button"
            onClick={clearCompletedUploads}
            className="text-[11px] font-medium text-slate-400 hover:text-slate-200"
          >
            Clear done
          </button>
        )}
      </div>

      {!collapsed && (
        <div className="max-h-72 space-y-2.5 overflow-y-auto p-3">
          {/* Takeout ZIP Task */}
          {zipState && (
            <div className="rounded-xl border border-sky-500/30 bg-sky-950/20 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 truncate text-xs font-semibold text-sky-100">
                    <FileArchive className="h-3.5 w-3.5 shrink-0 text-sky-400" />
                    <span className="truncate">{zipState.zipName}</span>
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-slate-400">
                    {zipState.status === "scanning" && "Scanning ZIP index..."}
                    {zipState.status === "running" &&
                      `${zipState.done}/${zipState.total} — ${zipState.currentFile}`}
                    {zipState.status === "paused" &&
                      `Paused at ${zipState.done}/${zipState.total}`}
                    {zipState.status === "paused_network" &&
                      `Network offline — paused at ${zipState.done}/${zipState.total}`}
                    {zipState.status === "completed" &&
                      `Completed ${zipState.done}/${zipState.total}${zipState.skipped > 0 ? ` (${zipState.skipped} skipped)` : ""}`}
                    {zipState.status === "stopped" &&
                      `Stopped at ${zipState.done}/${zipState.total}`}
                    {zipState.status === "error" && (zipState.error || "Import failed")}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {zipState.status === "running" && (
                    <button
                      type="button"
                      onClick={pauseTakeoutZip}
                      title="Pause"
                      className="rounded-lg p-1 text-amber-300 hover:bg-amber-500/20"
                    >
                      <Pause className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {(zipState.status === "paused" || zipState.status === "paused_network") && (
                    <button
                      type="button"
                      onClick={resumeTakeoutZip}
                      title="Resume"
                      className="rounded-lg p-1 text-emerald-300 hover:bg-emerald-500/20"
                    >
                      <Play className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {(zipState.status === "scanning" ||
                    zipState.status === "running" ||
                    zipState.status === "paused" ||
                    zipState.status === "paused_network") && (
                    <button
                      type="button"
                      onClick={stopTakeoutZip}
                      title="Stop"
                      className="rounded-lg p-1 text-rose-300 hover:bg-rose-500/20"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {(zipState.status === "completed" ||
                    zipState.status === "stopped" ||
                    zipState.status === "error") && (
                    <button
                      type="button"
                      onClick={dismissTakeoutZip}
                      title="Dismiss"
                      className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {zipState.total > 0 && (
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full transition-all ${
                      zipState.status === "paused" || zipState.status === "paused_network"
                        ? "bg-amber-400"
                        : zipState.status === "completed"
                          ? "bg-emerald-400"
                          : "bg-sky-400"
                    }`}
                    style={{
                      width: `${Math.min(100, Math.round((zipState.done / zipState.total) * 100))}%`,
                    }}
                  />
                </div>
              )}

              {zipState.status === "completed" && onOpenPhotos && (
                <button
                  type="button"
                  onClick={onOpenPhotos}
                  className="mt-2 text-[11px] font-semibold text-emerald-300 hover:underline"
                >
                  View in Photos →
                </button>
              )}
            </div>
          )}

          {/* Active Server Migration Job */}
          {activeJob && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 truncate text-xs font-semibold text-emerald-100">
                    <RefreshCw
                      className={`h-3.5 w-3.5 shrink-0 text-emerald-400 ${
                        activeJob.status === "running" ? "animate-spin" : ""
                      }`}
                    />
                    <span className="truncate">{activeJob.source_email}</span>
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-400">
                    {activeJob.status.toUpperCase()} — {activeJob.copied_files} /{" "}
                    {activeJob.total_files || "?"} files
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {(activeJob.status === "running" || activeJob.status === "pending") && (
                    <button
                      type="button"
                      onClick={() => void pauseMigrationJob(activeJob.id)}
                      title="Pause"
                      className="rounded-lg p-1 text-amber-300 hover:bg-amber-500/20"
                    >
                      <Pause className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {(activeJob.status === "paused" || activeJob.status === "paused_rate_limit") && (
                    <button
                      type="button"
                      onClick={() => void resumeMigrationJob(activeJob.id)}
                      title="Resume"
                      className="rounded-lg p-1 text-emerald-300 hover:bg-emerald-500/20"
                    >
                      <Play className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {(activeJob.status === "running" ||
                    activeJob.status === "pending" ||
                    activeJob.status === "paused" ||
                    activeJob.status === "paused_rate_limit") && (
                    <button
                      type="button"
                      onClick={() => void stopMigrationJob(activeJob.id)}
                      title="Stop"
                      className="rounded-lg p-1 text-rose-300 hover:bg-rose-500/20"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {(activeJob.status === "completed" || activeJob.status === "failed") && (
                    <button
                      type="button"
                      onClick={dismissActiveJob}
                      title="Dismiss"
                      className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {activeJob.total_files > 0 && (
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full transition-all ${
                      activeJob.status === "paused" ? "bg-amber-400" : "bg-emerald-400"
                    }`}
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round((activeJob.copied_files / activeJob.total_files) * 100)
                      )}%`,
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {/* Individual File Uploads */}
          {uploads.map((task) => (
            <div
              key={task.id}
              className="rounded-xl border border-slate-800 bg-slate-950/70 p-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-slate-200">
                    {task.name}
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-slate-400">
                    {task.targetName} • {task.stage} ({task.progress}%)
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {(task.status === "running" || task.status === "queued") && (
                    <button
                      type="button"
                      onClick={() => pauseUpload(task.id)}
                      title="Pause"
                      className="rounded-lg p-1 text-amber-300 hover:bg-amber-500/20"
                    >
                      <Pause className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {(task.status === "paused" ||
                    task.status === "paused_network" ||
                    task.status === "failed") && (
                    <button
                      type="button"
                      onClick={() => resumeUpload(task.id)}
                      title="Resume"
                      className="rounded-lg p-1 text-emerald-300 hover:bg-emerald-500/20"
                    >
                      <Play className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => removeUpload(task.id)}
                    title={task.status === "completed" ? "Remove" : "Cancel & remove"}
                    className="rounded-lg p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={`h-full transition-all ${
                    task.status === "paused" || task.status === "paused_network"
                      ? "bg-amber-400"
                      : task.status === "failed"
                        ? "bg-rose-500"
                        : task.status === "completed"
                          ? "bg-emerald-400"
                          : "bg-sky-400"
                  }`}
                  style={{ width: `${task.progress}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
