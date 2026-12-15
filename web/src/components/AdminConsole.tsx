"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Ban,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  HardDrive,
  KeyRound,
  Link2,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, ensureApiBase, formatBytes, getToken, User } from "@/lib/api";
import { AdminCouponsPanel } from "@/components/AdminCouponsPanel";
import { AdminOAuthAppsPanel } from "@/components/AdminOAuthAppsPanel";
import { AdminMasterDrivesPanel } from "@/components/AdminMasterDrivesPanel";
import { AdminExportRequestsPanel } from "@/components/AdminExportRequestsPanel";
import { AdminBackupPanel } from "@/components/AdminBackupPanel";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { AdminFinancePanel } from "@/components/AdminFinancePanel";

interface BillingPlan {
  label: string;
  days: number;
  amount_bdt: number;
}

interface PaymentRecord {
  id: string;
  amount_bdt: number;
  sent_amount_bdt?: number;
  days_added: number;
  trx_id: string;
  sender_phone?: string | null;
  payment_time?: string | null;
  payment_type?: string;
  coupon_code?: string | null;
  discount_bdt?: number;
  approved_by?: string | null;
  proof_drive_file_id?: string | null;
  method: string;
  status: string;
  created_at: string;
}

interface PendingPaymentRecord extends PaymentRecord {
  user_email: string;
  sent_amount_bdt?: number;
  payment_time?: string | null;
  sms_amount_bdt?: number | null;
  sms_sender?: string | null;
  sms_time?: string | null;
}

interface AdminUser extends User {
  is_active: boolean;
  created_at: string;
}

interface InviteItem {
  code: string;
  label?: string | null;
  assigned_quota_bytes: number;
  assigned_role?: string;
  assigned_billing_status?: string;
  assigned_access_days?: number;
  assigned_max_gmails?: number;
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
  available_pool_bytes: number;
  gmail_pool_cap?: number;
  gmail_pool_allocated?: number;
  gmail_pool_used?: number;
  gmail_pool_remaining?: number;
}

function daysSince(iso: string): number {
  const diff = Date.now() - new Date(iso).getTime();
  return Math.max(0, Math.floor(diff / 86400000));
}

