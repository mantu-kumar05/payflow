import postgres from "postgres";
import { DomainError } from "../domain/errors";
import type { LedgerEntry } from "../domain/ledger";
import { planTransition } from "../domain/payment";
import type { FailureCode, Payment, PaymentStatus } from "../domain/payment";
import type { CustomerRow, PaymentFilter, Store, UserRecord } from "./types";

type Row = Record<string, any>;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

function toPayment(r: Row): Payment {
  return {
    id: r.id,
    customerId: r.customerId,
    customerName: r.customerName,
    amountCents: Number(r.amountCents),
    currency: r.currency,
    status: r.status,
    failureCode: r.failureCode ?? null,
    createdAt: iso(r.createdAt),
    updatedAt: iso(r.updatedAt),
    idempotencyKey: r.idempotencyKey ?? null,
    fingerprint: r.fingerprint ?? null,
  };
}

const toLedger = (r: Row): LedgerEntry => ({
  id: r.id,
  paymentId: r.paymentId,
  type: r.type,
  amountCents: Number(r.amountCents),
  createdAt: iso(r.createdAt),
});

const toUser = (r: Row): UserRecord => ({
  id: r.id,
  email: r.email,
  name: r.name,
  passwordHash: r.passwordHash,
  createdAt: iso(r.createdAt),
});

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => "\\" + m);

export class PostgresStore implements Store {
  readonly kind = "postgres" as const;
  readonly sql: postgres.Sql;

  constructor(url: string) {
    // prepare:false keeps us compatible with pooled (pgbouncer) Neon connection strings.
    this.sql = postgres(url, { transform: postgres.camel, prepare: false, max: 5, idle_timeout: 20 });
  }


  async listPayments(f: PaymentFilter) {
    const sql = this.sql;
    const rows = await sql`
      SELECT p.*, c.name AS customer_name
      FROM payments p JOIN customers c ON c.id = p.customer_id
      WHERE true
        ${f.status ? sql`AND p.status = ${f.status}` : sql``}
        ${f.minCents !== undefined ? sql`AND p.amount_cents >= ${f.minCents}` : sql``}
        ${f.maxCents !== undefined ? sql`AND p.amount_cents <= ${f.maxCents}` : sql``}
        ${f.fromIso ? sql`AND p.created_at >= ${f.fromIso}` : sql``}
        ${f.toIso ? sql`AND p.created_at < ${f.toIso}` : sql``}
        ${f.text ? sql`AND (p.id ILIKE ${"%" + escapeLike(f.text) + "%"} OR c.name ILIKE ${"%" + escapeLike(f.text) + "%"})` : sql``}
      ORDER BY p.created_at DESC
      LIMIT ${f.limit ?? 200}`;
    return rows.map(toPayment);
  }

  async getPayment(id: string) {
    const rows = await this.sql`
      SELECT p.*, c.name AS customer_name FROM payments p JOIN customers c ON c.id = p.customer_id
      WHERE p.id = ${id}`;
    return rows[0] ? toPayment(rows[0]) : null;
  }

  async findByIdempotencyKey(key: string) {
    const rows = await this.sql`
      SELECT p.*, c.name AS customer_name FROM payments p JOIN customers c ON c.id = p.customer_id
      WHERE p.idempotency_key = ${key}`;
    return rows[0] ? toPayment(rows[0]) : null;
  }

  async insertPayment(p: Payment) {
    try {
      await this.sql`
        INSERT INTO payments (id, customer_id, amount_cents, currency, status, failure_code,
                              idempotency_key, fingerprint, created_at, updated_at)
        VALUES (${p.id}, ${p.customerId}, ${p.amountCents}, ${p.currency}, ${p.status}, ${p.failureCode},
                ${p.idempotencyKey}, ${p.fingerprint}, ${p.createdAt}, ${p.updatedAt})`;
    } catch (e: any) {
      if (e?.code === "23505") throw new DomainError("DUPLICATE_KEY", "Idempotency key already used", 409);
      throw e;
    }
  }

  async applyTransition(id: string, to: PaymentStatus, failureCode: FailureCode | null, now: Date) {
    return this.sql.begin(async (tx: any) => {
      const rows = await tx`
        SELECT p.*, c.name AS customer_name FROM payments p JOIN customers c ON c.id = p.customer_id
        WHERE p.id = ${id} FOR UPDATE OF p`;
      if (!rows[0]) throw new DomainError("NOT_FOUND", "Payment not found", 404);
      const plan = planTransition(toPayment(rows[0]), to, failureCode, now);
      await tx`UPDATE payments SET status = ${plan.payment.status}, failure_code = ${plan.payment.failureCode},
               updated_at = ${plan.payment.updatedAt} WHERE id = ${id}`;
      if (plan.ledger) {
        await tx`INSERT INTO ledger_entries (id, payment_id, type, amount_cents, created_at)
                 VALUES (${plan.ledger.id}, ${plan.ledger.paymentId}, ${plan.ledger.type},
                         ${plan.ledger.amountCents}, ${plan.ledger.createdAt})
                 ON CONFLICT (id) DO NOTHING`;
      }
      return plan.payment;
    });
  }

  async listCustomers(): Promise<CustomerRow[]> {
    const rows = await this.sql`
      SELECT c.id, c.name, c.email, c.created_at,
             COUNT(DISTINCT p.id)::int AS payment_count,
             COALESCE(SUM(l.amount_cents), 0)::bigint AS total_spent_cents
      FROM customers c
      LEFT JOIN payments p ON p.customer_id = c.id
      LEFT JOIN ledger_entries l ON l.payment_id = p.id
      GROUP BY c.id ORDER BY total_spent_cents DESC`;
    return rows.map((r: Row) => ({
      id: r.id, name: r.name, email: r.email, createdAt: iso(r.createdAt),
      paymentCount: Number(r.paymentCount), totalSpentCents: Number(r.totalSpentCents),
    }));
  }

  async getCustomer(id: string) {
    const rows = await this.sql`SELECT id, name, email FROM customers WHERE id = ${id}`;
    return rows[0] ? { id: rows[0].id, name: rows[0].name, email: rows[0].email } : null;
  }

  async listLedger() {
    const rows = await this.sql`SELECT * FROM ledger_entries ORDER BY created_at`;
    return rows.map(toLedger);
  }

  async createUser(u: UserRecord) {
    try {
      await this.sql`INSERT INTO users (id, email, name, password_hash, created_at)
                     VALUES (${u.id}, ${u.email}, ${u.name}, ${u.passwordHash}, ${u.createdAt})`;
    } catch (e: any) {
      if (e?.code === "23505") throw new DomainError("EMAIL_TAKEN", "Email already registered", 409);
      throw e;
    }
  }

  async findUserByEmail(email: string) {
    const rows = await this.sql`SELECT * FROM users WHERE email = ${email.toLowerCase()}`;
    return rows[0] ? toUser(rows[0]) : null;
  }

  async recordWebhookEvent(eventId: string) {
    const rows = await this.sql`INSERT INTO webhook_events (id) VALUES (${eventId})
                                ON CONFLICT (id) DO NOTHING RETURNING id`;
    return rows.length > 0;
  }
}
