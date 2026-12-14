"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  History,
  PlusCircle,
  RefreshCw,
  Tag,
  Upload,
  Wallet,
  XCircle,
} from "lucide-react";
import { apiFetch, ensureApiBase, getToken, User } from "@/lib/api";
import type { BillingPlan, PaymentItem } from "@/components/BillingModal";

export type BillingSubTab = "subscription" | "add_balance" | "history";

function daysRemaining(iso?: string | null): number | null {
  if (!iso) return null;
  return Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000));
}

export function BillingPanel({
  user,
  initialSubTab = "subscription",
  onUpdated,
}: {
  user: User;
  initialSubTab?: BillingSubTab;
  onUpdated: () => void;
}) {
  const [subTab, setSubTab] = useState<BillingSubTab>(initialSubTab);
  const [bkashNumber, setBkashNumber] = useState("");
  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [payments, setPayments] = useState<PaymentItem[]>([]);
  const [walletBDT, setWalletBDT] = useState<number>(user.wallet_balance_bdt ?? 0);
  const [selectedPlanIdx, setSelectedPlanIdx] = useState(0);

  // Coupon state (Subscription tab)
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<{
    code: string;
    discount_bdt: number;
    final_bdt: number;
  } | null>(null);
  const [subscribing, setSubscribing] = useState(false);

  // Add Balance state (bKash -> Wallet tab)
  const [trxId, setTrxId] = useState("");
  const [senderPhone, setSenderPhone] = useState("");
  const [sentAmount, setSentAmount] = useState("100");
  const [paymentTime, setPaymentTime] = useState("");
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [copiedNum, setCopiedNum] = useState(false);
  const [depositing, setDepositing] = useState(false);

  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  const loadData = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch<{
        bkash_number: string;
        plans: BillingPlan[];
        payments: PaymentItem[];
        wallet_balance_bdt?: number;
      }>("/billing/config");
      setBkashNumber(res.bkash_number || "");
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
  const finalPrice =
    appliedCoupon && activePlan ? appliedCoupon.final_bdt : (activePlan?.amount_bdt ?? 0);
  const canPayWallet = Boolean(activePlan && walletBDT >= finalPrice);
  const daysLeft = daysRemaining(user.next_payment_at);

  const handleApplyCoupon = async () => {
    if (!activePlan || !couponInput.trim()) return;
    setError(null);
    try {
      const res = await apiFetch<{
        coupon: { code: string };
        discount_bdt: number;
        final_bdt: number;
      }>("/billing/coupon/preview", {
        method: "POST",
        body: JSON.stringify({
          code: couponInput.trim(),
          amount_bdt: activePlan.amount_bdt,
        }),
      });
      setAppliedCoupon({
        code: res.coupon.code,
        discount_bdt: res.discount_bdt,
        final_bdt: res.final_bdt,
      });
    } catch (err) {
      setAppliedCoupon(null);
      setError((err as Error).message);
    }
  };

  const handleSubscribe = async () => {
    if (!activePlan || !canPayWallet) return;
    setSubscribing(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch("/billing/subscribe", {
        method: "POST",
        body: JSON.stringify({
          days: activePlan.days,
          amount_bdt: activePlan.amount_bdt,
          coupon_code: appliedCoupon?.code || "",
        }),
      });
      setNotice(
        `Subscribed to ${activePlan.label} (+${activePlan.days} days) using Wallet (৳${finalPrice} BDT)!`
      );
      setAppliedCoupon(null);
      setCouponInput("");
      onUpdated();
      await loadData();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubscribing(false);
    }
  };

  const handleDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(sentAmount) || 0;
    if (!trxId.trim() || !senderPhone.trim() || amt <= 0) return;
    setDepositing(true);
    setError(null);
    setNotice(null);
    try {
      const form = new FormData();
      form.append("days", "0");
      form.append("amount_bdt", "0");
      form.append("sent_amount_bdt", String(amt));
      form.append("trx_id", trxId.trim());
      form.append("sender_phone", senderPhone.trim());
      if (paymentTime.trim()) form.append("payment_time", paymentTime.trim());
      if (proofFile) form.append("proof", proofFile);

      const base = await ensureApiBase();
      const token = getToken();
      const rawRes = await fetch(`${base}/billing/submit`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        body: form,
      });
      if (!rawRes.ok) {
        const errBody = await rawRes.json().catch(() => ({ error: rawRes.statusText }));
        throw new Error(errBody.error || `Deposit failed (${rawRes.status})`);
      }
      const res = (await rawRes.json()) as { auto_matched: boolean };
      setTrxId("");
      setSenderPhone("");
      setPaymentTime("");
      setProofFile(null);
      if (res.auto_matched) {
        setNotice(`৳${amt} BDT verified & added to your Wallet!`);
        onUpdated();
      } else {
        setNotice("Deposit submitted! Track approval status below in History.");
      }
      await loadData();
      setSubTab("history");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDepositing(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-800 bg-slate-900 p-3.5 sm:p-4">
          <div className="flex items-center gap-1.5 text-xs text-slate-400">
            <Wallet className="h-4 w-4 text-emerald-400" /> Wallet Balance
          </div>
          <p className="mt-1.5 text-2xl font-bold text-emerald-300">৳{walletBDT} BDT</p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-3.5 sm:p-4">
          <div className="flex items-center gap-1.5 text-xs text-slate-400">
            <CreditCard className="h-4 w-4 text-sky-400" /> Subscription
          </div>
          <p className="mt-1.5 text-lg font-bold uppercase text-slate-100 sm:text-xl">
            {user.billing_status || "free"}
          </p>
          <p className="text-[11px] text-slate-400">
            {user.next_payment_at && daysLeft !== null
              ? `Valid until ${new Date(user.next_payment_at).toLocaleDateString()} (${daysLeft}d left)`
              : "No expiry"}
          </p>
        </div>

        <div className="col-span-2 flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900 p-3.5 sm:col-span-1 sm:p-4">
          <div className="text-xs">
            <p className="text-slate-400">Need balance?</p>
            <button
              type="button"
              onClick={() => setSubTab("add_balance")}
              className="mt-1 inline-flex items-center gap-1 font-semibold text-pink-300 hover:underline"
            >
              <PlusCircle className="h-3.5 w-3.5" /> Add via bKash
            </button>
          </div>
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {/* Mobile-First Sub-Tabs */}
      <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-slate-800 bg-slate-900 p-1 text-xs">
        <button
          type="button"
          onClick={() => setSubTab("subscription")}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 font-semibold transition ${
            subTab === "subscription"
              ? "bg-emerald-600 text-white"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          <CreditCard className="h-3.5 w-3.5" /> Subscription
        </button>
        <button
          type="button"
          onClick={() => setSubTab("add_balance")}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 font-semibold transition ${
            subTab === "add_balance"
              ? "bg-pink-600 text-white"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          <PlusCircle className="h-3.5 w-3.5" /> Add Balance
        </button>
        <button
          type="button"
          onClick={() => setSubTab("history")}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-2 font-semibold transition ${
            subTab === "history"
              ? "bg-sky-600 text-white"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          <History className="h-3.5 w-3.5" /> History ({payments.length})
        </button>
      </div>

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

      {/* TAB 1: SUBSCRIPTION ONLY (Wallet + Coupon) */}
      {subTab === "subscription" && (
        <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-4 text-xs">
          <h2 className="text-sm font-semibold text-slate-100">
            Choose Subscription Plan (Pay from Wallet)
          </h2>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {plans.map((p, idx) => (
              <button
                key={p.days}
                type="button"
                onClick={() => {
                  setSelectedPlanIdx(idx);
                  setAppliedCoupon(null);
                }}
                className={`rounded-xl border p-3 text-left transition ${
                  selectedPlanIdx === idx
                    ? "border-emerald-400 bg-emerald-500/15 text-emerald-200"
                    : "border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500"
                }`}
              >
                <p className="text-sm font-bold">{p.label}</p>
                <p className="mt-0.5 text-slate-400">{p.days} days · ৳{p.amount_bdt}</p>
              </button>
            ))}
          </div>

          {/* Discount Coupon Box */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-800 bg-slate-950 p-3">
            <Tag className="h-4 w-4 text-indigo-400" />
            <input
              type="text"
              value={couponInput}
              onChange={(e) => setCouponInput(e.target.value)}
              placeholder="Discount coupon code (optional)"
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 uppercase text-slate-100"
            />
            <button
              type="button"
              onClick={() => void handleApplyCoupon()}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500"
            >
              Apply
            </button>
            {appliedCoupon && (
              <span className="w-full text-emerald-300">
                Coupon <strong>{appliedCoupon.code}</strong> applied: -৳{appliedCoupon.discount_bdt}{" "}
                (Final: ৳{appliedCoupon.final_bdt} BDT)
              </span>
            )}
          </div>

          {activePlan && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-950 p-3.5">
              <div>
                <p className="font-semibold text-slate-200">
                  {activePlan.label} (+{activePlan.days} days) —{" "}
                  <span className="text-emerald-300">৳{finalPrice} BDT</span>
                </p>
                <p className="text-[11px] text-slate-400">Your Wallet: ৳{walletBDT} BDT</p>
              </div>
              {canPayWallet ? (
                <button
                  type="button"
                  disabled={subscribing}
                  onClick={() => void handleSubscribe()}
                  className="w-full rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 sm:w-auto"
                >
                  {subscribing ? "Activating..." : `Activate Plan (৳${finalPrice})`}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setSentAmount(String(Math.max(1, finalPrice - walletBDT)));
                    setSubTab("add_balance");
                  }}
                  className="w-full rounded-lg bg-pink-600 px-4 py-2 font-semibold text-white hover:bg-pink-500 sm:w-auto"
                >
                  Need ৳{finalPrice - walletBDT} more — Add Balance
                </button>
              )}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: ADD BALANCE ONLY (bKash -> Wallet) */}
      {subTab === "add_balance" && (
        <section className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-4 text-xs">
          <div className="rounded-xl border border-pink-500/30 bg-pink-500/10 p-3.5">
            <p className="font-semibold text-pink-200">1. Send Money to Personal bKash</p>
            {bkashNumber ? (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-slate-200">
                  Send <strong className="text-white">৳{sentAmount || 0} BDT</strong> to{" "}
                  <code className="rounded bg-slate-950 px-2 py-0.5 text-sm font-bold text-pink-300">
                    {bkashNumber}
                  </code>
                </p>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(bkashNumber);
                    setCopiedNum(true);
                    setTimeout(() => setCopiedNum(false), 1500);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-pink-400/40 bg-slate-950 px-2.5 py-1 text-pink-200 hover:bg-slate-800"
                >
                  {copiedNum ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedNum ? "Copied" : "Copy"}
                </button>
              </div>
            ) : (
              <p className="mt-1 text-slate-400">Admin has not set a bKash number yet.</p>
            )}
          </div>

          <form onSubmit={handleDeposit} className="space-y-3">
            <p className="font-semibold text-slate-200">2. Submit bKash Details to Credit Wallet</p>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <input
                type="text"
                required
                value={trxId}
                onChange={(e) => setTrxId(e.target.value)}
                placeholder="TrxID (e.g. DLF7U96PG1)"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 uppercase text-slate-100"
              />
              <input
                type="text"
                required
                value={senderPhone}
                onChange={(e) => setSenderPhone(e.target.value)}
                placeholder="Sender bKash Number (01XXXXXXXXX)"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100"
              />
              <input
                type="number"
                required
                min={1}
                value={sentAmount}
                onChange={(e) => setSentAmount(e.target.value)}
                placeholder="Amount Sent (BDT)"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100"
              />
              <input
                type="text"
                value={paymentTime}
                onChange={(e) => setPaymentTime(e.target.value)}
                placeholder="Date & Time (optional)"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-slate-100"
              />
            </div>

            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-dashed border-slate-700 bg-slate-950/70 px-3 py-2.5 text-slate-300 hover:border-slate-500">
              <span className="inline-flex items-center gap-2 truncate">
                <Upload className="h-3.5 w-3.5 text-sky-400" />
                {proofFile
                  ? `Screenshot: ${proofFile.name}`
                  : "Upload bKash Screenshot Proof (optional, max 5MB)"}
              </span>
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => setProofFile(e.target.files?.[0] || null)}
              />
            </label>

            <button
              type="submit"
              disabled={depositing}
              className="w-full rounded-lg bg-pink-600 py-2.5 font-semibold text-white hover:bg-pink-500 disabled:opacity-50"
            >
              {depositing ? "Submitting..." : "Submit & Verify Balance"}
            </button>
          </form>
        </section>
      )}

      {/* TAB 3: HISTORY */}
      {subTab === "history" && (
        <section className="rounded-xl border border-slate-800 bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
            <h2 className="text-sm font-semibold text-slate-100">
              Deposits &amp; Subscription History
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
            <p className="p-6 text-center text-xs text-slate-500">Loading...</p>
          ) : payments.length === 0 ? (
            <p className="p-6 text-center text-xs text-slate-500">No transactions yet.</p>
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
                          ? `Subscription +${p.days_added}d (৳${p.sent_amount_bdt || p.amount_bdt})`
                          : `Wallet Deposit ৳${p.sent_amount_bdt || p.wallet_credited_bdt || 0}`}
                      </span>
                      {p.trx_id && (
                        <code className="rounded bg-slate-950 px-2 py-0.5 text-sky-300">
                          {p.trx_id}
                        </code>
                      )}
                      {(p.wallet_credited_bdt ?? 0) > 0 && p.days_added > 0 && (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          +৳{p.wallet_credited_bdt} Wallet
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400">
                      {p.sender_phone ? `Sender: ${p.sender_phone} · ` : ""}
                      {new Date(p.created_at).toLocaleString()}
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
                        <Clock className="h-3.5 w-3.5" /> Pending
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
