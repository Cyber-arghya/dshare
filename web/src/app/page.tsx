"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CloudDownload,
  CreditCard,
  Eraser,
  FolderHeart,
  HardDrive,
  Image as ImageIcon,
  KeyRound,
  LogOut,
  Shield,
  ShieldCheck,
  Star,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import {
  API_BASE,
  apiFetch,
  FileItem,
  formatBytes,
  getSubscriptionSummary,
  getToken,
  setToken,
  User,
} from "@/lib/api";
import { AdminConsole } from "@/components/AdminConsole";
import { AlbumsPanel } from "@/components/AlbumsPanel";
import { BillingPanel, type BillingSubTab } from "@/components/BillingPanel";
import { BinPanel } from "@/components/BinPanel";
import { Crumb, FileManager } from "@/components/FileManager";
import { MigrationPanel } from "@/components/MigrationPanel";
import { MySharesPanel } from "@/components/MySharesPanel";
import { NotificationBell } from "@/components/NotificationBell";
import { RequestMyDataCard } from "@/components/RequestMyDataCard";
import { PhotosPanel } from "@/components/PhotosPanel";
import { PreviewDialog, clearPreviewCache } from "@/components/PreviewDialog";
import { SetupWizard } from "@/components/SetupWizard";
import { ShareDialog } from "@/components/ShareDialog";
import { StarredPanel } from "@/components/StarredPanel";
import { TransferProvider } from "@/components/TransferContext";
import { TransferDrawer } from "@/components/TransferDrawer";

