"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Plus, Tag, Trash2 } from "lucide-react";
import { apiFetch } from "@/lib/api";

interface CouponItem {
  id: string;
  code: string;
  discount_type: "percent" | "fixed";
  discount_value: number;
  max_uses: number;
  used_count: number;
  expires_at?: string | null;
  is_active: boolean;
}

export function AdminCouponsPanel() {
  const [coupons, setCoupons] = useState<CouponItem[]>([]);
  const [code, setCode] = useState("");
  const [discountType, setDiscountType] = useState<"percent" | "fixed">("percent");
  const [discountValue, setDiscountValue] = useState("20");
  const [maxUses, setMaxUses] = useState("50");
  const [expiresDays, setExpiresDays] = useState("30");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadCoupons = useCallback(async () => {
    try {
      const res = await apiFetch<{ coupons: CouponItem[] }>("/admin/coupons");
      setCoupons(res.coupons || []);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void loadCoupons();
  }, [loadCoupons]);

  const valNum = Number(discountValue) || 0;
  const isPercentInvalid = discountType === "percent" && (valNum <= 0 || valNum > 100);
  const isFixedInvalid = discountType === "fixed" && valNum <= 0;
  const isValueInvalid = isPercentInvalid || isFixedInvalid;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isValueInvalid) return;
    setError(null);
    setNotice(null);
    try {
      await apiFetch("/admin/coupons", {
        method: "POST",
        body: JSON.stringify({
          code: code.trim().toUpperCase(),
          discount_type: discountType,
          discount_value: valNum,
          max_uses: Number(maxUses) || 50,
          expires_in_days: Math.max(0, Number(expiresDays) || 0),
        }),
      });
      setCode("");
      setNotice("Discount coupon created.");
      await loadCoupons();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleToggle = async (id: string) => {
    await apiFetch(`/admin/coupons/${id}/toggle`, { method: "PATCH" });
    await loadCoupons();
  };

  const handleDelete = async (id: string) => {
    await apiFetch(`/admin/coupons/${id}`, { method: "DELETE" });
    await loadCoupons();
  };

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900">
      <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3">
        <Tag className="h-4 w-4 text-indigo-400" />
        <h2 className="text-sm font-semibold text-slate-100">Discount Coupons</h2>
      </div>

      <div className="space-y-4 p-4 text-xs">
        {error && <p className="text-rose-400">{error}</p>}
        {notice && <p className="text-emerald-300">{notice}</p>}

        <form onSubmit={handleCreate} className="grid items-end gap-2.5 sm:grid-cols-6">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Coupon Code
            </label>
            <input
              type="text"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="e.g. SAVE20"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 uppercase text-slate-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Discount Type
            </label>
            <select
              value={discountType}
              onChange={(e) => setDiscountType(e.target.value as "percent" | "fixed")}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-slate-100"
            >
              <option value="percent">% Percent (Max 100%)</option>
              <option value="fixed">৳ Fixed BDT</option>
            </select>
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-[11px]">
              <label className="font-medium text-slate-400">
                {discountType === "percent" ? "Percent (%)" : "Amount (BDT)"}
              </label>
              {isPercentInvalid && <span className="text-rose-400">1–100% max</span>}
            </div>
            <input
              type="number"
              required
              min={1}
              max={discountType === "percent" ? 100 : undefined}
              value={discountValue}
              onChange={(e) => setDiscountValue(e.target.value)}
              placeholder={discountType === "percent" ? "1-100" : "BDT"}
              className={`w-full rounded-lg border bg-slate-950 px-3 py-2 text-slate-100 ${
                isValueInvalid ? "border-rose-500 text-rose-300" : "border-slate-700"
              }`}
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Max Uses
            </label>
            <input
              type="number"
              min={1}
              value={maxUses}
              onChange={(e) => setMaxUses(e.target.value)}
              placeholder="e.g. 50"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-400">
              Valid Days (0 = Never)
            </label>
            <input
              type="number"
              min={0}
              value={expiresDays}
              onChange={(e) => setExpiresDays(e.target.value)}
              placeholder="30"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-slate-100"
            />
          </div>

          <button
            type="submit"
            disabled={isValueInvalid || code.trim().length < 3}
            className="inline-flex h-[34px] items-center justify-center gap-1 rounded-lg bg-indigo-600 px-3 py-2 font-semibold text-white hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> Create
          </button>
        </form>

        <div className="divide-y divide-slate-800 rounded-xl border border-slate-800 bg-slate-950/60">
          {coupons.length === 0 ? (
            <p className="p-4 text-center text-slate-500">No coupons created yet.</p>
          ) : (
            coupons.map((c) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded bg-slate-900 px-2 py-0.5 font-bold text-indigo-300">
                    {c.code}
                  </code>
                  <span className="text-slate-200">
                    {c.discount_type === "percent" ? `${c.discount_value}% OFF` : `৳${c.discount_value} OFF`}
                  </span>
                  <span className="text-slate-400">
                    Used: {c.used_count}/{c.max_uses}
                  </span>
                  {c.expires_at && (
                    <span className="text-amber-300">
                      Exp {new Date(c.expires_at).toLocaleDateString()}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleToggle(c.id)}
                    className={`rounded border px-2 py-1 ${
                      c.is_active
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                        : "border-slate-700 text-slate-400"
                    }`}
                  >
                    {c.is_active ? "Active" : "Paused"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(c.id)}
                    className="rounded border border-rose-500/30 p-1 text-rose-400 hover:bg-rose-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </section>
  );
}
