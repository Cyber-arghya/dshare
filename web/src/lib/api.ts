export let API_BASE =
  process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, "") || "http://localhost:8080";

let configLoaded = false;

export async function ensureApiBase(): Promise<string> {
  if (configLoaded || typeof window === "undefined") return API_BASE;
  configLoaded = true;
  try {
    const res = await fetch("/api/config", { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as { apiUrl?: string };
      if (data.apiUrl) {
        API_BASE = data.apiUrl.replace(/\/$/, "");
      }
    }
  } catch {
    // Fallback to build-time default
  }
  return API_BASE;
}

export interface User {
  id: string;
  uid_code?: string;
  email: string;
  role: "admin" | "moderator" | "user";
  can_oauth_migrate?: boolean;
  max_linked_gmails?: number;
  linked_gmails_count?: number;
  storage_quota_bytes: number;
  storage_used_bytes: number;
  mod_pool_limit_bytes?: number;
  mod_pool_used_bytes?: number;
  invited_by_email?: string | null;
  contact_phone?: string | null;
  social_link?: string | null;
  notes?: string | null;
  next_payment_at?: string | null;
  billing_status?: "free" | "active" | "grace" | "suspended_unpaid" | "exempt";
  wallet_balance_bdt?: number;
  lifetime_paid_bdt?: number;
}

export interface FileItem {
  id: string;
  user_id: string;
  parent_folder_id: string | null;
  drive_file_id: string;
  name: string;
  mime_type: string;
  is_folder: boolean;
  size_bytes: number;
  is_photo: boolean;
  is_starred?: boolean;
  taken_at?: string;
  trashed_at?: string | null;
  created_at: string;
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("dshare_token");
}

export function setToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) localStorage.setItem("dshare_token", token);
  else localStorage.removeItem("dshare_token");
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  await ensureApiBase();
  const token = getToken();
  const headers = new Headers(options.headers);
  if (!headers.has("Content-Type") && options.body) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(`${API_BASE}${path}`, { ...options, headers });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(errBody.error || `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, idx);
  return `${value.toFixed(idx === 0 ? 0 : 2)} ${units[idx]}`;
}

export interface SubscriptionSummary {
  label: string;
  subtitle: string;
  headerText: string;
  isLifetime: boolean;
  isSuspended: boolean;
  daysLeft: number | null;
  nextPayDate: string | null;
  tone: "emerald" | "amber" | "rose" | "sky";
}

export function getSubscriptionSummary(user: User): SubscriptionSummary {
  const isLifetime =
    user.role === "admin" ||
    user.billing_status === "exempt" ||
    (user.billing_status === "free" && !user.next_payment_at);

  if (isLifetime) {
    return {
      label: "LIFETIME FREE",
      subtitle: "No expiry · Lifetime access",
      headerText: "Lifetime Free",
      isLifetime: true,
      isSuspended: false,
      daysLeft: null,
      nextPayDate: null,
      tone: "sky",
    };
  }

  if (user.billing_status === "suspended_unpaid") {
    return {
      label: "SUSPENDED",
      subtitle: "Payment overdue — Renew to unlock",
      headerText: "Expired · Renew",
      isLifetime: false,
      isSuspended: true,
      daysLeft: 0,
      nextPayDate: user.next_payment_at
        ? new Date(user.next_payment_at).toLocaleDateString()
        : null,
      tone: "rose",
    };
  }

  if (user.next_payment_at) {
    const ms = new Date(user.next_payment_at).getTime() - Date.now();
    const daysLeft = Math.max(0, Math.ceil(ms / 86400000));
    const nextPayDate = new Date(user.next_payment_at).toLocaleDateString();
    const label = user.billing_status === "free" ? "TIMED ACCESS" : "ACTIVE";
    const tone = daysLeft <= 0 ? "rose" : daysLeft <= 7 ? "amber" : "emerald";
    return {
      label,
      subtitle: `Next payment: ${nextPayDate} (${daysLeft}d left)`,
      headerText: `Next Pay: ${nextPayDate} (${daysLeft}d left)`,
      isLifetime: false,
      isSuspended: false,
      daysLeft,
      nextPayDate,
      tone,
    };
  }

  return {
    label: (user.billing_status || "ACTIVE").toUpperCase(),
    subtitle: "Active",
    headerText: "Active",
    isLifetime: false,
    isSuspended: false,
    daysLeft: null,
    nextPayDate: null,
    tone: "emerald",
  };
}
