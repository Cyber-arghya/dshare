"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  HardDrive,
  LogOut,
  Shield,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  API_BASE,
  apiFetch,
  FileItem,
  formatBytes,
  getToken,
  setToken,
  User,
} from "@/lib/api";
import { AdminConsole } from "@/components/AdminConsole";
import { BinPanel } from "@/components/BinPanel";
import { Crumb, FileManager } from "@/components/FileManager";
import { MySharesPanel } from "@/components/MySharesPanel";
import { SetupWizard } from "@/components/SetupWizard";
import { ShareDialog } from "@/components/ShareDialog";

interface Crumb {
  id: string | null;
  name: string;
}

export default function HomePage() {
  const [user, setUser] = useState<User | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [setupStatus, setSetupStatus] = useState<{
    needs_setup: boolean;
    drive_configured: boolean;
  } | null>(null);
  const [activeTab, setActiveTab] = useState<"vault" | "shares" | "bin" | "admin">("vault");
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);

  const [files, setFiles] = useState<FileItem[]>([]);
  const [crumbs, setCrumbs] = useState<Crumb[]>([{ id: null, name: "My Vault" }]);
  const [shareTarget, setShareTarget] = useState<FileItem | null>(null);

  const currentFolderId = crumbs[crumbs.length - 1].id;

  const loadFiles = useCallback(async (folderId: string | null) => {
    const query = folderId ? `?parent_folder_id=${encodeURIComponent(folderId)}` : "";
    const res = await apiFetch<{ files: FileItem[] }>(`/files${query}`);
    setFiles(res.files);
  }, []);

  const refreshProfile = useCallback(async () => {
    const me = await apiFetch<User>("/auth/me");
    setUser(me);
  }, []);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      apiFetch<{ needs_setup: boolean; drive_configured: boolean }>("/setup/status")
        .then(setSetupStatus)
        .catch(() => {})
        .finally(() => setLoadingAuth(false));
      return;
    }
    refreshProfile()
      .then(() => loadFiles(null))
      .catch(() => {
        setToken(null);
        return apiFetch<{ needs_setup: boolean; drive_configured: boolean }>("/setup/status")
          .then(setSetupStatus)
          .catch(() => {});
      })
      .finally(() => setLoadingAuth(false));
  }, [loadFiles, refreshProfile]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const endpoint = authMode === "login" ? "/auth/login" : "/auth/register";
      const body =
        authMode === "login"
          ? { email, password }
          : { email, password, invite_code: inviteCode };

      const res = await apiFetch<{ token: string; user: User }>(endpoint, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setToken(res.token);
      setUser(res.user);
      setCrumbs([{ id: null, name: "My Vault" }]);
      await loadFiles(null);
    } catch (err) {
      setAuthError((err as Error).message);
    }
  };

  const handleLogout = () => {
    setToken(null);
    setUser(null);
    setFiles([]);
  };

  const handleOpenFolder = async (folder: FileItem) => {
    setCrumbs((prev) => [...prev, { id: folder.id, name: folder.name }]);
    await loadFiles(folder.id);
  };

  const handleCrumbClick = async (index: number) => {
    const target = crumbs[index];
    setCrumbs((prev) => prev.slice(0, index + 1));
    await loadFiles(target.id);
  };

  const handleCreateFolder = async (name: string) => {
    await apiFetch("/files/folders", {
      method: "POST",
      body: JSON.stringify({ name, parent_folder_id: currentFolderId }),
    });
    await loadFiles(currentFolderId);
  };

  const handleDelete = async (item: FileItem) => {
    await apiFetch(`/files/${item.id}`, { method: "DELETE" });
    await Promise.all([loadFiles(currentFolderId), refreshProfile()]);
  };

  const handleDownload = async (item: FileItem) => {
    const token = getToken();
    const res = await fetch(`${API_BASE}/files/${item.id}/download`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      alert("Download failed");
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = item.name;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loadingAuth) {
    return (
      <main className="flex min-h-screen items-center justify-center text-sm text-slate-400">
        Loading Dshare Vault...
      </main>
    );
  }

  if (!user && setupStatus?.needs_setup) {
    return (
      <SetupWizard
        driveConfigured={setupStatus.drive_configured}
        onComplete={(newAdmin) => {
          setSetupStatus({ needs_setup: false, drive_configured: true });
          setUser(newAdmin);
          void loadFiles(null);
        }}
      />
    );
  }

  if (!user) {
    return (
      <main className="flex min-h-screen items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-sky-500/10 p-2.5 text-sky-400">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-100">Dshare 5TB Cloud</h1>
              <p className="text-xs text-slate-400">Invite-only private vault</p>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-2 gap-2 rounded-lg bg-slate-950 p-1">
            <button
              type="button"
              onClick={() => setAuthMode("login")}
              className={`rounded-md py-1.5 text-xs font-medium ${
                authMode === "login"
                  ? "bg-slate-800 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => setAuthMode("register")}
              className={`rounded-md py-1.5 text-xs font-medium ${
                authMode === "register"
                  ? "bg-slate-800 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Use Invite Code
            </button>
          </div>

          <form onSubmit={handleAuthSubmit} className="mt-4 space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-300">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300">Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
              />
            </div>

            {authMode === "register" && (
              <div>
                <label className="block text-xs font-medium text-slate-300">
                  Invite Code
                </label>
                <input
                  type="text"
                  required
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  placeholder="32-character invite code"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
                />
              </div>
            )}

            {authError && <p className="text-xs text-rose-400">{authError}</p>}

            <button
              type="submit"
              className="w-full rounded-lg bg-sky-600 py-2.5 text-sm font-semibold text-white hover:bg-sky-500"
            >
              {authMode === "login" ? "Unlock Vault" : "Create Account"}
            </button>
          </form>
        </div>
      </main>
    );
  }

  const usedPercent = Math.min(
    100,
    Math.round((user.storage_used_bytes / Math.max(1, user.storage_quota_bytes)) * 100)
  );

  return (
    <main className="flex min-h-screen w-full flex-col gap-3 p-2.5 sm:gap-4 sm:p-5">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900 px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-sky-500/10 p-2 text-sky-400">
            <HardDrive className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-bold text-slate-100 sm:text-base">Dshare Private Vault</h1>
            <p className="truncate text-[11px] text-slate-400 sm:text-xs">
              {user.email} · {formatBytes(user.storage_used_bytes)} /{" "}
              {formatBytes(user.storage_quota_bytes)} ({usedPercent}%)
            </p>
          </div>
        </div>

        <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end">
          <div className="flex flex-1 overflow-x-auto rounded-lg border border-slate-700 bg-slate-950 p-0.5 sm:flex-initial">
            <button
              type="button"
              onClick={() => setActiveTab("vault")}
              className={`shrink-0 rounded-md px-3 py-1.5 text-xs font-medium ${
                activeTab === "vault"
                  ? "bg-slate-800 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              My Vault
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("shares")}
              className={`shrink-0 rounded-md px-3 py-1.5 text-xs font-medium ${
                activeTab === "shares"
                  ? "bg-slate-800 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              My Shares
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("bin")}
              className={`inline-flex shrink-0 items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium ${
                activeTab === "bin"
                  ? "bg-rose-600/80 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" /> Bin
            </button>
            {user.role === "admin" && (
              <button
                type="button"
                onClick={() => setActiveTab("admin")}
                className={`inline-flex shrink-0 items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium ${
                  activeTab === "admin"
                    ? "bg-amber-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Shield className="h-3.5 w-3.5" /> Admin
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Sign Out</span>
          </button>
        </div>
      </header>

      {/* Quota Bar */}
      <div className="h-1.5 w-full shrink-0 overflow-hidden rounded-full bg-slate-800">
        <div
          className="h-full bg-sky-500 transition-all duration-300"
          style={{ width: `${usedPercent}%` }}
        />
      </div>

      {user.role === "admin" && activeTab === "admin" ? (
        <AdminConsole currentAdminId={user.id} />
      ) : activeTab === "shares" ? (
        <MySharesPanel />
      ) : activeTab === "bin" ? (
        <BinPanel
          onChanged={() => {
            void loadFiles(currentFolderId);
            void refreshProfile();
          }}
        />
      ) : (
        <FileManager
          files={files}
          crumbs={crumbs}
          onOpenFolder={(f) => void handleOpenFolder(f)}
          onCrumbClick={(idx) => void handleCrumbClick(idx)}
          onCreateFolder={handleCreateFolder}
          onDownload={handleDownload}
          onShare={setShareTarget}
          onMoveToBin={handleDelete}
          onRefresh={async () => {
            await Promise.all([loadFiles(currentFolderId), refreshProfile()]);
          }}
        />
      )}

      <ShareDialog file={shareTarget} onClose={() => setShareTarget(null)} />
    </main>
  );
}
