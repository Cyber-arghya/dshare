"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Clock,
  CreditCard,
  RefreshCw,
  Trophy,
  Wallet,
  X,
  XCircle,
} from "lucide-react";
import { apiFetch, ensureApiBase, getToken } from "@/lib/api";
import { ConfirmDialog } from "@/components/ConfirmDialog";

interface FinanceLedgerItem {
  id: string;
  user_id: string;
  user_email: string;
  days_added: number;
  amount_bdt: number;
  sent_amount_bdt?: number;
  wallet_credited_bdt?: number;
  method: string;
  payment_type: string;
  coupon_code?: string | null;
  discount_bdt?: number;
  trx_id?: string | null;
  sender_phone?: string | null;
  payment_time?: string | null;
  proof_drive_file_id?: string | null;
  approved_by?: string | null;
  status: string;
  created_at: string;
  sms_amount_bdt?: number | null;
  sms_sender?: string | null;
  sms_time?: string | null;
}

interface LeaderboardEntry {
  user_id: string;
  email: string;
  lifetime_paid_bdt: number;
  purchased_bdt: number;
  purchase_count: number;
  wallet_balance_bdt: number;
  billing_status: string;
  next_payment_at?: string | null;
}

interface FinanceSummary {
  total_lifetime_revenue_bdt: number;
  total_purchased_bdt: number;
  total_purchase_count: number;
  total_wallet_balance_bdt: number;
  pending_count: number;
  approved_count: number;
  rejected_count: number;
  leaderboard: LeaderboardEntry[];
  ledger: FinanceLedgerItem[];
}

function daysRemaining(iso?: string | null): number | null {
  if (!iso) return null;
  const diff = new Date(iso).getTime() - Date.now();
  return Math.max(0, Math.ceil(diff / 86400000));
}