export function AdminConsole({
  currentAdminId,
  currentRole = "admin",
}: {
  currentAdminId: string;
  currentRole?: "admin" | "moderator" | "user";
}) {
  const isAdmin = currentRole === "admin";
  const [adminSubTab, setAdminSubTab] = useState<"users" | "finance" | "settings">("users");
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [invites, setInvites] = useState<InviteItem[]>([]);
  const [inviteQuotaGB, setInviteQuotaGB] = useState("500");
  const [inviteLabel, setInviteLabel] = useState("");
  const [inviteRole, setInviteRole] = useState<"user" | "moderator">("user");
  const [inviteBillingStatus, setInviteBillingStatus] = useState<"active" | "free">("active");
  const [inviteAccessDays, setInviteAccessDays] = useState("30");
  const [inviteMaxGmails, setInviteMaxGmails] = useState("0");
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [resetCopiedId, setResetCopiedId] = useState<string | null>(null);
  const [userSearch, setUserSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "suspended">("all");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // User Details Modal state
  const [managedUser, setManagedUser] = useState<AdminUser | null>(null);
  const [modalQuotaGB, setModalQuotaGB] = useState("");
  const [modalModPoolGB, setModalModPoolGB] = useState("0");
  const [modalPhone, setModalPhone] = useState("");
  const [modalSocialLink, setModalSocialLink] = useState("");
  const [modalNotes, setModalNotes] = useState("");
  const [modalNextPayment, setModalNextPayment] = useState("");
  const [modalBillingStatus, setModalBillingStatus] = useState("free");
  const [modalMaxGmails, setModalMaxGmails] = useState("0");
  const [offlineDays, setOfflineDays] = useState("");
  const [offlineAmount, setOfflineAmount] = useState("");
  const [offlineRef, setOfflineRef] = useState("");
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel?: string;
    variant?: "danger" | "primary";
    onConfirm: () => void;
  } | null>(null);
  const [savingModal, setSavingModal] = useState(false);
  const [modalPayments, setModalPayments] = useState<PaymentRecord[]>([]);
  const [modalTab, setModalTab] = useState<"settings" | "payments">("settings");

  // Admin bKash & Termux Billing Settings state
  const [bkashNumber, setBkashNumber] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [billingPlans, setBillingPlans] = useState<BillingPlan[]>([]);
  const [savingBilling, setSavingBilling] = useState(false);
  const [secretCopied, setSecretCopied] = useState(false);
  const [pendingPayments, setPendingPayments] = useState<PendingPaymentRecord[]>([]);
  const [proofPreviewUrl, setProofPreviewUrl] = useState<string | null>(null);
  const [busyPaymentId, setBusyPaymentId] = useState<string | null>(null);

  const syncModalFields = useCallback((u: AdminUser) => {
    setModalQuotaGB(String(Math.round(u.storage_quota_bytes / 1073741824)));
    setModalModPoolGB(String(Math.round((u.mod_pool_limit_bytes ?? 0) / 1073741824)));
    setModalPhone(u.contact_phone || "");
    setModalSocialLink(u.social_link || "");
    setModalNotes(u.notes || "");
    setModalNextPayment(
      u.next_payment_at ? new Date(u.next_payment_at).toISOString().slice(0, 10) : ""
    );
    setModalBillingStatus(u.billing_status === "free" ? "free" : "active");
    setModalMaxGmails(String(u.max_linked_gmails ?? (u.can_oauth_migrate ? 1 : 0)));
  }, []);

  const loadUserPayments = useCallback(async (userId: string) => {
    try {
      const res = await apiFetch<{ payments: PaymentRecord[] }>(`/admin/users/${userId}/payments`);
      setModalPayments(res.payments || []);
    } catch {
      setModalPayments([]);
    }
  }, []);

  const openManageModal = (u: AdminUser) => {
    setManagedUser(u);
    setModalTab("settings");
    setOfflineDays("");
    setOfflineAmount("");
    setOfflineRef("");
    syncModalFields(u);
    void loadUserPayments(u.id);
  };

  useEffect(() => {
    if (managedUser) {
      syncModalFields(managedUser);
    }
  }, [managedUser, syncModalFields]);

  const loadAll = useCallback(async () => {
    setError(null);
    try {
      const reqs: [
        Promise<SystemStats>,
        Promise<{ users: AdminUser[] }>,
        Promise<{ invites: InviteItem[] }>,
        Promise<{ bkash_number: string; webhook_secret: string; plans: BillingPlan[] } | null>,
        Promise<{ payments: PendingPaymentRecord[] } | null>,
      ] = [
        apiFetch<SystemStats>("/admin/stats"),
        apiFetch<{ users: AdminUser[] }>("/admin/users"),
        apiFetch<{ invites: InviteItem[] }>("/admin/invites"),
        isAdmin
          ? apiFetch<{ bkash_number: string; webhook_secret: string; plans: BillingPlan[] }>(
              "/admin/billing-settings"
            ).catch(() => null)
          : Promise.resolve(null),
        isAdmin
          ? apiFetch<{ payments: PendingPaymentRecord[] }>("/admin/payments/pending").catch(
              () => null
            )
          : Promise.resolve(null),
      ];
      const [s, u, i, b, pend] = await Promise.all(reqs);
      setStats(s);
      setUsers(u.users);
      setInvites(i.invites);
      if (b) {
        setBkashNumber(b.bkash_number || "");
        setWebhookSecret(b.webhook_secret || "");
        setBillingPlans(b.plans || []);
      }
      if (pend) {
        setPendingPayments(pend.payments || []);
      }
      setManagedUser((prev) =>
        prev ? u.users.find((x) => x.id === prev.id) || null : null
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleMintInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const gb = Number(inviteQuotaGB) || 500;
    const days = inviteBillingStatus === "free" ? 0 : Math.max(1, Number(inviteAccessDays) || 30);
    const maxGmails = Math.max(0, Number.parseInt(inviteMaxGmails, 10) || 0);
    try {
      await apiFetch("/admin/invites", {
        method: "POST",
        body: JSON.stringify({
          quota_bytes: gb * 1024 * 1024 * 1024,
          label: inviteLabel.trim() || undefined,
          ...(isAdmin
            ? {
                role: inviteRole,
                billing_status: inviteBillingStatus,
                access_days: days,
                max_gmails: maxGmails,
              }
            : {}),
        }),
      });
      setInviteLabel("");
      setInviteMaxGmails("0");
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleRevokeInvite = async (code: string) => {
    setError(null);
    try {
      await apiFetch(`/admin/invites/${encodeURIComponent(code)}`, {
        method: "DELETE",
      });
      setNotice("Invite revoked.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      await loadAll();
    }
  };

  const handleApprovePending = (p: PendingPaymentRecord) => {
    setConfirmState({
      title: "Approve Payment?",
      message: `Approve bKash payment ${p.trx_id} for ${p.user_email} (+${p.days_added} days)?`,
      confirmLabel: "Approve",
      onConfirm: async () => {
        setConfirmState(null);
        setBusyPaymentId(p.id);
        setError(null);
        try {
          await apiFetch(`/admin/payments/${p.id}/approve`, { method: "POST" });
          setNotice(`Approved payment ${p.trx_id} for ${p.user_email} (+${p.days_added} days).`);
          await loadAll();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusyPaymentId(null);
        }
      },
    });
  };

  const handleRejectPending = (p: PendingPaymentRecord) => {
    setConfirmState({
      title: "Reject Payment?",
      message: `Reject payment submission ${p.trx_id} from ${p.user_email}?`,
      confirmLabel: "Reject",
      variant: "danger",
      onConfirm: async () => {
        setConfirmState(null);
        setBusyPaymentId(p.id);
        setError(null);
        try {
          await apiFetch(`/admin/payments/${p.id}/reject`, { method: "POST" });
          setNotice(`Rejected payment ${p.trx_id}.`);
          await loadAll();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusyPaymentId(null);
        }
      },
    });
  };

  const handleViewProof = async (paymentId: string) => {
    setError(null);
    try {
      const base = await ensureApiBase();
      const token = getToken();
      const res = await fetch(`${base}/admin/payments/${paymentId}/proof`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) throw new Error("Failed to load payment screenshot proof.");
      const blob = await res.blob();
      setProofPreviewUrl(URL.createObjectURL(blob));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleCopyInviteLink = async (code: string) => {
    const link = `${window.location.origin}/?invite=${encodeURIComponent(code)}`;
    await navigator.clipboard.writeText(link);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 1500);
  };

  const executeSaveModal = async () => {
    if (!managedUser || !isAdmin) return;
    setSavingModal(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        contact_phone: modalPhone.trim(),
        social_link: modalSocialLink.trim(),
        notes: modalNotes.trim(),
        billing_status: modalBillingStatus,
        max_linked_gmails: Math.max(0, Number.parseInt(modalMaxGmails, 10) || 0),
      };
      const qGB = Number(modalQuotaGB);
      if (qGB > 0) payload.storage_quota_bytes = qGB * 1024 * 1024 * 1024;
      if (managedUser.role === "moderator") {
        payload.mod_pool_limit_bytes = Math.max(0, Number(modalModPoolGB) || 0) * 1024 * 1024 * 1024;
      }
      if (modalNextPayment) {
        payload.next_payment_at = new Date(modalNextPayment + "T00:00:00Z").toISOString();
      }
      await apiFetch(`/admin/users/${managedUser.id}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      setNotice(`Saved details for ${managedUser.email}.`);
      setManagedUser(null);
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingModal(false);
    }
  };

  const handleSaveModal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!managedUser || !isAdmin) return;
    setConfirmState({
      title: "Save Account Changes?",
      message: `Apply quota, billing, and account updates for ${managedUser.email}?`,
      confirmLabel: "Save Changes",
      onConfirm: () => {
        setConfirmState(null);
        void executeSaveModal();
      },
    });
  };

  const handleMarkPaid = async (
    user: AdminUser,
    days = 30,
    amountBDT = 0,
    trxID = ""
  ) => {
    setError(null);
    try {
      await apiFetch(`/admin/users/${user.id}/mark-paid`, {
        method: "POST",
        body: JSON.stringify({
          days: Math.max(0, days),
          amount_bdt: Math.max(0, amountBDT),
          trx_id: trxID.trim(),
        }),
      });
      const parts: string[] = [];
      if (days > 0) parts.push(`+${days} days`);
      if (amountBDT > 0) parts.push(`৳${amountBDT} Wallet`);
      setNotice(`Applied ${parts.join(" & ")} for ${user.email}.`);
      await loadAll();
      if (managedUser?.id === user.id) {
        await loadUserPayments(user.id);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSaveBillingSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingBilling(true);
    setError(null);
    try {
      await apiFetch("/admin/billing-settings", {
        method: "PUT",
        body: JSON.stringify({
          bkash_number: bkashNumber.trim(),
          plans: billingPlans,
        }),
      });
      setNotice("Saved bKash & Plan settings.");
      await loadAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSavingBilling(false);
    }
  };

  const handleToggleOAuthMigrate = (user: AdminUser) => {
    const next = !user.can_oauth_migrate;
    setConfirmState({
      title: next ? "Enable Gmail OAuth?" : "Disable Gmail OAuth?",
      message: next
        ? `Enable Gmail OAuth migration for ${user.email} (allocates 1 default Gmail slot)?`
        : `Disable Gmail OAuth migration for ${user.email} and release their allocated slots?`,
      confirmLabel: next ? "Enable" : "Disable",
      variant: next ? "primary" : "danger",
      onConfirm: async () => {
        setConfirmState(null);
        setError(null);
        try {
          await apiFetch(`/admin/users/${user.id}`, {
            method: "PATCH",
            body: JSON.stringify({ can_oauth_migrate: next }),
          });
          await loadAll();
        } catch (err) {
          setError((err as Error).message);
        }
      },
    });
  };

  const handleRoleChange = (userId: string, role: string) => {
    setConfirmState({
      title: "Change User Role?",
      message: `Change this account's role to "${role.toUpperCase()}"?`,
      confirmLabel: "Change Role",
      onConfirm: async () => {
        setConfirmState(null);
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
      },
    });
  };

  const handleToggleActive = (user: AdminUser) => {
    setConfirmState({
      title: user.is_active ? "Suspend Account?" : "Activate Account?",
      message: user.is_active
        ? `Suspend ${user.email}? They will immediately lose vault access.`
        : `Reactivate ${user.email}'s account?`,
      confirmLabel: user.is_active ? "Suspend" : "Activate",
      variant: user.is_active ? "danger" : "primary",
      onConfirm: async () => {
        setConfirmState(null);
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
      },
    });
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

  const handleDeleteUser = (user: AdminUser) => {
    setConfirmState({
      title: "Delete User Permanently?",
      message: `Permanently delete ${user.email} and their Google Drive folder? This cannot be undone.`,
      confirmLabel: "Delete Permanently",
      variant: "danger",
      onConfirm: async () => {
        setConfirmState(null);
        try {
          await apiFetch(`/admin/users/${user.id}`, { method: "DELETE" });
          setManagedUser(null);
          await loadAll();
        } catch (err) {
          setError((err as Error).message);
        }
      },
    });
  };

  const filteredUsers = users.filter((u) => {
    if (statusFilter === "active" && !u.is_active) return false;
    if (statusFilter === "suspended" && u.is_active) return false;
    if (userSearch.trim()) {
      const q = userSearch.trim().toLowerCase();
      return (
        u.email.toLowerCase().includes(q) ||
        Boolean(u.uid_code?.toLowerCase().includes(q))
      );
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

      {/* Admin Sub-Tabs (Users & Invites | Finance & Monitoring | Coupons & bKash) */}
      {isAdmin && (
        <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-slate-800 bg-slate-900 p-1 text-xs">
          <button
            type="button"
            onClick={() => setAdminSubTab("users")}
            className={`rounded-lg py-2 font-semibold transition ${
              adminSubTab === "users"
                ? "bg-amber-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Users &amp; Invites
          </button>
          <button
            type="button"
            onClick={() => setAdminSubTab("finance")}
            className={`rounded-lg py-2 font-semibold transition ${
              adminSubTab === "finance"
                ? "bg-emerald-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Finance{pendingPayments.length > 0 ? ` (${pendingPayments.length})` : ""}
          </button>
          <button
            type="button"
            onClick={() => setAdminSubTab("settings")}
            className={`rounded-lg py-2 font-semibold transition ${
              adminSubTab === "settings"
                ? "bg-pink-600 text-white"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Coupons &amp; bKash
          </button>
        </div>
      )}

      {isAdmin && adminSubTab === "finance" ? (
        <AdminFinancePanel onChanged={() => void loadAll()} />
      ) : !isAdmin || adminSubTab === "users" ? (
        <>

      {/* Moderator Invite Pool Banner */}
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
              Unlimited invites within pool. Existing user quotas are locked after invite.
            </span>
          </div>
        );
      })()}

      {/* System Stats */}
      {stats && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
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
              <HardDrive className="h-4 w-4 text-indigo-400" /> Available Pool
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-100">
              {stats.drive_limit_bytes > 0 ? formatBytes(stats.available_pool_bytes) : "N/A"}
            </p>
            <p className="text-xs text-slate-500">
              {stats.drive_limit_bytes > 0
                ? `${formatBytes(stats.drive_free_bytes)} free on ${formatBytes(stats.drive_limit_bytes)}`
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

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Users className="h-4 w-4 text-cyan-400" /> Gmail OAuth Pool
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-100">
              {stats.gmail_pool_used ?? 0} / {stats.gmail_pool_cap ?? 100}
            </p>
            <p className="text-xs text-slate-500">
              {stats.gmail_pool_allocated ?? 0} allocated · {stats.gmail_pool_remaining ?? 0} free
            </p>
          </div>
        </div>
      )}

      {/* Top Priority: Data Export Requests & Smart Invite Links */}
      {isAdmin && <AdminExportRequestsPanel />}

      <section className="rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
          <div className="flex items-center gap-2">
            <UserPlus className="h-4 w-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-slate-100">Invite Links &amp; Codes</h2>
          </div>
          <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
            Auto-expires in 30 min
          </span>
        </div>

        <form onSubmit={handleMintInvite} className="border-b border-slate-800 bg-slate-950/40 p-4">
          {(() => {
            const me = users.find((x) => x.id === currentAdminId);
            const maxInviteGB = !isAdmin
              ? me
                ? Math.floor(
                    Math.max(0, (me.mod_pool_limit_bytes ?? 0) - (me.mod_pool_used_bytes ?? 0)) /
                      1073741824
                  )
                : 0
              : stats
                ? Math.floor(stats.available_pool_bytes / 1073741824)
                : 0;
            const inviteNum = Number(inviteQuotaGB) || 0;
            const isInviteOver = inviteNum > maxInviteGB;
            const gmailRem = stats?.gmail_pool_remaining ?? 0;
            const gmailNum = Number.parseInt(inviteMaxGmails, 10) || 0;
            const isGmailOver = isAdmin && gmailNum > gmailRem;
            return (
              <div className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-6">
                <div>
                  <label className="mb-1 block text-[11px] text-slate-400">Recipient Label</label>
                  <input
                    type="text"
                    value={inviteLabel}
                    onChange={(e) => setInviteLabel(e.target.value)}
                    placeholder="e.g. For Rahim"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
                    <span>Storage Quota (GB)</span>
                    <span className={isInviteOver ? "text-rose-400" : "text-slate-500"}>
                      Max {maxInviteGB}
                    </span>
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={inviteQuotaGB}
                    onChange={(e) => setInviteQuotaGB(e.target.value)}
                    className={`w-full rounded-lg border bg-slate-950 px-2.5 py-1.5 text-slate-100 ${
                      isInviteOver ? "border-rose-500 text-rose-300" : "border-slate-700"
                    }`}
                  />
                </div>
                {isAdmin && (
                  <>
                    <div>
                      <label className="mb-1 block text-[11px] text-slate-400">Account Role</label>
                      <select
                        value={inviteRole}
                        onChange={(e) => setInviteRole(e.target.value as "user" | "moderator")}
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-200"
                      >
                        <option value="user">User</option>
                        <option value="moderator">Moderator</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-slate-400">Account Plan</label>
                      <select
                        value={inviteBillingStatus}
                        onChange={(e) => setInviteBillingStatus(e.target.value as "active" | "free")}
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-200"
                      >
                        <option value="active">Timed Days (Auto-Suspend)</option>
                        <option value="free">Lifetime Free (No Expiry)</option>
                      </select>
                    </div>
                    {inviteBillingStatus === "active" && (
                      <div>
                        <label className="mb-1 block text-[11px] text-slate-400">
                          Access Duration (Days)
                        </label>
                        <input
                          type="number"
                          min={1}
                          value={inviteAccessDays}
                          onChange={(e) => setInviteAccessDays(e.target.value)}
                          placeholder="30"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                        />
                      </div>
                    )}
                    <div>
                      <label className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
                        <span>Gmail OAuth Slots</span>
                        <span className={isGmailOver ? "text-rose-400" : "text-slate-500"}>
                          {gmailRem} free
                        </span>
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={gmailRem}
                        value={inviteMaxGmails}
                        onChange={(e) => setInviteMaxGmails(e.target.value)}
                        className={`w-full rounded-lg border bg-slate-950 px-2.5 py-1.5 text-slate-100 ${
                          isGmailOver ? "border-rose-500 text-rose-300" : "border-slate-700"
                        }`}
                      />
                    </div>
                  </>
                )}
                <div className="flex items-end">
                  <button
                    type="submit"
                    disabled={isInviteOver || isGmailOver || inviteNum <= 0}
                    className="w-full rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Generate Invite
                  </button>
                </div>
              </div>
            );
          })()}
        </form>

        <div className="divide-y divide-slate-800">
          {invites.length === 0 ? (
            <p className="p-4 text-center text-xs text-slate-500">No active invites.</p>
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
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                    {inv.assigned_role || "user"}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      inv.assigned_billing_status === "free"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-sky-500/15 text-sky-300"
                    }`}
                  >
                    {inv.assigned_billing_status === "free"
                      ? "Lifetime Free"
                      : `${inv.assigned_access_days || 30}d Valid`}
                  </span>
                  {(inv.assigned_max_gmails ?? 0) > 0 && (
                    <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-300">
                      {inv.assigned_max_gmails} Gmail
                    </span>
                  )}
                  {inv.expires_at && (
                    <span className="text-amber-300">
                      Link exp {new Date(inv.expires_at).toLocaleDateString()}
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

      {/* Compact User Management Table */}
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
                placeholder="Search email or UID..."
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
            const days = daysSince(u.created_at);
            return (
              <div
                key={u.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-slate-800/30"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-slate-100">{u.email}</span>
                    {u.uid_code && (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                        {u.uid_code}
                      </span>
                    )}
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
                    {(u.can_oauth_migrate || u.role === "admin") && (
                      <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-300">
                        Gmail: {u.linked_gmails_count ?? 0}/{u.role === "admin" ? "∞" : (u.max_linked_gmails ?? 1)}
                      </span>
                    )}
                    {u.social_link && /^https?:\/\//i.test(u.social_link) && (
                      <a
                        href={u.social_link}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/25"
                      >
                        <ExternalLink className="h-2.5 w-2.5" /> Social
                      </a>
                    )}
                    {u.billing_status && u.billing_status !== "free" && (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                          u.billing_status === "active"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : u.billing_status === "grace"
                              ? "bg-amber-500/20 text-amber-300"
                              : "bg-rose-500/20 text-rose-300"
                        }`}
                      >
                        {u.billing_status === "grace"
                          ? "Due (Grace)"
                          : u.billing_status === "suspended_unpaid"
                            ? "Unpaid"
                            : "Paid"}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {formatBytes(u.storage_used_bytes)} / {formatBytes(u.storage_quota_bytes)} · Joined{" "}
                    {new Date(u.created_at).toLocaleDateString()} ({days}d ago)
                    {u.next_payment_at && (
                      <span className="ml-2 text-emerald-300">
                        · Valid until {new Date(u.next_payment_at).toLocaleDateString()} (
                        {Math.max(
                          0,
                          Math.ceil((new Date(u.next_payment_at).getTime() - Date.now()) / 86400000)
                        )}
                        d left)
                      </span>
                    )}
                    {((u.wallet_balance_bdt ?? 0) > 0 || (u.lifetime_paid_bdt ?? 0) > 0) && (
                      <span className="ml-2 text-sky-300">
                        · Wallet: ৳{u.wallet_balance_bdt ?? 0} · Lifetime: ৳
                        {u.lifetime_paid_bdt ?? 0}
                      </span>
                    )}
                    {u.invited_by_email && (
                      <span className="ml-2 text-slate-500">· Invited by {u.invited_by_email}</span>
                    )}
                    {u.role === "moderator" && (
                      <span className="ml-2 text-sky-300">
                        · Mod Pool: {formatBytes(u.mod_pool_used_bytes ?? 0)} /{" "}
                        {formatBytes(u.mod_pool_limit_bytes ?? 0)}
                      </span>
                    )}
                  </p>
                </div>

                {isAdmin && (
                  <div className="flex items-center gap-2">
                    {u.billing_status === "grace" || u.billing_status === "suspended_unpaid" ? (
                      <button
                        type="button"
                        onClick={() => void handleMarkPaid(u)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                      >
                        <CreditCard className="h-3.5 w-3.5" /> Mark Paid
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => openManageModal(u)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                    >
                      <Settings2 className="h-3.5 w-3.5 text-sky-400" /> Manage
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Pending bKash Approvals (Admin only — shown in Users tab only when pending > 0) */}
      {isAdmin && pendingPayments.length > 0 && (
        <section className="rounded-xl border border-slate-800 bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
            <div className="flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-amber-400" />
              <h2 className="text-sm font-semibold text-slate-100">
                Pending bKash Approvals ({pendingPayments.length})
              </h2>
            </div>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-800"
            >
              <RefreshCw className="h-3 w-3" /> Refresh
            </button>
          </div>
          {pendingPayments.length === 0 ? (
            <p className="p-5 text-center text-xs text-slate-500">
              No pending bKash payments waiting for approval.
            </p>
          ) : (
            <div className="divide-y divide-slate-800">
              {pendingPayments.map((p) => (
                <div
                  key={p.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-100">{p.user_email}</span>
                      <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                        Claimed: {p.sent_amount_bdt || p.amount_bdt} BDT ·{" "}
                        {p.days_added > 0 ? `+${p.days_added}d (${p.amount_bdt} BDT)` : "Wallet Only"}
                      </span>
                      <code className="rounded bg-slate-950 px-2 py-0.5 text-sky-300">
                        {p.trx_id}
                      </code>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400">
                      Sender: {p.sender_phone || "N/A"}
                      {p.payment_time ? ` · User Time: ${p.payment_time}` : ""} · Submitted:{" "}
                      {new Date(p.created_at).toLocaleString()}
                      {p.sms_amount_bdt != null && (
                        <span className="ml-2 text-emerald-300">
                          · SMS Arrived: {p.sms_amount_bdt} BDT from {p.sms_sender || "?"} (
                          {p.sms_time || "time N/A"})
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {p.proof_drive_file_id && (
                      <button
                        type="button"
                        onClick={() => void handleViewProof(p.id)}
                        className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1.5 font-medium text-sky-300 hover:bg-sky-500/20"
                      >
                        View Proof
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyPaymentId === p.id}
                      onClick={() => void handleApprovePending(p)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      Approve &amp; Release
                    </button>
                    <button
                      type="button"
                      disabled={busyPaymentId === p.id}
                      onClick={() => void handleRejectPending(p)}
                      className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                    >
                      Reject
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Proof Image Lightbox */}
      {proofPreviewUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => {
            URL.revokeObjectURL(proofPreviewUrl);
            setProofPreviewUrl(null);
          }}
        >
          <div
            className="relative max-h-[90vh] max-w-2xl overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 p-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between text-xs text-slate-300">
              <span className="font-semibold">bKash Payment Screenshot Proof</span>
              <button
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(proofPreviewUrl);
                  setProofPreviewUrl(null);
                }}
                className="rounded p-1 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={proofPreviewUrl}
              alt="Payment Proof"
              className="max-h-[78vh] w-auto rounded-lg object-contain"
            />
          </div>
        </div>
      )}

      {/* Close Users & Invites branch */}
      </>
      ) : null}

      {/* Coupons & bKash Personal & Termux SMS Auto-Verifier Settings */}
      {isAdmin && adminSubTab === "settings" && (
        <div className="space-y-5">
          <AdminBackupPanel />
          <AdminMasterDrivesPanel onChanged={() => void loadAll()} />
          <AdminOAuthAppsPanel onChanged={() => void loadAll()} />
          <AdminCouponsPanel />
        <section className="rounded-xl border border-slate-800 bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
            <div className="flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-pink-400" />
              <h2 className="text-sm font-semibold text-slate-100">
                bKash Payment Portal &amp; Termux SMS Auto-Verifier
              </h2>
            </div>
          </div>

          <form onSubmit={handleSaveBillingSettings} className="space-y-4 p-4 text-xs">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block font-medium text-slate-300">
                  Personal bKash Number (Send Money)
                </label>
                <input
                  type="text"
                  value={bkashNumber}
                  onChange={(e) => setBkashNumber(e.target.value)}
                  placeholder="01XXXXXXXXX"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-300">
                  Termux Webhook Secret (X-Webhook-Secret)
                </label>
                <div className="mt-1 flex items-center gap-2">
                  <code className="flex-1 truncate rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-emerald-300">
                    {webhookSecret || "Generating..."}
                  </code>
                  <button
                    type="button"
                    onClick={() => {
                      if (!webhookSecret) return;
                      void navigator.clipboard.writeText(webhookSecret);
                      setSecretCopied(true);
                      setTimeout(() => setSecretCopied(false), 1500);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-2 text-slate-200 hover:bg-slate-800"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {secretCopied ? "Copied!" : "Copy"}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  Webhook URL: <code className="text-sky-300">{API_BASE}/webhooks/bkash-sms</code>
                </p>
              </div>
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <label className="block font-medium text-slate-300">
                  Dynamic Subscription Plans (Label, Days &amp; BDT)
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setBillingPlans((prev) => [
                      ...prev,
                      { label: "Custom Plan", days: 30, amount_bdt: 100 },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20"
                >
                  + Add Plan
                </button>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                {billingPlans.map((p, idx) => (
                  <div
                    key={idx}
                    className="space-y-2 rounded-lg border border-slate-800 bg-slate-950 p-3"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <input
                        type="text"
                        required
                        value={p.label}
                        onChange={(e) => {
                          const val = e.target.value;
                          setBillingPlans((prev) =>
                            prev.map((item, j) => (j === idx ? { ...item, label: val } : item))
                          );
                        }}
                        placeholder="Plan Name"
                        className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-semibold text-slate-100"
                      />
                      {billingPlans.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setBillingPlans((prev) => prev.filter((_, j) => j !== idx))
                          }
                          title="Remove Plan"
                          className="rounded border border-rose-500/30 p-1 text-rose-400 hover:bg-rose-500/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <span className="text-[10px] text-slate-500">Days</span>
                        <input
                          type="number"
                          min={1}
                          required
                          value={p.days}
                          onChange={(e) => {
                            const val = Math.max(1, Number(e.target.value) || 1);
                            setBillingPlans((prev) =>
                              prev.map((item, j) => (j === idx ? { ...item, days: val } : item))
                            );
                          }}
                          className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                        />
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-500">Price (BDT)</span>
                        <input
                          type="number"
                          min={1}
                          required
                          value={p.amount_bdt}
                          onChange={(e) => {
                            const val = Math.max(1, Number(e.target.value) || 1);
                            setBillingPlans((prev) =>
                              prev.map((item, j) =>
                                j === idx ? { ...item, amount_bdt: val } : item
                              )
                            );
                          }}
                          className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingBilling}
                className="rounded-lg bg-pink-600 px-4 py-1.5 font-semibold text-white hover:bg-pink-500 disabled:opacity-50"
              >
                {savingBilling ? "Saving..." : "Save bKash Settings"}
              </button>
            </div>
          </form>
        </section>
        </div>
      )}

      {/* Manage User Details Modal */}
      {managedUser && isAdmin && (() => {
        const maxUserQuotaGB = stats
          ? Math.floor((managedUser.storage_quota_bytes + stats.available_pool_bytes) / 1073741824)
          : 0;
        const maxModPoolGB = stats
          ? Math.floor(
              ((managedUser.mod_pool_limit_bytes ?? 0) + stats.available_pool_bytes) / 1073741824
            )
          : 0;
        const isQuotaOverMax = Boolean(stats) && (Number(modalQuotaGB) || 0) > maxUserQuotaGB;
        const isModPoolOverMax =
          managedUser.role === "moderator" &&
          Boolean(stats) &&
          (Number(modalModPoolGB) || 0) > maxModPoolGB;

        return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <form
            onSubmit={handleSaveModal}
            className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">{managedUser.email}</h3>
                <p className="text-xs text-slate-400">
                  Joined {new Date(managedUser.created_at).toLocaleDateString()} (
                  {daysSince(managedUser.created_at)} days ago)
                  {managedUser.invited_by_email ? ` · Invited by ${managedUser.invited_by_email}` : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setManagedUser(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Modal Tabs: Account Settings | Payment Details */}
            <div className="grid grid-cols-2 gap-1 border-b border-slate-800 bg-slate-950/60 px-5 py-2 text-xs">
              <button
                type="button"
                onClick={() => setModalTab("settings")}
                className={`rounded-lg py-1.5 font-semibold transition ${
                  modalTab === "settings"
                    ? "bg-sky-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Account Settings
              </button>
              <button
                type="button"
                onClick={() => setModalTab("payments")}
                className={`rounded-lg py-1.5 font-semibold transition ${
                  modalTab === "payments"
                    ? "bg-emerald-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Payment Details ({modalPayments.length})
              </button>
            </div>

            {modalTab === "payments" ? (
              <div className="flex-1 space-y-3 overflow-y-auto p-5 text-xs">
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                    <p className="text-[11px] text-slate-400">Wallet</p>
                    <p className="mt-0.5 text-sm font-bold text-sky-300">
                      ৳{managedUser.wallet_balance_bdt ?? 0}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                    <p className="text-[11px] text-slate-400">Lifetime Paid</p>
                    <p className="mt-0.5 text-sm font-bold text-emerald-300">
                      ৳{managedUser.lifetime_paid_bdt ?? 0}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5">
                    <p className="text-[11px] text-slate-400">Records</p>
                    <p className="mt-0.5 text-sm font-bold text-slate-100">
                      {modalPayments.length}
                    </p>
                  </div>
                </div>

                {modalPayments.length === 0 ? (
                  <p className="p-6 text-center text-slate-500">No payment transactions yet.</p>
                ) : (
                  <div className="space-y-2">
                    {modalPayments.map((p) => {
                      const amt = p.sent_amount_bdt || p.amount_bdt || 0;
                      return (
                        <div
                          key={p.id}
                          className="rounded-xl border border-slate-800 bg-slate-950 p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-bold text-emerald-300">৳{amt}</span>
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                                {p.days_added > 0 ? `Sub +${p.days_added}d` : "Wallet Deposit"}
                              </span>
                              {p.trx_id && (
                                <code className="rounded bg-slate-900 px-1.5 py-0.5 text-sky-300">
                                  {p.trx_id}
                                </code>
                              )}
                              {p.coupon_code && (
                                <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-300">
                                  {p.coupon_code} (-৳{p.discount_bdt ?? 0})
                                </span>
                              )}
                            </div>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                p.status === "verified"
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : p.status === "rejected"
                                    ? "bg-rose-500/15 text-rose-300"
                                    : "bg-amber-500/20 text-amber-300"
                              }`}
                            >
                              {p.status}
                            </span>
                          </div>
                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                            <span>
                              {p.method}
                              {p.sender_phone ? ` · From ${p.sender_phone}` : ""}
                              {p.approved_by ? ` · By ${p.approved_by}` : ""} ·{" "}
                              {new Date(p.created_at).toLocaleString()}
                            </span>
                            {p.proof_drive_file_id && (
                              <button
                                type="button"
                                onClick={() => void handleViewProof(p.id)}
                                className="rounded border border-sky-500/40 px-2 py-0.5 text-sky-300 hover:bg-sky-500/10"
                              >
                                View Proof
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
            <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
              {error && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-300">
                  {error}
                </div>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <div className="flex items-center justify-between">
                    <label className="block font-medium text-slate-300">Storage Quota (GB)</label>
                    {stats && (
                      <span className={isQuotaOverMax ? "text-rose-400" : "text-slate-400"}>
                        Max allowed: {maxUserQuotaGB} GB
                      </span>
                    )}
                  </div>
                  <input
                    type="number"
                    min={1}
                    value={modalQuotaGB}
                    onChange={(e) => setModalQuotaGB(e.target.value)}
                    className={`mt-1 w-full rounded-lg border bg-slate-950 px-3 py-2 text-slate-100 ${
                      isQuotaOverMax ? "border-rose-500 text-rose-300" : "border-slate-700"
                    }`}
                  />
                  {isQuotaOverMax && (
                    <p className="mt-1 text-[11px] text-rose-400">
                      Exceeds available Drive pool ({maxUserQuotaGB} GB max).
                    </p>
                  )}
                </div>
                {managedUser.role === "moderator" && (
                  <div>
                    <div className="flex items-center justify-between">
                      <label className="block font-medium text-sky-300">
                        Moderator Invite Pool (GB)
                      </label>
                      {stats && (
                        <span className={isModPoolOverMax ? "text-rose-400" : "text-slate-400"}>
                          Max: {maxModPoolGB} GB
                        </span>
                      )}
                    </div>
                    <input
                      type="number"
                      min={0}
                      value={modalModPoolGB}
                      onChange={(e) => setModalModPoolGB(e.target.value)}
                      className={`mt-1 w-full rounded-lg border bg-slate-950 px-3 py-2 text-slate-100 ${
                        isModPoolOverMax ? "border-rose-500 text-rose-300" : "border-sky-500/40"
                      }`}
                    />
                    {isModPoolOverMax && (
                      <p className="mt-1 text-[11px] text-rose-400">
                        Exceeds available Drive pool ({maxModPoolGB} GB max).
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block font-medium text-slate-300">Contact Phone / WhatsApp</label>
                  <input
                    type="text"
                    value={modalPhone}
                    onChange={(e) => setModalPhone(e.target.value)}
                    placeholder="+8801..."
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-300">Social Profile (FB / Insta)</label>
                  <div className="mt-1 flex gap-1.5">
                    <input
                      type="url"
                      value={modalSocialLink}
                      onChange={(e) => setModalSocialLink(e.target.value)}
                      placeholder="https://facebook.com/..."
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                    />
                    {modalSocialLink.trim() && (
                      <a
                        href={
                          /^https?:\/\//i.test(modalSocialLink.trim())
                            ? modalSocialLink.trim()
                            : `https://${modalSocialLink.trim()}`
                        }
                        target="_blank"
                        rel="noreferrer"
                        title="Open user profile"
                        className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-2 text-sky-300 hover:bg-sky-500/20"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-300">Next Payment Date</label>
                <input
                  type="date"
                  value={modalNextPayment}
                  onChange={(e) => setModalNextPayment(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-300">Plan Mode</label>
                <select
                  value={modalBillingStatus}
                  onChange={(e) => setModalBillingStatus(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                >
                  <option value="free">Free Plan (No Expiry)</option>
                  <option value="active">Paid Plan (Auto-Suspend after Next Payment Date)</option>
                </select>
                <p className="mt-1 text-[11px] text-slate-500">
                  Account stays suspended if unpaid past Next Payment Date.
                </p>
              </div>

              {isAdmin && managedUser.role !== "admin" && (() => {
                const d = Number.parseInt(offlineDays, 10) || 0;
                const amt = Number.parseInt(offlineAmount, 10) || 0;
                const hasAction = d > 0 || amt > 0;
                const btnLabel = !hasAction
                  ? "Enter Days or BDT"
                  : d > 0 && amt > 0
                    ? `+ Add ${d} Days & ৳${amt} Wallet`
                    : d > 0
                      ? `+ Add ${d} Days`
                      : `+ Credit ৳${amt} Wallet`;
                const confirmMsg =
                  d > 0 && amt > 0
                    ? `Add +${d} access days AND credit ৳${amt} BDT to ${managedUser.email}'s Wallet${offlineRef.trim() ? ` (Ref: ${offlineRef.trim()})` : ""}?`
                    : d > 0
                      ? `Extend access by +${d} days for ${managedUser.email}${offlineRef.trim() ? ` (Ref: ${offlineRef.trim()})` : ""}?`
                      : `Credit ৳${amt} BDT to ${managedUser.email}'s Wallet (no access days added)${offlineRef.trim() ? ` (Ref: ${offlineRef.trim()})` : ""}?`;
                return (
                  <div className="space-y-2.5 rounded-xl border border-emerald-500/25 bg-emerald-950/15 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <label className="block font-semibold text-emerald-300">
                        Offline Payment / Credit Wallet / Access Days
                      </label>
                      <span className="text-[11px] text-slate-400">
                        Fill Days, Wallet BDT, or both
                      </span>
                    </div>
                    <div className="grid gap-2.5 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-[11px] text-slate-400">Add Days (optional)</label>
                        <input
                          type="number"
                          min={0}
                          value={offlineDays}
                          onChange={(e) => setOfflineDays(e.target.value)}
                          placeholder="e.g. 30"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-slate-400">Add Wallet BDT (optional)</label>
                        <input
                          type="number"
                          min={0}
                          value={offlineAmount}
                          onChange={(e) => setOfflineAmount(e.target.value)}
                          placeholder="e.g. 100"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] text-slate-400">Method / Reference</label>
                        <input
                          type="text"
                          value={offlineRef}
                          onChange={(e) => setOfflineRef(e.target.value)}
                          placeholder="e.g. Cash / Hand"
                          className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                        />
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!hasAction}
                      onClick={() => {
                        if (!hasAction) return;
                        setConfirmState({
                          title: btnLabel.replace(/^\+ /, "") + "?",
                          message: confirmMsg,
                          confirmLabel: btnLabel.replace(/^\+ /, ""),
                          onConfirm: () => {
                            setConfirmState(null);
                            void handleMarkPaid(managedUser, Math.max(0, d), Math.max(0, amt), offlineRef.trim() || "OFFLINE-CASH").then(() => {
                              setOfflineDays("");
                              setOfflineAmount("");
                              setOfflineRef("");
                            });
                          },
                        });
                      }}
                      className="rounded-lg bg-emerald-600 px-3.5 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      {btnLabel}
                    </button>
                  </div>
                );
              })()}

              <div>
                <label className="block font-medium text-slate-300">Admin Notes</label>
                <textarea
                  rows={2}
                  value={modalNotes}
                  onChange={(e) => setModalNotes(e.target.value)}
                  placeholder="bKash number, plan notes, etc."
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
                />
              </div>

              {modalPayments.length > 0 && (
                <div>
                  <label className="mb-1 block font-medium text-slate-300">
                    Recent Payment History
                  </label>
                  <div className="max-h-28 space-y-1 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-2">
                    {modalPayments.map((p) => (
                      <div
                        key={p.id}
                        className="flex items-center justify-between text-[11px] text-slate-300"
                      >
                        <span>
                          {(p.sent_amount_bdt || p.amount_bdt) > 0
                            ? `৳${p.sent_amount_bdt || p.amount_bdt} · `
                            : ""}
                          {p.days_added > 0 ? `+${p.days_added}d` : "Wallet"} ·{" "}
                          <code className="text-sky-300">{p.trx_id}</code> ({p.method})
                        </span>
                        <span
                          className={
                            p.status === "verified" ? "text-emerald-400" : "text-amber-300"
                          }
                        >
                          {p.status} · {new Date(p.created_at).toLocaleDateString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {managedUser.id !== currentAdminId && (
                <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-3">
                  <select
                    value={managedUser.role}
                    onChange={(e) => void handleRoleChange(managedUser.id, e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-200"
                  >
                    <option value="user">Role: User</option>
                    <option value="moderator">Role: Moderator</option>
                    <option value="admin">Role: Admin</option>
                  </select>

                  {managedUser.role === "admin" ? (
                    <span className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1.5 font-medium text-cyan-300">
                      Gmail OAuth: Unlimited (∞)
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleToggleOAuthMigrate(managedUser)}
                        className={`rounded-lg border px-2.5 py-1.5 font-medium ${
                          managedUser.can_oauth_migrate
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                            : "border-slate-700 text-slate-400 hover:bg-slate-800"
                        }`}
                      >
                        Gmail OAuth: {managedUser.can_oauth_migrate ? "ON" : "OFF"}
                      </button>

                      {managedUser.can_oauth_migrate && (() => {
                        const rem = stats?.gmail_pool_remaining ?? 0;
                        const curUnlinked = Math.max(
                          0,
                          (managedUser.max_linked_gmails ?? 1) - (managedUser.linked_gmails_count ?? 0)
                        );
                        const maxGmailForUser = (managedUser.linked_gmails_count ?? 0) + curUnlinked + rem;
                        const overGmail = (Number.parseInt(modalMaxGmails, 10) || 0) > maxGmailForUser;
                        return (
                          <div className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1">
                            <span className="text-[11px] text-slate-400">
                              Max Gmails ({managedUser.linked_gmails_count ?? 0} used · {rem} free in pool):
                            </span>
                            <input
                              type="number"
                              min={0}
                              max={maxGmailForUser}
                              value={modalMaxGmails}
                              onChange={(e) => setModalMaxGmails(e.target.value)}
                              className={`w-14 rounded border bg-slate-900 px-1.5 py-0.5 text-center text-xs outline-none ${
                                overGmail ? "border-rose-500 text-rose-300" : "border-slate-700 text-slate-100"
                              }`}
                            />
                          </div>
                        );
                      })()}
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleCreateResetLink(managedUser)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-sky-300 hover:bg-slate-800"
                  >
                    {resetCopiedId === managedUser.id ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-emerald-400" /> Copied
                      </>
                    ) : (
                      <>
                        <KeyRound className="h-3.5 w-3.5" /> Reset PW Link
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleToggleActive(managedUser)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 ${
                      managedUser.is_active
                        ? "border-slate-700 text-amber-300 hover:bg-slate-800"
                        : "border-emerald-500/40 text-emerald-300 hover:bg-slate-800"
                    }`}
                  >
                    {managedUser.is_active ? (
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
                    onClick={() => void handleDeleteUser(managedUser)}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-rose-300 hover:bg-rose-500/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Delete
                  </button>
                </div>
              )}
            </div>
            )}

            <div className="flex items-center justify-end gap-2 border-t border-slate-800 px-5 py-3">
              <button
                type="button"
                onClick={() => setManagedUser(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingModal || isQuotaOverMax || isModPoolOverMax}
                className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {savingModal ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </form>
        </div>
        );
      })()}

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title || ""}
        message={confirmState?.message || ""}
        confirmLabel={confirmState?.confirmLabel}
        variant={confirmState?.variant}
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
}
