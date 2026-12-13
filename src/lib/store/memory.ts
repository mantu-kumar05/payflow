import { DomainError } from "../domain/errors";
import type { LedgerEntry } from "../domain/ledger";
import { planTransition } from "../domain/payment";
import type { FailureCode, Payment, PaymentStatus } from "../domain/payment";
import { buildSeed } from "../seed";
import type { CustomerRow, PaymentFilter, Store, UserRecord } from "./types";

export class MemoryStore implements Store {
  readonly kind = "memory" as const;
  private payments = new Map<string, Payment>();
  private ledger = new Map<string, LedgerEntry>();
  private customers = new Map<string, { id: string; name: string; email: string; createdAt: string }>();
  private users = new Map<string, UserRecord>();
  private events = new Set<string>();

  constructor(now: Date = new Date(), seed = true) {
    if (!seed) return;
    const data = buildSeed(now);
    data.customers.forEach((c) => this.customers.set(c.id, c));
    data.payments.forEach((p) => this.payments.set(p.id, p));
    data.ledger.forEach((l) => this.ledger.set(l.id, l));
    this.users.set(data.user.email, data.user);
  }

  async listPayments(f: PaymentFilter): Promise<Payment[]> {
    const text = f.text?.toLowerCase();
    return [...this.payments.values()]
      .filter((p) => !f.status || p.status === f.status)
      .filter((p) => f.minCents === undefined || p.amountCents >= f.minCents)
      .filter((p) => f.maxCents === undefined || p.amountCents <= f.maxCents)
      .filter((p) => !f.fromIso || p.createdAt >= f.fromIso)
      .filter((p) => !f.toIso || p.createdAt < f.toIso)
      .filter((p) => !text || p.id.toLowerCase().includes(text) || p.customerName.toLowerCase().includes(text))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, f.limit ?? 200);
  }

  async getPayment(id: string) {
    return this.payments.get(id) ?? null;
  }

  async findByIdempotencyKey(key: string) {
    return [...this.payments.values()].find((p) => p.idempotencyKey === key) ?? null;
  }

  async insertPayment(payment: Payment) {
    // Check and write must be synchronous (no await between them) to stay atomic.
    if (
      payment.idempotencyKey &&
      [...this.payments.values()].some((p) => p.idempotencyKey === payment.idempotencyKey)
    ) {
      throw new DomainError("DUPLICATE_KEY", "Idempotency key already used", 409);
    }
    this.payments.set(payment.id, payment);
  }

  async applyTransition(id: string, to: PaymentStatus, failureCode: FailureCode | null, now: Date) {
    const current = this.payments.get(id);
    if (!current) throw new DomainError("NOT_FOUND", "Payment not found", 404);
    const plan = planTransition(current, to, failureCode, now);
    this.payments.set(id, plan.payment);
    if (plan.ledger && !this.ledger.has(plan.ledger.id)) this.ledger.set(plan.ledger.id, plan.ledger);
    return plan.payment;
  }

  async listCustomers(): Promise<CustomerRow[]> {
    const rows = [...this.customers.values()].map((c) => {
      const own = [...this.payments.values()].filter((p) => p.customerId === c.id);
      const ids = new Set(own.map((p) => p.id));
      const spent = [...this.ledger.values()]
        .filter((l) => ids.has(l.paymentId))
        .reduce((s, l) => s + l.amountCents, 0);
      return { ...c, paymentCount: own.length, totalSpentCents: spent };
    });
    return rows.sort((a, b) => b.totalSpentCents - a.totalSpentCents);
  }

  async getCustomer(id: string) {
    return this.customers.get(id) ?? null;
  }

  async listLedger() {
    return [...this.ledger.values()];
  }

  async createUser(user: UserRecord) {
    if (this.users.has(user.email)) throw new DomainError("EMAIL_TAKEN", "Email already registered", 409);
    this.users.set(user.email, user);
  }

  async findUserByEmail(email: string) {
    return this.users.get(email.toLowerCase()) ?? null;
  }

  async recordWebhookEvent(eventId: string) {
    if (this.events.has(eventId)) return false;
    this.events.add(eventId);
    return true;
  }
}
