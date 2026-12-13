import { createHash, randomBytes } from "node:crypto";
import { DomainError } from "./errors";
import type { LedgerEntry } from "./ledger";

export const STATUSES = ["processing", "succeeded", "failed", "refunded"] as const;
export type PaymentStatus = (typeof STATUSES)[number];

// v1 is single-currency on purpose: totals are only meaningful within one currency.
export const CURRENCIES = ["USD"] as const;
export type Currency = (typeof CURRENCIES)[number];

export const FAILURE_CODES = [
  "card_declined",
  "insufficient_funds",
  "expired_card",
  "processor_timeout",
  "fraud_suspected",
  "unknown",
] as const;
export type FailureCode = (typeof FAILURE_CODES)[number];

export const MAX_AMOUNT_CENTS = 5_000_000; // $50,000.00 per payment

export interface Payment {
  id: string;
  customerId: string;
  customerName: string;
  amountCents: number;
  currency: Currency;
  status: PaymentStatus;
  failureCode: FailureCode | null;
  createdAt: string;
  updatedAt: string;
  idempotencyKey: string | null;
  fingerprint: string | null;
}

/** The only legal moves. Everything else is rejected, including repeats. */
const TRANSITIONS: Record<PaymentStatus, readonly PaymentStatus[]> = {
  processing: ["succeeded", "failed"],
  succeeded: ["refunded"],
  failed: [],
  refunded: [],
};

export function canTransition(from: PaymentStatus, to: PaymentStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isStatus(v: unknown): v is PaymentStatus {
  return typeof v === "string" && (STATUSES as readonly string[]).includes(v);
}

export function isFailureCode(v: unknown): v is FailureCode {
  return typeof v === "string" && (FAILURE_CODES as readonly string[]).includes(v);
}

export function newPaymentId(): string {
  return "pi_" + randomBytes(5).toString("hex");
}

export function fingerprint(input: {
  customerId: string;
  amountCents: number;
  currency: string;
}): string {
  return createHash("sha256")
    .update(`${input.customerId}|${input.amountCents}|${input.currency}`)
    .digest("hex");
}

export interface TransitionPlan {
  payment: Payment;
  ledger: LedgerEntry | null;
}

/**
 * Pure function used by every store: decides the new payment state and the
 * ledger entry that must be written in the same transaction.
 */
export function planTransition(
  payment: Payment,
  to: PaymentStatus,
  failureCode: FailureCode | null,
  now: Date,
): TransitionPlan {
  if (!canTransition(payment.status, to)) {
    throw new DomainError(
      "INVALID_TRANSITION",
      `Cannot move payment from ${payment.status} to ${to}`,
      409,
    );
  }
  if (to === "failed" && !isFailureCode(failureCode)) {
    throw new DomainError("FAILURE_CODE_REQUIRED", "A valid failure code is required", 422);
  }

  const updated: Payment = {
    ...payment,
    status: to,
    failureCode: to === "failed" ? failureCode : null,
    updatedAt: now.toISOString(),
  };

  let ledger: LedgerEntry | null = null;
  if (to === "succeeded") {
    ledger = {
      id: `led_${payment.id}_charge`,
      paymentId: payment.id,
      type: "charge",
      amountCents: payment.amountCents,
      createdAt: now.toISOString(),
    };
  } else if (to === "refunded") {
    ledger = {
      id: `led_${payment.id}_refund`,
      paymentId: payment.id,
      type: "refund",
      amountCents: -payment.amountCents,
      createdAt: now.toISOString(),
    };
  }
  return { payment: updated, ledger };
}
