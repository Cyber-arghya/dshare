"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Ban,
  CheckCircle2,
  Copy,
  HardDrive,
  Link2,
  RefreshCw,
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
  assigned_quota_bytes: number;
  is_used: boolean;
  used_by_email?: string;
  created_at: string;
}

interface SystemStats {
  total_users: number;
  active_users: number;
  total_files: number;
  total_used_bytes: number;
  total_quota_bytes: number;
  active_share_links: number;
}

export function AdminConsole({ currentAdminId }: { currentAdminId: string }) {
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [invites, setInvites] = useState<InviteItem[]>([]);
  const [inviteQuotaGB, setInviteQuotaGB] = useState("500");
  const [editingQuota, setEditingQuota] = useState<Record<string, string>>({});
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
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
      for (const usr of u.users) {
        qMap[usr.id] = String(Math.round(usr.storage_quota_bytes / 1073741824));
      }
      setEditingQuota(qMap);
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
    const gb = Number(inviteQuotaGB) || 500;
    await apiFetch("/admin/invites", {
      method: "POST",
      body: JSON.stringify({ quota_bytes: gb * 1024 * 1024 * 1024 }),
    });
    await loadAll();
  };

  const handleRevokeInvite = async (code: string) => {
    await apiFetch(`/admin/invites/${encodeURIComponent(code)}`, {
      method: "DELETE",
    });
    await loadAll();
  };

  const handleUpdateQuota = async (userId: string) => {
    const gb = Number(editingQuota[userId]);
    if (!gb || gb <= 0) return;
    await apiFetch(`/admin/users/${userId}`, {
      method: "PATCH",
      body: JSON.stringify({ storage_quota_bytes: gb * 1024 * 1024 * 1024 }),
    });
    await loadAll();
  };

  const handleToggleActive = async (usr: AdminUser) => {
    await apiFetch(`/admin/users/${usr.id}`, {
      method: "PATCH",
      body: JSON.stringify({ is_active: !usr.is_active }),
    });
    await loadAll();
  };

  const handleDeleteUser = async (usr: AdminUser) => {
    if (!confirm(`Delete user "${usr.email}" and their Drive folder permanently?`)) {
      return;
    }
    await apiFetch(`/admin/users/${usr.id}`, { method: "DELETE" });
    await loadAll();
  };

  const copyCode = async (code: string) => {
    await navigator.clipboard.writeText(code);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 1500);
  };

  if (loading) {
    return <p className="p-6 text-center text-sm text-slate-400">Loading Admin Console...</p>;
  }

  return (
    <div className="space-y-6">
      {error && (
        <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </p>
      )}

      {/* System Stats */}
      {stats && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Users className="h-4 w-4 text-sky-400" /> Users
            </div>
            <p className="mt-1 text-xl font-bold text-slate-100">
              {stats.active_users} / {stats.total_users}
            </p>
            <p className="text-[11px] text-slate-500">Active / Total</p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <HardDrive className="h-4 w-4 text-emerald-400" /> Pool Used
            </div>
            <p className="mt-1 text-xl font-bold text-slate-100">
              {formatBytes(stats.total_used_bytes)}
            </p>
            <p className="text-[11px] text-slate-500">
              of {formatBytes(stats.total_quota_bytes)} allocated
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="text-xs text-slate-400">Stored Files</div>
            <p className="mt-1 text-xl font-bold text-slate-100">{stats.total_files}</p>
            <p className="text-[11px] text-slate-500">Across all vaults</p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Link2 className="h-4 w-4 text-amber-400" /> Active Shares
            </div>
            <p className="mt-1 text-xl font-bold text-slate-100">{stats.active_share_links}</p>
            <p className="text-[11px] text-slate-500">Unexpired links</p>
          </div>
        </div>
      )}

      {/* User Management */}
      <section className="rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-100">User Management</h2>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>

        <div className="divide-y divide-slate-800">
          {users.map((usr) => {
            const isSelf = usr.id === currentAdminId;
            return (
              <div
                key={usr.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium text-slate-100">
                      {usr.email}
                    </span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                      {usr.role}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        usr.is_active
                          ? "bg-emerald-500/10 text-emerald-400"
                          : "bg-rose-500/10 text-rose-400"
                      }`}
                    >
                      {usr.is_active ? "Active" : "Suspended"}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">
                    Used: {formatBytes(usr.storage_used_bytes)} /{" "}
                    {formatBytes(usr.storage_quota_bytes)}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    value={editingQuota[usr.id] ?? ""}
                    onChange={(e) =>
                      setEditingQuota((prev) => ({ ...prev, [usr.id]: e.target.value }))
                    }
                    className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100"
                    aria-label={`Quota GB for ${usr.email}`}
                  />
                  <span className="text-xs text-slate-400">GB</span>
                  <button
                    type="button"
                    onClick={() => void handleUpdateQuota(usr.id)}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                  >
                    Save Quota
                  </button>

                  {!isSelf && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleToggleActive(usr)}
                        title={usr.is_active ? "Suspend User" : "Activate User"}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
                      >
                        {usr.is_active ? (
                          <>
                            <Ban className="h-3.5 w-3.5 text-amber-400" /> Suspend
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" /> Activate
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteUser(usr)}
                        title="Delete User"
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-rose-400"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Invite Manager */}
      <section className="rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <UserPlus className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-slate-100">Invite Codes</h2>
          </div>

          <form onSubmit={handleMintInvite} className="flex items-center gap-2">
            <input
              type="number"
              min="1"
              value={inviteQuotaGB}
              onChange={(e) => setInviteQuotaGB(e.target.value)}
              className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-100"
              aria-label="Invite quota in GB"
            />
            <span className="text-xs text-slate-400">GB</span>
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
            <p className="p-6 text-center text-xs text-slate-500">No invites generated yet.</p>
          ) : (
            invites.map((inv) => (
              <div
                key={inv.code}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <code className="font-mono text-xs text-sky-300">{inv.code}</code>
                    <button
                      type="button"
                      onClick={() => void copyCode(inv.code)}
                      className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                      title="Copy invite code"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    {copiedCode === inv.code && (
                      <span className="text-[10px] text-emerald-400">Copied</span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Quota: {formatBytes(inv.assigned_quota_bytes)} ·{" "}
                    {inv.is_used
                      ? `Used by ${inv.used_by_email || "user"}`
                      : "Available"}
                  </p>
                </div>

                {!inv.is_used && (
                  <button
                    type="button"
                    onClick={() => void handleRevokeInvite(inv.code)}
                    className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-rose-300 hover:bg-slate-800"
                  >
                    Revoke
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
