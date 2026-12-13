// Browser-side helpers. Must not import anything from node:* modules.

export type PaymentStatus = "processing" | "succeeded" | "failed" | "refunded";

export interface PaymentDTO {
  id: string;
  customerId: string;
  customerName: string;
  amountCents: number;
  currency: string;
  status: PaymentStatus;
  failureCode: string | null;
  createdAt: string;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data?.error?.message ?? "Request failed", res.status);
  return data as T;
}

export function errorMessage(e: unknown, fallback = "Something went wrong"): string {
  return e instanceof Error ? e.message : fallback;
}

export const money = (cents: number) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);

export const STATUS_LABEL: Record<PaymentStatus, string> = {
  processing: "Processing",
  succeeded: "Succeeded",
  failed: "Failed",
  refunded: "Refunded",
};

export const STATUS_BADGE: Record<PaymentStatus, string> = {
  succeeded: "bg-emerald-50 text-emerald-700",
  processing: "bg-amber-50 text-amber-700",
  failed: "bg-red-50 text-red-700",
  refunded: "bg-zinc-100 text-zinc-600",
};

export const shortDate = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
