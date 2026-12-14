"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Check, CheckCircle2, Copy, CreditCard, RefreshCw, Upload, X } from "lucide-react";
import { apiFetch, ensureApiBase, getToken, User } from "@/lib/api";

export interface BillingPlan {
  label: string;
  days: number;
  amount_bdt: number;
}

export interface PaymentItem {
  id: string;
  days_added: number;
  amount_bdt: number;
  sent_amount_bdt?: number;
  wallet_credited_bdt?: number;
  method: string;
  trx_id?: string | null;
  sender_phone?: string | null;
  payment_time?: string | null;
  status: string;
  verified_at?: string | null;
  created_at: string;
}

export function BillingModal({
  user,
  onClose,
  onUpdated,
}: {
  user: User;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [bkashNumber, setBkashNumber] = useState("");
  const [plans, setPlans] = useState<BillingPlan[]>([]);
  const [payments, setPayments] = useState<PaymentItem[]>([]);
  const [walletBDT, setWalletBDT] = useState<number>(user.wallet_balance_bdt ?? 0);
  const [selectedPlanIdx, setSelectedPlanIdx] = useState(0);
  const [trxId, setTrxId] = useState("");
  const [senderPhone, setSenderPhone] = useState("");
  const [sentAmountBDT, setSentAmountBDT] = useState("");
  const [paymentTime, setPaymentTime] = useState("");
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [copiedNum, setCopiedNum] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadBilling = useCallback(async () => {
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
      if (res.plans?.length && !sentAmountBDT) {
        setSentAmountBDT(String(res.plans[0].amount_bdt));
      }
      if (typeof res.wallet_balance_bdt === "number") {
        setWalletBDT(res.wallet_balance_bdt);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }, [sentAmountBDT]);

  useEffect(() => {
    void loadBilling();
  }, [loadBilling]);

  const activePlan = selectedPlanIdx >= 0 ? plans[selectedPlanIdx] : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const sentAmt = Number(sentAmountBDT) || 0;
    if (!trxId.trim() || !senderPhone.trim() || sentAmt <= 0) return;
    if (activePlan && sentAmt < activePlan.amount_bdt) {
      setError(`Sent amount (${sentAmt} BDT) cannot be less than ${activePlan.amount_bdt} BDT.`);
      return;
    }
    setSubmitting(true);
    setError(null);
    setStatusMsg(null);
    try {
      const form = new FormData();
      form.append("days", String(activePlan ? activePlan.days : 0));
      form.append("amount_bdt", String(activePlan ? activePlan.amount_bdt : 0));
      form.append("sent_amount_bdt", String(sentAmt));
      form.append("trx_id", trxId.trim());
      form.append("sender_phone", senderPhone.trim());
      if (paymentTime.trim()) {
        form.append("payment_time", paymentTime.trim());
      }
      if (proofFile) {
        form.append("proof", proofFile);
      }
      const base = await ensureApiBase();
      const token = getToken();
      const rawRes = await fetch(`${base}/billing/submit`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        body: form,
      });
      if (!rawRes.ok) {
        const errBody = await rawRes.json().catch(() => ({ error: rawRes.statusText }));
        throw new Error(errBody.error || `Submit failed (${rawRes.status})`);
      }
      const res = (await rawRes.json()) as { auto_matched: boolean };
      setTrxId("");
      setSenderPhone("");
      setPaymentTime("");
      setProofFile(null);
      if (res.auto_matched) {
        setStatusMsg(
          activePlan
            ? `Payment verified! Added +${activePlan.days} days (excess credited to Wallet).`
            : `Payment verified! ৳${sentAmt} BDT added to your Wallet.`
        );
        onUpdated();
      } else {
        setStatusMsg(
          "Payment submitted! Waiting in verification queue (auto-verifies in background)."
        );
      }
      await loadBilling();
      setTimeout(() => onClose(), 1200);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
      <div className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <CreditCard className="h-5 w-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-bold text-slate-100">Subscription & bKash Payment</h2>
              <p className="text-xs text-slate-400">
                Status: <span className="uppercase text-sky-300">{user.billing_status || "free"}</span>
                {user.next_payment_at
                  ? ` · Valid until ${new Date(user.next_payment_at).toLocaleDateString()}`
                  : ""}
                {` · Wallet: ৳${walletBDT}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {/* Plan Picker (Optional) */}
          <div>
            <p className="mb-2 font-semibold text-slate-200">
              1. Choose Plan (Optional — or Deposit to Wallet)
            </p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {plans.map((p, idx) => (
                <button
                  key={p.days}
                  type="button"
                  onClick={() => {
                    setSelectedPlanIdx(idx);
                    setSentAmountBDT(String(p.amount_bdt));
                  }}
                  className={`rounded-xl border p-2.5 text-left transition ${
                    selectedPlanIdx === idx
                      ? "border-emerald-400 bg-emerald-500/15 text-emerald-200"
                      : "border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500"
                  }`}
                >
                  <p className="font-semibold">{p.label}</p>
                  <p className="mt-0.5 text-[11px] text-slate-400">{p.amount_bdt} BDT</p>
                </button>
              ))}
              <button
                type="button"
                onClick={() => setSelectedPlanIdx(-1)}
                className={`rounded-xl border p-2.5 text-left transition ${
                  selectedPlanIdx === -1
                    ? "border-sky-400 bg-sky-500/15 text-sky-200"
                    : "border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500"
                }`}
              >
                <p className="font-semibold">Wallet Only</p>
                <p className="mt-0.5 text-[11px] text-slate-400">Any BDT</p>
              </button>
            </div>
          </div>

          {/* bKash Send Money Instructions */}
          <div className="rounded-xl border border-pink-500/30 bg-pink-500/10 p-3.5">
            <p className="font-semibold text-pink-200">2. bKash Send Money (Personal)</p>
            {bkashNumber ? (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-slate-300">
                    Send{" "}
                    <strong className="text-white">
                      {sentAmountBDT || activePlan?.amount_bdt || 0} BDT
                    </strong>{" "}
                    to{" "}
                    <code className="rounded bg-slate-950 px-2 py-0.5 text-sm font-bold text-pink-300">
                      {bkashNumber}
                    </code>
                  </p>
                </div>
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
                  {copiedNum ? "Copied" : "Copy Number"}
                </button>
              </div>
            ) : (
              <p className="mt-1 text-slate-400">
                Admin has not configured a bKash number yet. Contact your administrator.
              </p>
            )}
          </div>

          {/* Submit TrxID */}
          <form onSubmit={handleSubmit} className="space-y-3">
            <p className="font-semibold text-slate-200">
              3. Enter Payment Details for Auto-Verification
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                required
                value={trxId}
                onChange={(e) => setTrxId(e.target.value)}
                placeholder="TrxID (e.g. BL91K2M3N4)"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 uppercase text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
              <input
                type="text"
                required
                value={senderPhone}
                onChange={(e) => setSenderPhone(e.target.value)}
                placeholder="Sender bKash number (01XXXXXXXXX)"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
              <input
                type="number"
                required
                min={activePlan ? activePlan.amount_bdt : 1}
                value={sentAmountBDT}
                onChange={(e) => setSentAmountBDT(e.target.value)}
                placeholder="Amount Sent (BDT)"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
              <input
                type="text"
                value={paymentTime}
                onChange={(e) => setPaymentTime(e.target.value)}
                placeholder="Date & Time (optional, e.g. 15/12 01:44)"
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <label className="flex cursor-pointer items-center justify-between rounded-lg border border-dashed border-slate-700 bg-slate-950/70 px-3 py-2 text-slate-300 hover:border-slate-500">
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

            {error && <p className="text-rose-400">{error}</p>}
            {statusMsg && (
              <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-2.5 text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>{statusMsg}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || !(Number(sentAmountBDT) > 0)}
              className="w-full rounded-lg bg-emerald-600 py-2 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {submitting ? "Verifying..." : "Verify Payment"}
            </button>
          </form>

          {/* Payment History */}
          <div className="border-t border-slate-800 pt-3">
            <div className="mb-2 flex items-center justify-between">
              <p className="font-semibold text-slate-300">Payment History</p>
              <button
                type="button"
                onClick={() => void loadBilling()}
                className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
              >
                <RefreshCw className="h-3 w-3" /> Refresh
              </button>
            </div>
            {payments.length === 0 ? (
              <p className="text-slate-500">No payments recorded yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {payments.map((p) => (
                  <li
                    key={p.id}
                    className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-950 px-3 py-2"
                  >
                    <div>
                      <span className="font-medium text-slate-200">
                        +{p.days_added} days ({p.amount_bdt} BDT)
                      </span>
                      {p.trx_id && (
                        <span className="ml-2 text-slate-500">TrxID: {p.trx_id}</span>
                      )}
                    </div>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                        p.status === "verified"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "bg-amber-500/20 text-amber-300"
                      }`}
                    >
                      {p.status}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
