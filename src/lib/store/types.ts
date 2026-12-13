import type { LedgerEntry } from "../domain/ledger";
import type { FailureCode, Payment, PaymentStatus } from "../domain/payment";

export interface PaymentFilter {
  status?: PaymentStatus;
  text?: string; // matches payment id or customer name
  minCents?: number;
  maxCents?: number;
  fromIso?: string;
  toIso?: string;
  limit?: number;
}

export interface CustomerRow {
  id: string;
  name: string;
  email: string;
  paymentCount: number;
  totalSpentCents: number; // net of refunds, from the ledger
  createdAt: string;
}

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: string;
}

export interface Store {
  readonly kind: "memory" | "postgres";
  listPayments(filter: PaymentFilter): Promise<Payment[]>;
  getPayment(id: string): Promise<Payment | null>;
  findByIdempotencyKey(key: string): Promise<Payment | null>;
  /** Throws DomainError("DUPLICATE_KEY") if the idempotency key already exists. */
  insertPayment(payment: Payment): Promise<void>;
  /** Atomically: validate transition, update payment, write ledger entry. */
  applyTransition(
    id: string,
    to: PaymentStatus,
    failureCode: FailureCode | null,
    now: Date,
  ): Promise<Payment>;
  listCustomers(): Promise<CustomerRow[]>;
  getCustomer(id: string): Promise<{ id: string; name: string; email: string } | null>;
  listLedger(): Promise<LedgerEntry[]>;
  createUser(user: UserRecord): Promise<void>; // throws DomainError("EMAIL_TAKEN")
  findUserByEmail(email: string): Promise<UserRecord | null>;
  /** true if the event id is new, false if it was already processed. */
  recordWebhookEvent(eventId: string): Promise<boolean>;
}
