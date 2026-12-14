"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Clock,
  CreditCard,
  RefreshCw,
  Wallet,
  XCircle,
} from "lucide-react";
import { apiFetch, User } from "@/lib/api";
import type { BillingPlan, PaymentItem } from "@/components/BillingModal";

export function BillingPanel({
  user,
  onOpenPayModal,
  onUpdated,
}: {
  user: User;
  onOpenPayModal: () => void;
  onUpdated: () => void;
}) {
  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [payments, setPayments] = useState<PaymentItem[]>([]);
  const [walletBDT, setWalletBDT] = useState<number>(user.wallet_balance_bdt ?? 0);
  const [selectedPlanIdx, setSelectedPlanIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [payingWallet, setPayingWallet] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<{
        plans: BillingPlan[];
        payments: PaymentItem[];
        wallet_balance_bdt?: number;
      }>("/billing/config");
      setPlans(res.plans || []);
      setPayments(res.payments || []);
      if (typeof res.wallet_balance_bdt === "number") {
        setWalletBDT(res.wallet_balance_bdt);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activePlan = plans[selectedPlanIdx];
  const canPayWallet = Boolean(activePlan && walletBDT >= activePlan.amount_bdt);

  const handlePayFromWallet = async () => {
    if (!activePlan || !canPayWallet) return;
    setPayingWallet(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch("/billing/pay-wallet", {
        method: "POST",
        body: JSON.stringify({
          days: activePlan.days,
          amount_bdt: activePlan.amount_bdt,
        }),
      });
      setNotice(
        `Paid ${activePlan.amount_bdt} BDT from Wallet! Added +${activePlan.days} days to your vault.`
      );
      onUpdated();
      await loadData();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setPayingWallet(false);
    }
  };

  const pendingCount = payments.filter((p) => p.status === "pending").length;
  const verifiedCount = payments.filter((p) => p.status === "verified").length;
  const rejectedCount = payments.filter((p) => p.status === "rejected").length;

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

      {/* Summary Cards */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Wallet className="h-4 w-4 text-emerald-400" /> Wallet Balance
          </div>
          <p className="mt-2 text-2xl font-bold text-emerald-300">৳{walletBDT} BDT</p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            Extra bKash payments auto-credit here for future bills
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <CreditCard className="h-4 w-4 text-sky-400" /> Subscription Status
          </div>
          <p className="mt-2 text-xl font-bold uppercase text-slate-100">
            {user.billing_status || "free"}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-400">
            {user.next_payment_at
              ? `Valid until ${new Date(user.next_payment_at).toLocaleDateString()}`
              : "No expiry"}
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Payment Requests</span>
            <button
              type="button"
              onClick={() => void loadData()}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800"
            >
              <RefreshCw className="h-3 w-3" /> Refresh
            </button>
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2 text-xs">
            <span className="rounded bg-amber-500/15 px-2 py-0.5 font-medium text-amber-300">
              {pendingCount} Pending
            </span>
            <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-medium text-emerald-300">
              {verifiedCount} Approved
            </span>
            <span className="rounded bg-rose-500/15 px-2 py-0.5 font-medium text-rose-300">
              {rejectedCount} Rejected
            </span>
          </div>
        </div>
      </div>

      {/* Renew / Pay from Wallet or bKash */}
      <section className="rounded-xl border border-slate-800 bg-slate-900 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-100">Renew / Pay Subscription</h2>
          <button
            type="button"
            onClick={onOpenPayModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-pink-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-pink-500"
          >
            <CreditCard className="h-3.5 w-3.5" /> Pay via bKash
          </button>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {plans.map((p, idx) => (
            <button
              key={p.days}
              type="button"
              onClick={() => setSelectedPlanIdx(idx)}
              className={`rounded-xl border p-2.5 text-left text-xs transition ${
                selectedPlanIdx === idx
                  ? "border-emerald-400 bg-emerald-500/15 text-emerald-200"
                  : "border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500"
              }`}
            >
              <p className="font-semibold">{p.label}</p>
              <p className="mt-0.5 text-[11px] text-slate-400">{p.amount_bdt} BDT</p>
            </button>
          ))}
        </div>

        {activePlan && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs">
            <span className="text-slate-300">
              Selected: <strong>{activePlan.label}</strong> ({activePlan.amount_bdt} BDT)
            </span>
            <button
              type="button"
              disabled={!canPayWallet || payingWallet}
              onClick={() => void handlePayFromWallet()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Wallet className="h-3.5 w-3.5" />
              {payingWallet
                ? "Processing..."
                : canPayWallet
                  ? `Pay from Wallet (৳${activePlan.amount_bdt})`
                  : `Wallet Low (Need ৳${activePlan.amount_bdt})`}
            </button>
          </div>
        )}
      </section>

      {/* Payment Verification Status & History */}
      <section className="rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-100">
            Payment Verification Status &amp; History
          </h2>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>

        {loading ? (
          <p className="p-6 text-center text-xs text-slate-500">Loading payments...</p>
        ) : payments.length === 0 ? (
          <p className="p-6 text-center text-xs text-slate-500">
            No payments submitted yet. Click &ldquo;Pay via bKash&rdquo; to submit a TrxID.
          </p>
        ) : (
          <div className="divide-y divide-slate-800">
            {payments.map((p) => (
              <div
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-100">
                      {p.days_added > 0
                        ? `${p.sent_amount_bdt || p.amount_bdt} BDT (+${p.days_added} days)`
                        : `${p.sent_amount_bdt || p.wallet_credited_bdt || 0} BDT (Wallet Deposit)`}
                    </span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                      {p.method}
                    </span>
                    {p.trx_id && (
                      <code className="rounded bg-slate-950 px-2 py-0.5 text-sky-300">
                        {p.trx_id}
                      </code>
                    )}
                    {(p.wallet_credited_bdt ?? 0) > 0 && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                        +৳{p.wallet_credited_bdt} Wallet
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {p.sender_phone ? `Sender: ${p.sender_phone} · ` : ""}
                    Submitted {new Date(p.created_at).toLocaleString()}
                  </p>
                </div>

                <div>
                  {p.status === "verified" ? (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2.5 py-1 font-semibold text-emerald-300">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Approved
                    </span>
                  ) : p.status === "rejected" ? (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-2.5 py-1 font-semibold text-rose-300">
                      <XCircle className="h-3.5 w-3.5" /> Rejected
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-lg bg-amber-500/15 px-2.5 py-1 font-semibold text-amber-300">
                      <Clock className="h-3.5 w-3.5" /> Pending Verification
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
