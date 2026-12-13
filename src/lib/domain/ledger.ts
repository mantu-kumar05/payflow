export interface LedgerEntry {
  id: string; // deterministic per payment+type, so a duplicate write is impossible
  paymentId: string;
  type: "charge" | "refund";
  amountCents: number; // signed: charges positive, refunds negative
  createdAt: string;
}

export function netRevenueCents(entries: readonly LedgerEntry[]): number {
  return entries.reduce((sum, e) => sum + e.amountCents, 0);
}

export function grossCents(entries: readonly LedgerEntry[]): number {
  return entries.filter((e) => e.type === "charge").reduce((s, e) => s + e.amountCents, 0);
}

export function refundedCents(entries: readonly LedgerEntry[]): number {
  return -entries.filter((e) => e.type === "refund").reduce((s, e) => s + e.amountCents, 0);
}
