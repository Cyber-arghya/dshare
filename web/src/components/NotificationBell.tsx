"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Bell, Check, CheckCheck, CreditCard, ExternalLink, RefreshCw } from "lucide-react";
import { apiFetch } from "@/lib/api";

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  message: string;
  action_type?: string | null;
  action_ref_id?: string | null;
  is_read: boolean;
  created_at: string;
}

export function NotificationBell({
  isAdmin,
  onOpenAdmin,
  onActionDone,
}: {
  isAdmin: boolean;
  onOpenAdmin: () => void;
  onActionDone?: () => void;
}) {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [open, setOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await apiFetch<{ notifications: NotificationItem[] }>("/notifications");
      setItems(res.notifications || []);
    } catch {
      // Ignore transient poll error
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, []);

  const unreadCount = items.filter((n) => !n.is_read).length;

  const markRead = async (id: string) => {
    await apiFetch(`/notifications/${id}/read`, { method: "POST" });
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)));
  };

  const markAllRead = async () => {
    await apiFetch("/notifications/read-all", { method: "POST" });
    setItems((prev) => prev.map((n) => ({ ...n, is_read: true })));
  };

  const handleMarkPaid = async (n: NotificationItem) => {
    if (!n.action_ref_id) return;
    setBusyId(n.id);
    try {
      await apiFetch(`/admin/users/${n.action_ref_id}/mark-paid`, {
        method: "POST",
        body: JSON.stringify({ days: 30 }),
      });
      await markRead(n.id);
      onActionDone?.();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Notifications"
        className="relative inline-flex items-center justify-center rounded-lg border border-slate-700 p-2 text-slate-300 hover:bg-slate-800"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
            {unreadCount > 9 ? "9+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="fixed right-3 top-16 z-50 w-[min(92vw,360px)] overflow-hidden rounded-2xl border border-slate-700 bg-slate-900 shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/70 px-4 py-2.5">
            <span className="text-xs font-semibold text-slate-100">
              Notifications ({unreadCount} unread)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadNotifications()}
                title="Refresh notifications"
                className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
              >
                <RefreshCw className="h-3 w-3" /> Refresh
              </button>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void markAllRead()}
                  className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:underline"
                >
                  <CheckCheck className="h-3.5 w-3.5" /> Mark all read
                </button>
              )}
            </div>
          </div>

          <div className="max-h-80 divide-y divide-slate-800 overflow-y-auto">
            {items.length === 0 ? (
              <p className="p-6 text-center text-xs text-slate-500">No notifications yet.</p>
            ) : (
              items.map((n) => (
                <div
                  key={n.id}
                  className={`space-y-1.5 px-4 py-3 text-xs ${
                    n.is_read ? "bg-slate-900/50 opacity-75" : "bg-slate-900"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-semibold text-slate-100">{n.title}</p>
                    {!n.is_read && (
                      <button
                        type="button"
                        onClick={() => void markRead(n.id)}
                        title="Mark read"
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <p className="text-slate-400">{n.message}</p>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <span className="text-[10px] text-slate-500">
                      {new Date(n.created_at).toLocaleString()}
                    </span>

                    <div className="flex items-center gap-1.5">
                      {isAdmin && n.action_type === "mark_paid" && n.action_ref_id && (
                        <button
                          type="button"
                          disabled={busyId === n.id}
                          onClick={() => void handleMarkPaid(n)}
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-500"
                        >
                          <CreditCard className="h-3 w-3" />
                          {busyId === n.id ? "..." : "Mark Paid (+30d)"}
                        </button>
                      )}
                      {isAdmin && (n.action_type === "view_user" || n.action_type === "view_exports" || n.action_type === "open_settings") && (
                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false);
                            onOpenAdmin();
                            void markRead(n.id);
                          }}
                          className="inline-flex items-center gap-1 rounded bg-sky-600/20 px-2 py-0.5 text-[10px] font-semibold text-sky-300 hover:bg-sky-600/30"
                        >
                          <ExternalLink className="h-3 w-3" />{" "}
                          {n.action_type === "view_exports" ? "Open Exports" : n.action_type === "open_settings" ? "Check Backup" : "View Users"}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