export function AdminFinancePanel({ onChanged }: { onChanged?: () => void }) {
  const [summary, setSummary] = useState<FinanceSummary | null>(null);
  const [statusFilter, setStatusFilter] = useState<"all" | "pending" | "verified" | "rejected">("all");
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [proofUrl, setProofUrl] = useState<string | null>(null);
  const [reviewItem, setReviewItem] = useState<FinanceLedgerItem | null>(null);
  const [rejectTarget, setRejectTarget] = useState<FinanceLedgerItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadFinance = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<FinanceSummary>(
        `/admin/finance/summary?status=${encodeURIComponent(statusFilter)}`
      );
      setSummary(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    void loadFinance();
  }, [loadFinance]);

  const handleApprove = async (p: FinanceLedgerItem) => {
    setBusyId(p.id);
    setError(null);
    try {
      await apiFetch(`/admin/payments/${p.id}/approve`, { method: "POST" });
      setNotice(`Approved ${p.trx_id || p.id} for ${p.user_email}.`);
      await loadFinance();
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (p: FinanceLedgerItem) => {
    setBusyId(p.id);
    setError(null);
    try {
      await apiFetch(`/admin/payments/${p.id}/reject`, { method: "POST" });
      setNotice(`Rejected ${p.trx_id || p.id}.`);
      await loadFinance();
      onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const handleViewProof = async (id: string) => {
    setError(null);
    try {
      const base = await ensureApiBase();
      const token = getToken();
      const res = await fetch(`${base}/admin/payments/${id}/proof`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) throw new Error("Failed to load screenshot proof.");
      setProofUrl(URL.createObjectURL(await res.blob()));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (loading && !summary) {
    return <p className="p-6 text-center text-xs text-slate-400">Loading finance telemetry...</p>;
  }

  return (
    <div className="space-y-5">
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-200">
          {notice}
        </div>
      )}

      {/* KPI Row */}
      {summary && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-1.5 text-xs text-slate-400">
              <CreditCard className="h-4 w-4 text-emerald-400" /> Lifetime Revenue
            </div>
            <p className="mt-2 text-2xl font-bold text-emerald-300">
              ৳{summary.total_lifetime_revenue_bdt}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-1.5 text-xs text-slate-400">
              <Trophy className="h-4 w-4 text-indigo-400" /> Total Purchased
            </div>
            <p className="mt-2 text-2xl font-bold text-indigo-300">
              ৳{summary.total_purchased_bdt}
            </p>
            <p className="text-[11px] text-slate-400">
              {summary.total_purchase_count} plans bought
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-1.5 text-xs text-slate-400">
              <Wallet className="h-4 w-4 text-sky-400" /> Total User Wallets
            </div>
            <p className="mt-2 text-2xl font-bold text-sky-300">
              ৳{summary.total_wallet_balance_bdt}
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-1.5 text-xs text-slate-400">
              <Clock className="h-4 w-4 text-amber-400" /> Pending
            </div>
            <p className="mt-2 text-2xl font-bold text-amber-300">{summary.pending_count}</p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
            <div className="flex items-center gap-1.5 text-xs text-slate-400">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" /> Approved
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-100">{summary.approved_count}</p>
          </div>
          <div className="col-span-2 rounded-xl border border-slate-800 bg-slate-900 p-4 lg:col-span-1">
            <div className="flex items-center gap-1.5 text-xs text-slate-400">
              <XCircle className="h-4 w-4 text-rose-400" /> Rejected
            </div>
            <p className="mt-2 text-2xl font-bold text-rose-300">{summary.rejected_count}</p>
          </div>
        </div>
      )}

      {/* Filterable Payment Ledger */}
      <section className="rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-100">Payment Monitoring Ledger</h2>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {(["all", "pending", "verified", "rejected"] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded-lg px-2.5 py-1 capitalize ${
                  statusFilter === st
                    ? "bg-sky-600 font-semibold text-white"
                    : "border border-slate-700 text-slate-300 hover:bg-slate-800"
                }`}
              >
                {st === "verified" ? "Approved" : st}
              </button>
            ))}
            <button
              type="button"
              onClick={() => void loadFinance()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-slate-300 hover:bg-slate-800"
            >
              <RefreshCw className="h-3 w-3" /> Refresh
            </button>
          </div>
        </div>

        <div className="divide-y divide-slate-800">
          {!summary || summary.ledger.length === 0 ? (
            <p className="p-6 text-center text-xs text-slate-500">No payments in this filter.</p>
          ) : (
            summary.ledger.map((p) => (
              <div
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-100">{p.user_email}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                      {p.payment_type === "wallet_topup"
                        ? "Wallet Deposit"
                        : p.payment_type === "subscription"
                          ? `Sub +${p.days_added}d`
                          : p.method}
                    </span>
                    <span className="font-semibold text-emerald-300">
                      ৳{p.sent_amount_bdt || p.amount_bdt}
                    </span>
                    {p.coupon_code && (
                      <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 text-[10px] text-indigo-300">
                        {p.coupon_code} (-৳{p.discount_bdt ?? 0})
                      </span>
                    )}
                    {p.trx_id && (
                      <code className="rounded bg-slate-950 px-1.5 py-0.5 text-sky-300">
                        {p.trx_id}
                      </code>
                    )}
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                        p.status === "verified"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : p.status === "rejected"
                            ? "bg-rose-500/15 text-rose-300"
                            : "bg-amber-500/20 text-amber-300"
                      }`}
                    >
                      {p.status === "verified" ? "Approved" : p.status}
                    </span>
                    {p.approved_by && (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                        by {p.approved_by}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {p.sender_phone ? `Sender: ${p.sender_phone} · ` : ""}
                    {p.payment_time ? `User Time: ${p.payment_time} · ` : ""}
                    {new Date(p.created_at).toLocaleString()}
                    {p.sms_amount_bdt != null && (
                      <span className="ml-2 text-emerald-300">
                        · SMS: ৳{p.sms_amount_bdt} from {p.sms_sender || "?"} ({p.sms_time || "N/A"})
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setReviewItem(p);
                      if (p.proof_drive_file_id) {
                        void handleViewProof(p.id);
                      }
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
                  >
                    Review
                  </button>
                  {p.proof_drive_file_id && (
                    <button
                      type="button"
                      onClick={() => void handleViewProof(p.id)}
                      className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-sky-300 hover:bg-sky-500/20"
                    >
                      View Proof
                    </button>
                  )}
                  {p.status === "pending" && (
                    <button
                      type="button"
                      disabled={busyId === p.id}
                      onClick={() => void handleApprove(p)}
                      className="rounded-lg bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      Approve
                    </button>
                  )}
                  {p.status !== "rejected" && (
                    <button
                      type="button"
                      disabled={busyId === p.id}
                      onClick={() => setRejectTarget(p)}
                      className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                    >
                      {p.status === "verified" ? "Revoke / Reject" : "Reject"}
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Most Paid Users Leaderboard */}
      <section className="rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3">
          <Trophy className="h-4 w-4 text-amber-400" />
          <h2 className="text-sm font-semibold text-slate-100">
            Most Paid Users &amp; Wallet Balances
          </h2>
        </div>
        <div className="divide-y divide-slate-800">
          {!summary || summary.leaderboard.length === 0 ? (
            <p className="p-6 text-center text-xs text-slate-500">No paid user activity yet.</p>
          ) : (
            summary.leaderboard.map((u, idx) => {
              const left = daysRemaining(u.next_payment_at);
              return (
                <div
                  key={u.user_id}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs"
                >
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-slate-800 text-[11px] font-bold text-amber-300">
                      #{idx + 1}
                    </span>
                    <div>
                      <p className="font-semibold text-slate-100">{u.email}</p>
                      <p className="text-[11px] text-slate-400">
                        Status: <span className="uppercase">{u.billing_status}</span>
                        {u.next_payment_at && left !== null
                          ? ` · Valid until ${new Date(u.next_payment_at).toLocaleDateString()} (${left}d left)`
                          : ""}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-emerald-500/15 px-2 py-1 font-semibold text-emerald-300">
                      Paid: ৳{u.lifetime_paid_bdt}
                    </span>
                    <span className="rounded bg-indigo-500/15 px-2 py-1 font-semibold text-indigo-300">
                      Purchased: ৳{u.purchased_bdt} ({u.purchase_count}×)
                    </span>
                    <span className="rounded bg-sky-500/15 px-2 py-1 font-semibold text-sky-300">
                      Wallet: ৳{u.wallet_balance_bdt}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Review Payment Modal */}
      {reviewItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => {
            setReviewItem(null);
            if (proofUrl) {
              URL.revokeObjectURL(proofUrl);
              setProofUrl(null);
            }
          }}
        >
          <div
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-4 text-xs text-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
              <span className="text-sm font-semibold">Review Payment</span>
              <button
                type="button"
                onClick={() => {
                  setReviewItem(null);
                  if (proofUrl) {
                    URL.revokeObjectURL(proofUrl);
                    setProofUrl(null);
                  }
                }}
                className="rounded p-1 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 space-y-1.5">
              <p><span className="text-slate-400">User:</span> {reviewItem.user_email}</p>
              <p><span className="text-slate-400">Amount:</span> ৳{reviewItem.amount_bdt} · {reviewItem.method} ({reviewItem.payment_type})</p>
              <p><span className="text-slate-400">Status:</span> <span className="font-semibold uppercase">{reviewItem.status === "verified" ? "Approved" : reviewItem.status}</span>{reviewItem.approved_by ? ` · by ${reviewItem.approved_by}` : ""}</p>
              {reviewItem.trx_id && <p><span className="text-slate-400">TrxID:</span> <span className="font-mono text-sky-300">{reviewItem.trx_id}</span></p>}
              {reviewItem.sender_phone && <p><span className="text-slate-400">Sender:</span> {reviewItem.sender_phone}</p>}
              {reviewItem.sms_amount_bdt && <p className="text-emerald-300">SMS Matched: ৳{reviewItem.sms_amount_bdt} from {reviewItem.sms_sender}</p>}
            </div>
            {proofUrl && (
              <div className="mt-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={proofUrl} alt="Proof" className="max-h-72 w-full rounded-lg border border-slate-800 object-contain" />
              </div>
            )}
            <div className="mt-4 flex justify-end gap-2 border-t border-slate-800 pt-3">
              {reviewItem.status === "pending" && (
                <button
                  type="button"
                  disabled={busyId === reviewItem.id}
                  onClick={() => {
                    const target = reviewItem;
                    setReviewItem(null);
                    void handleApprove(target);
                  }}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500"
                >
                  Approve
                </button>
              )}
              {reviewItem.status !== "rejected" && (
                <button
                  type="button"
                  disabled={busyId === reviewItem.id}
                  onClick={() => {
                    const target = reviewItem;
                    setReviewItem(null);
                    setRejectTarget(target);
                  }}
                  className="rounded-lg bg-rose-600 px-3 py-1.5 font-semibold text-white hover:bg-rose-500"
                >
                  {reviewItem.status === "verified" ? "Revoke & Reject" : "Reject"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {proofUrl && !reviewItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => {
            URL.revokeObjectURL(proofUrl);
            setProofUrl(null);
          }}
        >
          <div
            className="relative max-h-[90vh] max-w-2xl overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 p-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between text-xs text-slate-300">
              <span className="font-semibold">Payment Proof Screenshot</span>
              <button
                type="button"
                onClick={() => {
                  URL.revokeObjectURL(proofUrl);
                  setProofUrl(null);
                }}
                className="rounded p-1 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={proofUrl}
              alt="Payment Proof"
              className="max-h-[78vh] w-auto rounded-lg object-contain"
            />
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(rejectTarget)}
        title={rejectTarget?.status === "verified" ? "Revoke & Reject Approved Payment?" : "Reject Payment?"}
        message={
          rejectTarget?.status === "verified"
            ? `Revoke ৳${rejectTarget.amount_bdt} for ${rejectTarget.user_email} and mark as rejected?`
            : `Reject ৳${rejectTarget?.amount_bdt ?? 0} payment (${rejectTarget?.trx_id || rejectTarget?.id})?`
        }
        confirmLabel={rejectTarget?.status === "verified" ? "Revoke & Reject" : "Reject"}
        variant="danger"
        onCancel={() => setRejectTarget(null)}
        onConfirm={() => {
          if (rejectTarget) {
            const target = rejectTarget;
            setRejectTarget(null);
            void handleReject(target);
          }
        }}
      />
    </div>
  );
}
