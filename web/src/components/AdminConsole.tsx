"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Ban,
  Check,
  CheckCircle2,
  Copy,
  HardDrive,
  KeyRound,
  Link2,
  RefreshCw,
  Search,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import { apiFetch, formatBytes, User } from "@/lib/api";

interface AdminUser extends User {
  is_active: boolean;
  created_at: string;
}

interface InviteItem {
  code: string;
  label?: string | null;
  assigned_quota_bytes: number;
  is_used: boolean;
  used_by_email?: string;
  expires_at?: string | null;
  created_at: string;
}

interface SystemStats {
  total_users: number;
  active_users: number;
  total_files: number;
  total_used_bytes: number;
  total_quota_bytes: number;
  active_share_links: number;
  drive_limit_bytes: number;
  drive_used_bytes: number;
  drive_free_bytes: number;
}

export function AdminConsole({
  currentAdminId,
  currentRole = "admin",
}: {
  currentAdminId: string;
  currentRole?: "admin" | "moderator" | "user";
}) {
  const isAdmin = currentRole === "admin";
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [invites, setInvites] = useState<InviteItem[]>([]);
  const [inviteQuotaGB, setInviteQuotaGB] = useState("500");
  const [inviteLabel, setInviteLabel] = useState("");
  const [inviteExpiryHours, setInviteExpiryHours] = useState("0");
  const [editingQuota, setEditingQuota] = useState<Record<string, string>>({});
  const [editingModPool, setEditingModPool] = useState<Record<string, string>>({});
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [resetCopiedId, setResetCopiedId] = useState<string | null>(null);
  const [userSearch, setUserSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "suspended">("all");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const [s, u, i] = await Promise.all([
        apiFetch<SystemStats>("/admin/stats"),
        apiFetch<{ users: AdminUser[] }>("/admin/users"),
        apiFetch<{ invites: InviteItem[] }>("/admin/invites"),
      ]);
      setStats(s);
      setUsers(u.users);
      setInvites(i.invites);
      const qMap: Record<string, string> = {};
      const mMap: Record<string, string> = {};
      for (const usr of u.users) {
        qMap[usr.id] = String(Math.round(usr.storage_quota_bytes / 1073741824));
        mMap[usr.id] = String(Math.round((usr.mod_pool_limit_bytes ?? 0) / 1073741824));
      }
      setEditingQuota(qMap);
      setEditingModPool(mMap);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleMintInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const gb = Number(inviteQuotaGB) || 500;
    const hours = Number(inviteExpiryHours) || 0;
    try {
      await apiFetch("/admin/invites", {
        method: "POST",
        body: JSON.stringify({
          quota_bytes: gb * 1024 * 1024 * 1024,
          label: inviteLabel.trim() || undefined,
          expires_in_hours: hours > 0 ? hours : undefined,
        }),
      });
      setInviteLabel("");
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleUpdateModPool = async (userId: string) => {
    setError(null);
    const gb = Math.max(0, Number(editingModPool[userId] ?? 0));
    try {
      await apiFetch(`/admin/users/${userId}`, {
        method: "PATCH",
        body: JSON.stringify({ mod_pool_limit_bytes: gb * 1024 * 1024 * 1024 }),
      });
      setNotice(`Moderator invite pool updated to ${gb} GB.`);
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleRevokeInvite = async (code: string) => {
    await apiFetch(`/admin/invites/${encodeURIComponent(code)}`, {
      method: "DELETE",
    });
    await loadAll();
  };

  const handleCopyInviteLink = async (code: string) => {
    const link = `${window.location.origin}/?invite=${encodeURIComponent(code)}`;
    await navigator.clipboard.writeText(link);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 1500);
  };

  const handleUpdateQuota = async (userId: string) => {
    setError(null);
    const gb = Number(editingQuota[userId]);
    if (!gb || gb <= 0) return;
    try {
      await apiFetch(`/admin/users/${userId}`, {
        method: "PATCH",
        body: JSON.stringify({ storage_quota_bytes: gb * 1024 * 1024 * 1024 }),
      });
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleRoleChange = async (userId: string, role: string) => {
    setError(null);
    try {
      await apiFetch(`/admin/users/${userId}`, {
        method: "PATCH",
        body: JSON.stringify({ role }),
      });
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleToggleOAuthMigrate = async (user: AdminUser) => {
    setError(null);
    try {
      await apiFetch(`/admin/users/${user.id}`, {
        method: "PATCH",
        body: JSON.stringify({ can_oauth_migrate: !user.can_oauth_migrate }),
      });
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleToggleActive = async (user: AdminUser) => {
    setError(null);
    try {
      await apiFetch(`/admin/users/${user.id}`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: !user.is_active }),
      });
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleCreateResetLink = async (user: AdminUser) => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ token: string; expires_at: string }>(
        `/admin/users/${user.id}/reset-link`,
        { method: "POST" }
      );
      const url = `${window.location.origin}/reset?token=${encodeURIComponent(res.token)}`;
      await navigator.clipboard.writeText(url);
      setResetCopiedId(user.id);
      setNotice(`1-time password reset link copied for ${user.email} (expires in 24h).`);
      setTimeout(() => setResetCopiedId(null), 2000);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleDeleteUser = async (user: AdminUser) => {
    if (!confirm(`Permanently delete ${user.email} and their Drive folder?`)) return;
    try {
      await apiFetch(`/admin/users/${user.id}`, { method: "DELETE" });
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const filteredUsers = users.filter((u) => {
    if (statusFilter === "active" && !u.is_active) return false;
    if (statusFilter === "suspended" && u.is_active) return false;
    if (userSearch.trim()) {
      return u.email.toLowerCase().includes(userSearch.trim().toLowerCase());
    }
    return true;
  });

  if (loading) {
    return <p className="p-8 text-center text-sm text-slate-400">Loading Admin Console...</p>;
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-sm text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm text-emerald-200">
          {notice}
        </div>
      )}

      {/* Moderator Invite Pool Banner (shown to logged-in Moderators) */}
      {!isAdmin && (() => {
        const me = users.find((x) => x.id === currentAdminId);
        if (!me) return null;
        const limit = me.mod_pool_limit_bytes ?? 0;
        const used = me.mod_pool_used_bytes ?? 0;
        const rem = Math.max(0, limit - used);
        return (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-xs text-sky-200">
            <span>
              <strong>Moderator Invite Pool:</strong> {formatBytes(used)} allocated of{" "}
              {formatBytes(limit)} ({formatBytes(rem)} remaining)
            </span>
            <span className="text-slate-400">
              You can mint unlimited invites within your pool. Existing user quotas are locked after invite.
            </span>
          </div>
        );
      })()}

      {/* System Stats */}
      {stats && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Users className="h-4 w-4 text-sky-400" /> Users
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-100">
              {stats.active_users} / {stats.total_users}
            </p>
            <p className="text-xs text-slate-500">Active / Total</p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <HardDrive className="h-4 w-4 text-emerald-400" /> Pool Allocated
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-100">
              {formatBytes(stats.total_used_bytes)}
            </p>
            <p className="text-xs text-slate-500">
              of {formatBytes(stats.total_quota_bytes)} allocated
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <HardDrive className="h-4 w-4 text-indigo-400" /> Real Master Drive
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-100">
              {stats.drive_limit_bytes > 0 ? formatBytes(stats.drive_free_bytes) : "N/A"}
            </p>
            <p className="text-xs text-slate-500">
              {stats.drive_limit_bytes > 0
                ? `Free of ${formatBytes(stats.drive_limit_bytes)}`
                : "Drive quota unavailable"}
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <HardDrive className="h-4 w-4 text-amber-400" /> Stored Files
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-100">{stats.total_files}</p>
            <p className="text-xs text-slate-500">Across all vaults</p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Link2 className="h-4 w-4 text-purple-400" /> Active Shares
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-100">{stats.active_share_links}</p>
            <p className="text-xs text-slate-500">Unexpired links</p>
          </div>
        </div>
      )}

      {/* User Management */}
      <section className="rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-100">
            User Management ({filteredUsers.length})
          </h2>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search email..."
                className="rounded-lg border border-slate-700 bg-slate-950 py-1 pl-8 pr-2.5 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) =>
                setStatusFilter(e.target.value as "all" | "active" | "suspended")
              }
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 focus:outline-none"
            >
              <option value="all">All Status</option>
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
            </select>

            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </button>
          </div>
        </div>

        <div className="divide-y divide-slate-800">
          {filteredUsers.map((u) => {
            const canEditQuota = isAdmin;
            return (
              <div
                key={u.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-slate-100">{u.email}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                        u.role === "admin"
                          ? "bg-amber-500/20 text-amber-300"
                          : u.role === "moderator"
                            ? "bg-sky-500/20 text-sky-300"
                            : "bg-slate-800 text-slate-300"
                      }`}
                    >
                      {u.role}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        u.is_active
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-rose-500/15 text-rose-300"
                      }`}
                    >
                      {u.is_active ? "Active" : "Suspended"}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Used: {formatBytes(u.storage_used_bytes)} / {formatBytes(u.storage_quota_bytes)} · Joined{" "}
                    {new Date(u.created_at).toLocaleDateString()}
                    {u.role === "moderator" && (
                      <span className="ml-2 text-sky-300">
                        · Mod Pool: {formatBytes(u.mod_pool_used_bytes ?? 0)} /{" "}
                        {formatBytes(u.mod_pool_limit_bytes ?? 0)}
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {canEditQuota && (
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={1}
                        value={editingQuota[u.id] ?? ""}
                        onChange={(e) =>
                          setEditingQuota((prev) => ({ ...prev, [u.id]: e.target.value }))
                        }
                        className="w-20 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                      />
                      <span className="text-xs text-slate-500">GB</span>
                      <button
                        type="button"
                        onClick={() => void handleUpdateQuota(u.id)}
                        className="rounded bg-slate-800 px-2 py-1 text-xs text-slate-200 hover:bg-slate-700"
                      >
                        Save Quota
                      </button>
                    </div>
                  )}

                  {isAdmin && u.role === "moderator" && (
                    <div className="flex items-center gap-1">
                      <span className="text-[11px] text-sky-300">Mod Pool:</span>
                      <input
                        type="number"
                        min={0}
                        value={editingModPool[u.id] ?? "0"}
                        onChange={(e) =>
                          setEditingModPool((prev) => ({ ...prev, [u.id]: e.target.value }))
                        }
                        className="w-20 rounded border border-sky-500/40 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                      />
                      <span className="text-xs text-slate-500">GB</span>
                      <button
                        type="button"
                        onClick={() => void handleUpdateModPool(u.id)}
                        className="rounded bg-sky-600/30 px-2 py-1 text-xs text-sky-200 hover:bg-sky-600/50"
                      >
                        Save Pool
                      </button>
                    </div>
                  )}

                  {isAdmin && u.id !== currentAdminId && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleToggleOAuthMigrate(u)}
                        title="Allow + Add Gmail OAuth migration (uses 1 of 100 Google OAuth cap slots)"
                        className={`rounded border px-2 py-1 text-xs font-medium ${
                          u.can_oauth_migrate
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                            : "border-slate-700 text-slate-400 hover:bg-slate-800"
                        }`}
                      >
                        Gmail OAuth: {u.can_oauth_migrate ? "ON" : "OFF"}
                      </button>

                      <select
                        value={u.role}
                        onChange={(e) => void handleRoleChange(u.id, e.target.value)}
                        className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
                      >
                        <option value="user">User</option>
                        <option value="moderator">Moderator</option>
                        <option value="admin">Admin</option>
                      </select>

                      <button
                        type="button"
                        onClick={() => void handleCreateResetLink(u)}
                        title="Generate & copy 1-time password reset link"
                        className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-xs text-sky-300 hover:bg-slate-800"
                      >
                        {resetCopiedId === u.id ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-400" /> Copied
                          </>
                        ) : (
                          <>
                            <KeyRound className="h-3.5 w-3.5" /> Reset PW
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleToggleActive(u)}
                        className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-xs ${
                          u.is_active
                            ? "border-slate-700 text-amber-300 hover:bg-slate-800"
                            : "border-emerald-500/40 text-emerald-300 hover:bg-slate-800"
                        }`}
                      >
                        {u.is_active ? (
                          <>
                            <Ban className="h-3.5 w-3.5" /> Suspend
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5" /> Activate
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDeleteUser(u)}
                        title="Delete user"
                        className="rounded border border-slate-700 p-1.5 text-rose-400 hover:bg-slate-800"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Invite Codes */}
      <section className="rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <UserPlus className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-slate-100">Invite Links & Codes</h2>
          </div>

          <form onSubmit={handleMintInvite} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={inviteLabel}
              onChange={(e) => setInviteLabel(e.target.value)}
              placeholder="Label (e.g. For Rahim)"
              className="w-36 rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100"
            />
            <input
              type="number"
              min={1}
              value={inviteQuotaGB}
              onChange={(e) => setInviteQuotaGB(e.target.value)}
              className="w-20 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
            />
            <span className="text-xs text-slate-400">GB</span>
            <select
              value={inviteExpiryHours}
              onChange={(e) => setInviteExpiryHours(e.target.value)}
              className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-200"
            >
              <option value="0">Never expires</option>
              <option value="24">Expires in 24h</option>
              <option value="168">Expires in 7d</option>
              <option value="720">Expires in 30d</option>
            </select>
            <button
              type="submit"
              className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
            >
              Generate Invite
            </button>
          </form>
        </div>

        <div className="divide-y divide-slate-800">
          {invites.length === 0 ? (
            <p className="p-6 text-center text-xs text-slate-500">No active invites.</p>
          ) : (
            invites.map((inv) => (
              <div
                key={inv.code}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-slate-950 px-2 py-1 text-sky-300">{inv.code}</code>
                  {inv.label && (
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">
                      {inv.label}
                    </span>
                  )}
                  <span className="text-slate-400">{formatBytes(inv.assigned_quota_bytes)}</span>
                  {inv.expires_at && (
                    <span className="text-amber-300">
                      Expires {new Date(inv.expires_at).toLocaleDateString()}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyInviteLink(inv.code)}
                    className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-slate-200 hover:bg-slate-800"
                  >
                    <Copy className="h-3 w-3" />
                    {copiedCode === inv.code ? "Link Copied!" : "Copy Invite Link"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRevokeInvite(inv.code)}
                    className="rounded border border-slate-700 px-2 py-1 text-rose-400 hover:bg-slate-800"
                  >
                    Revoke
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