export default function HomePage() {
  const [user, setUser] = useState<User | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [setupStatus, setSetupStatus] = useState<{
    needs_setup: boolean;
    drive_configured: boolean;
  } | null>(null);
  const [activeTab, setActiveTab] = useState<"vault" | "photos" | "albums" | "starred" | "import" | "shares" | "bin" | "payments" | "admin">("vault");

  const switchTab = (tab: "vault" | "photos" | "albums" | "starred" | "import" | "shares" | "bin" | "payments" | "admin") => {
    setActiveTab(tab);
    const url = tab === "vault" ? "/" : `/?tab=${tab}`;
    window.history.replaceState(window.history.state, "", url);
  };

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get("tab");
    if (
      t === "photos" ||
      t === "albums" ||
      t === "starred" ||
      t === "import" ||
      t === "shares" ||
      t === "bin" ||
      t === "payments" ||
      t === "admin"
    ) {
      setActiveTab(t);
    }
    const invite = params.get("invite");
    if (invite) {
      setAuthMode("register");
      setInviteCode(invite);
    }
    const authToken = params.get("auth_token");
    if (authToken) {
      setToken(authToken);
      window.history.replaceState(window.history.state, "", "/");
    }
  }, []);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);

  const [files, setFiles] = useState<FileItem[]>([]);
  const [crumbs, setCrumbs] = useState<Crumb[]>([{ id: null, name: "My Vault" }]);
  const [shareTarget, setShareTarget] = useState<FileItem | null>(null);
  const [billingSubTab, setBillingSubTab] = useState<BillingSubTab>("subscription");
  const [showForgot, setShowForgot] = useState(false);
  const [forgotEmail, setForgotEmail] = useState("");
  const [forgotMsg, setForgotMsg] = useState<string | null>(null);
  const [cacheNotice, setCacheNotice] = useState<string | null>(null);
  const [showChangePW, setShowChangePW] = useState(false);
  const [currPW, setCurrPW] = useState("");
  const [newPW, setNewPW] = useState("");
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<FileItem | null>(null);
  const [previewSiblings, setPreviewSiblings] = useState<FileItem[]>([]);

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
    const onPopState = (e: PopStateEvent) => {
      const state = e.state as { crumbs?: Crumb[] } | null;
      const nextCrumbs =
        state?.crumbs && state.crumbs.length > 0
          ? state.crumbs
          : [{ id: null, name: "My Vault" }];
      setCrumbs(nextCrumbs);
      const targetId = nextCrumbs[nextCrumbs.length - 1].id;
      void loadFiles(targetId);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [loadFiles]);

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
    const nextCrumbs = [...crumbs, { id: folder.id, name: folder.name }];
    setCrumbs(nextCrumbs);
    window.history.pushState(
      { crumbs: nextCrumbs },
      "",
      `?folder=${encodeURIComponent(folder.id)}`
    );
    await loadFiles(folder.id);
  };

  const handleCrumbClick = async (index: number) => {
    const target = crumbs[index];
    const nextCrumbs = crumbs.slice(0, index + 1);
    setCrumbs(nextCrumbs);
    const url = target.id ? `?folder=${encodeURIComponent(target.id)}` : "/";
    window.history.pushState({ crumbs: nextCrumbs }, "", url);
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

  const handleRename = async (item: FileItem, newName: string) => {
    await apiFetch(`/files/${item.id}/rename`, {
      method: "PATCH",
      body: JSON.stringify({ name: newName }),
    });
    await loadFiles(currentFolderId);
  };

  const handleToggleStar = async (item: FileItem) => {
    await apiFetch(`/files/${item.id}/star`, {
      method: "PATCH",
      body: JSON.stringify({ starred: !item.is_starred }),
    });
    await loadFiles(currentFolderId);
  };

  const handleBulkMoveToBin = async (ids: string[]) => {
    await Promise.all(ids.map((id) => apiFetch(`/files/${id}`, { method: "DELETE" })));
    await Promise.all([loadFiles(currentFolderId), refreshProfile()]);
  };

  const handleBulkStar = async (ids: string[], starred: boolean) => {
    await Promise.all(
      ids.map((id) =>
        apiFetch(`/files/${id}/star`, {
          method: "PATCH",
          body: JSON.stringify({ starred }),
        })
      )
    );
    await loadFiles(currentFolderId);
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
                name="email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300">Password</label>
              <input
                name="password"
                type="password"
                autoComplete={authMode === "register" ? "new-password" : "current-password"}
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

            {authMode === "login" && (
              <div className="text-right">
                <button
                  type="button"
                  onClick={() => {
                    setShowForgot((v) => !v);
                    setForgotEmail(email);
                    setForgotMsg(null);
                  }}
                  className="text-xs text-sky-400 hover:underline"
                >
                  Forgot password?
                </button>
              </div>
            )}

            {authMode === "login" && showForgot && (
              <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs">
                <p className="text-slate-300">
                  Request a 1-time password reset link from your Admin:
                </p>
                <div className="flex gap-2">
                  <input
                    type="email"
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    placeholder="Your account email"
                    className="flex-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      setForgotMsg(null);
                      try {
                        const res = await apiFetch<{ message: string }>("/auth/forgot-password", {
                          method: "POST",
                          body: JSON.stringify({ email: forgotEmail.trim() }),
                        });
                        setForgotMsg(res.message);
                      } catch (err) {
                        setForgotMsg((err as Error).message);
                      }
                    }}
                    className="rounded bg-sky-600 px-3 py-1.5 font-semibold text-white hover:bg-sky-500"
                  >
                    Send Request
                  </button>
                </div>
                {forgotMsg && <p className="text-emerald-300">{forgotMsg}</p>}
              </div>
            )}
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
    <TransferProvider
      onVaultChanged={() => {
        void loadFiles(currentFolderId);
        void refreshProfile();
      }}
    >
      <main className="flex min-h-screen w-full flex-col gap-3 p-2.5 sm:p-4">
      {/* Header with integrated Quota Bar (Mobile-first) */}
      <header className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
        <div className="flex flex-col gap-2.5 px-3 py-2.5 sm:px-4 sm:py-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="shrink-0 rounded-xl bg-sky-500/10 p-2 text-sky-400">
                <HardDrive className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h1 className="truncate text-sm font-bold text-slate-100 sm:text-base">
                  Dshare Private Vault
                </h1>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-400 sm:text-xs">
                  <span className="truncate">
                    {user.email} · {formatBytes(user.storage_used_bytes)} /{" "}
                    {formatBytes(user.storage_quota_bytes)} ({usedPercent}%)
                  </span>
                  {(() => {
                    const sub = getSubscriptionSummary(user);
                    const toneCls =
                      sub.tone === "rose"
                        ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                        : sub.tone === "amber"
                        ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                        : sub.tone === "sky"
                        ? "border-sky-500/30 bg-sky-500/10 text-sky-300"
                        : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
                    return (
                      <button
                        type="button"
                        onClick={() => {
                          if (user.role !== "admin") {
                            setBillingSubTab("subscription");
                            switchTab("payments");
                          }
                        }}
                        className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${toneCls}`}
                      >
                        {sub.headerText}
                      </button>
                    );
                  })()}
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              <NotificationBell
                isAdmin={user.role === "admin"}
                onOpenAdmin={() => switchTab("admin")}
                onActionDone={() => void refreshProfile()}
              />

              {user.role !== "admin" && (
                <button
                  type="button"
                  onClick={() => {
                    setBillingSubTab("add_balance");
                    switchTab("payments");
                  }}
                  title="Click to Add Balance via bKash"
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
                >
                  <Wallet className="h-3.5 w-3.5" />
                  <span>৳{user.wallet_balance_bdt ?? 0}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  const n = clearPreviewCache();
                  setCacheNotice(n > 0 ? `Cleared (${n})` : "Cleared");
                  setTimeout(() => setCacheNotice(null), 2000);
                }}
                title="Delete Image Cache"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 p-2 text-xs font-medium text-slate-300 hover:bg-slate-800 sm:px-2.5 sm:py-1.5"
              >
                <Eraser className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{cacheNotice || "Clear Cache"}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setPwMsg(null);
                  setPwErr(null);
                  setShowChangePW(true);
                }}
                title="Change Password"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 p-2 text-xs font-medium text-slate-300 hover:bg-slate-800 sm:px-2.5 sm:py-1.5"
              >
                <KeyRound className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Password</span>
              </button>

              <button
                type="button"
                onClick={handleLogout}
                title="Sign Out"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 p-2 text-xs font-medium text-slate-300 hover:bg-slate-800 sm:px-3 sm:py-1.5"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            </div>
          </div>

          <div className="flex w-full overflow-x-auto rounded-lg border border-slate-700 bg-slate-950 p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <button
                type="button"
                onClick={() => switchTab("vault")}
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
                onClick={() => switchTab("photos")}
                className={`inline-flex shrink-0 items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium ${
                  activeTab === "photos"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5" /> Photos
              </button>
              <button
                type="button"
                onClick={() => switchTab("albums")}
                className={`inline-flex shrink-0 items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium ${
                  activeTab === "albums"
                    ? "bg-sky-500/20 text-sky-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <FolderHeart className="h-3.5 w-3.5" /> Albums
              </button>
              <button
                type="button"
                onClick={() => switchTab("starred")}
                className={`inline-flex shrink-0 items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium ${
                  activeTab === "starred"
                    ? "bg-amber-500/20 text-amber-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Star className={`h-3.5 w-3.5 ${activeTab === "starred" ? "fill-amber-400" : ""}`} /> Starred
              </button>
              <button
                type="button"
                onClick={() => switchTab("import")}
                className={`inline-flex shrink-0 items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium ${
                  activeTab === "import"
                    ? "bg-sky-500/20 text-sky-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <CloudDownload className="h-3.5 w-3.5" /> Import
              </button>
              <button
                type="button"
                onClick={() => switchTab("shares")}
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
                onClick={() => switchTab("bin")}
                className={`inline-flex shrink-0 items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium ${
                  activeTab === "bin"
                    ? "bg-rose-600/80 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                <Trash2 className="h-3.5 w-3.5" /> Bin
              </button>
              {user.role !== "admin" && (
                <button
                  type="button"
                  onClick={() => {
                    setBillingSubTab("subscription");
                    switchTab("payments");
                  }}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium ${
                    activeTab === "payments"
                      ? "bg-emerald-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <CreditCard className="h-3.5 w-3.5" /> Subscription
                </button>
              )}
              {(user.role === "admin" || user.role === "moderator") && (
                <button
                  type="button"
                  onClick={() => switchTab("admin")}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md px-3 py-1.5 text-xs font-medium ${
                    activeTab === "admin"
                      ? "bg-amber-600 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Shield className="h-3.5 w-3.5" /> {user.role === "admin" ? "Admin" : "Mod"}
                </button>
              )}
          </div>
        </div>

        {/* Integrated Quota Progress Edge */}
        <div className="h-1 w-full bg-slate-800">
          <div
            className="h-full bg-sky-500 transition-all duration-300"
            style={{ width: `${usedPercent}%` }}
          />
        </div>
      </header>

      {/* Trial / Due Reminder Banner (<= 5 days left) */}
      {user.role !== "admin" &&
        user.billing_status === "active" &&
        user.next_payment_at &&
        new Date(user.next_payment_at).getTime() - Date.now() <= 5 * 86400000 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            <span>
              <strong>Renewal Due Soon:</strong> Your access expires on{" "}
              {new Date(user.next_payment_at).toLocaleDateString()}. Pay via bKash to keep your
              vault active.
            </span>
            <button
              type="button"
              onClick={() => {
                setBillingSubTab("subscription");
                switchTab("payments");
              }}
              className="rounded-lg bg-amber-600 px-3 py-1 font-semibold text-white hover:bg-amber-500"
            >
              Renew Plan
            </button>
          </div>
        )}

      {user.billing_status === "suspended_unpaid" && user.role !== "admin" && activeTab !== "payments" ? (
        <section className="mx-auto my-8 max-w-lg rounded-2xl border border-rose-500/40 bg-slate-900 p-6 text-center shadow-xl">
          <CreditCard className="mx-auto h-10 w-10 text-rose-400" />
          <h2 className="mt-3 text-lg font-bold text-slate-100">
            Account Suspended (Unpaid Bill)
          </h2>
          <p className="mt-2 text-xs text-slate-300">
            Your 30-day cycle has ended. Add balance via bKash and activate a subscription plan to
            automatically reactivate your vault.
          </p>
          <button
            type="button"
            onClick={() => {
              setBillingSubTab("add_balance");
              switchTab("payments");
            }}
            className="mt-4 inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500"
          >
            <CreditCard className="h-4 w-4" /> Add Balance &amp; Reactivate
          </button>
          <div className="mt-5">
            <RequestMyDataCard />
          </div>
        </section>
      ) : activeTab === "payments" && user.role !== "admin" ? (
        <BillingPanel
          user={user}
          initialSubTab={billingSubTab}
          onUpdated={() => void refreshProfile()}
        />
      ) : (user.role === "admin" || user.role === "moderator") && activeTab === "admin" ? (
        <AdminConsole currentAdminId={user.id} currentRole={user.role} />
      ) : activeTab === "photos" ? (
        <PhotosPanel
          onPreview={(item, allMedia) => {
            setPreviewSiblings(allMedia);
            setPreviewTarget(item);
          }}
          onChanged={() => {
            void loadFiles(currentFolderId);
            void refreshProfile();
          }}
        />
      ) : activeTab === "albums" ? (
        <AlbumsPanel
          onPreview={(item, allMedia) => {
            setPreviewSiblings(allMedia);
            setPreviewTarget(item);
          }}
        />
      ) : activeTab === "starred" ? (
        <StarredPanel
          onOpenFolder={(folder) => {
            setActiveTab("vault");
            void handleOpenFolder(folder);
          }}
          onDownload={handleDownload}
          onShare={setShareTarget}
          onChanged={() => void loadFiles(currentFolderId)}
        />
      ) : activeTab === "import" ? (
        <MigrationPanel
          onComplete={() => {
            void loadFiles(currentFolderId);
            void refreshProfile();
          }}
          onViewVault={() => switchTab("vault")}
          onViewPhotos={() => switchTab("photos")}
          canOAuthMigrate={Boolean(user.can_oauth_migrate || user.role === "admin")}
          maxLinkedGmails={user.role === "admin" ? 100 : (user.max_linked_gmails ?? 1)}
        />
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
          onPreview={(item) => {
            setPreviewSiblings(files);
            setPreviewTarget(item);
          }}
          onDownload={handleDownload}
          onShare={setShareTarget}
          onRename={handleRename}
          onToggleStar={handleToggleStar}
          onMoveToBin={handleDelete}
          onBulkMoveToBin={handleBulkMoveToBin}
          onBulkStar={handleBulkStar}
          onRefresh={async () => {
            await Promise.all([loadFiles(currentFolderId), refreshProfile()]);
          }}
        />
      )}

      <ShareDialog file={shareTarget} onClose={() => setShareTarget(null)} />
      {showChangePW && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setPwErr(null);
              setPwMsg(null);
              try {
                await apiFetch("/auth/change-password", {
                  method: "POST",
                  body: JSON.stringify({ current_password: currPW, new_password: newPW }),
                });
                setPwMsg("Password updated successfully.");
                setCurrPW("");
                setNewPW("");
              } catch (err) {
                setPwErr((err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5 shadow-2xl"
          >
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-100">Change Password</h3>
              <button
                type="button"
                onClick={() => setShowChangePW(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-slate-300">Current Password</label>
                <input
                  type="password"
                  required
                  value={currPW}
                  onChange={(e) => setCurrPW(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </div>
              <div>
                <label className="block font-medium text-slate-300">
                  New Password (min 8 chars)
                </label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPW}
                  onChange={(e) => setNewPW(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </div>
              {pwErr && <p className="text-rose-400">{pwErr}</p>}
              {pwMsg && <p className="text-emerald-300">{pwMsg}</p>}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowChangePW(false)}
                  className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300 hover:bg-slate-800"
                >
                  Close
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-sky-600 px-4 py-1.5 font-semibold text-white hover:bg-sky-500"
                >
                  Update Password
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
      <PreviewDialog
        file={previewTarget}
        siblings={previewSiblings.length > 0 ? previewSiblings : files}
        onSelectFile={setPreviewTarget}
        onDownload={handleDownload}
        onShare={setShareTarget}
        onClose={() => setPreviewTarget(null)}
      />
      <TransferDrawer onOpenPhotos={() => switchTab("photos")} />
      </main>
    </TransferProvider>
  );
}
