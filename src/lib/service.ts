import { randomBytes } from "node:crypto";
import { hashPassword, verifyPassword } from "./auth";
import { DomainError } from "./domain/errors";
import { netRevenueCents, refundedCents } from "./domain/ledger";
import {
  CURRENCIES,
  MAX_AMOUNT_CENTS,
  fingerprint,
  isFailureCode,
  isStatus,
  newPaymentId,
} from "./domain/payment";
import type { FailureCode, Payment, PaymentStatus } from "./domain/payment";
import { verifyWebhook } from "./domain/webhook";
import type { LlmDeps } from "./llm/provider";
import { dailySummary, explainFailure } from "./llm/insights";
import type { SummaryFacts } from "./llm/insights";
import { parseQuery, validateFilter } from "./llm/nlquery";
import type { PaymentFilter, Store, UserRecord } from "./store/types";

export interface ServiceOptions {
  llm?: LlmDeps;
  now?: () => Date;
  webhookSecret?: string;
}

const DAY = 86_400_000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DUMMY_HASH = hashPassword("not-a-real-password"); // equalises timing for unknown emails

const pctChange = (cur: number, prev: number): number | null =>
  prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : null;

export function createService(store: Store, opts: ServiceOptions = {}) {
  const now = opts.now ?? (() => new Date());

  // ---------- auth ----------
  async function signup(input: { name?: unknown; email?: unknown; password?: unknown }) {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    const password = typeof input.password === "string" ? input.password : "";
    if (!name || name.length > 80) throw new DomainError("VALIDATION", "Name is required (max 80 chars)", 422);
    if (!EMAIL_RE.test(email) || email.length > 254) throw new DomainError("VALIDATION", "Enter a valid email", 422);
    if (password.length < 8 || password.length > 128)
      throw new DomainError("VALIDATION", "Password must be 8-128 characters", 422);
    const user: UserRecord = {
      id: "usr_" + randomBytes(6).toString("hex"),
      email,
      name,
      passwordHash: hashPassword(password),
      createdAt: now().toISOString(),
    };
    await store.createUser(user);
    return user;
  }

  async function login(emailRaw: unknown, passwordRaw: unknown) {
    const email = typeof emailRaw === "string" ? emailRaw.trim().toLowerCase() : "";
    const password = typeof passwordRaw === "string" ? passwordRaw : "";
    const user = email ? await store.findUserByEmail(email) : null;
    const ok = verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !ok) throw new DomainError("INVALID_CREDENTIALS", "Incorrect email or password", 401);
    return user;
  }

  // ---------- payments ----------
  async function createPayment(
    input: { customerId?: unknown; amountCents?: unknown; currency?: unknown },
    idempotencyKey?: string | null,
  ): Promise<{ payment: Payment; created: boolean }> {
    const customerId = typeof input.customerId === "string" ? input.customerId : "";
    const amountCents = input.amountCents;
    const currency = (input.currency ?? "USD") as string;
    if (typeof amountCents !== "number" || !Number.isInteger(amountCents) || amountCents < 1 || amountCents > MAX_AMOUNT_CENTS)
      throw new DomainError("VALIDATION", `amountCents must be an integer between 1 and ${MAX_AMOUNT_CENTS}`, 422);
    if (!(CURRENCIES as readonly string[]).includes(currency))
      throw new DomainError("VALIDATION", `Unsupported currency (supported: ${CURRENCIES.join(", ")})`, 422);
    if (idempotencyKey && !/^[A-Za-z0-9_.:-]{1,100}$/.test(idempotencyKey))
      throw new DomainError("VALIDATION", "Invalid Idempotency-Key", 422);

    const customer = await store.getCustomer(customerId);
    if (!customer) throw new DomainError("NOT_FOUND", "Customer not found", 404);

    const fp = fingerprint({ customerId, amountCents, currency });
    const replay = async () => {
      const existing = await store.findByIdempotencyKey(idempotencyKey as string);
      if (!existing) return null;
      if (existing.fingerprint !== fp)
        throw new DomainError("IDEMPOTENCY_MISMATCH", "Idempotency-Key was already used with different parameters", 422);
      return { payment: existing, created: false };
    };

    if (idempotencyKey) {
      const hit = await replay();
      if (hit) return hit;
    }

    const ts = now().toISOString();
    const payment: Payment = {
      id: newPaymentId(),
      customerId,
      customerName: customer.name,
      amountCents,
      currency: "USD",
      status: "processing",
      failureCode: null,
      createdAt: ts,
      updatedAt: ts,
      idempotencyKey: idempotencyKey ?? null,
      fingerprint: fp,
    };
    try {
      await store.insertPayment(payment);
    } catch (e) {
      // Two concurrent requests with the same key: the loser returns the winner's payment.
      if (e instanceof DomainError && e.code === "DUPLICATE_KEY" && idempotencyKey) {
        const hit = await replay();
        if (hit) return hit;
      }
      throw e;
    }
    return { payment, created: true };
  }

  async function transition(id: string, to: unknown, failureCode?: unknown) {
    if (!isStatus(to)) throw new DomainError("VALIDATION", "Invalid target status", 422);
    const fc: FailureCode | null = isFailureCode(failureCode) ? failureCode : null;
    return store.applyTransition(id, to, fc, now());
  }

  async function getPayment(id: string) {
    const p = await store.getPayment(id);
    if (!p) throw new DomainError("NOT_FOUND", "Payment not found", 404);
    return p;
  }

  async function listPayments(filter: PaymentFilter) {
    return store.listPayments(filter);
  }

  async function search(query: string) {
    const parsed = await parseQuery(query, now(), opts.llm);
    const filter = validateFilter(parsed.filter);
    const payments = await store.listPayments({ ...filter, limit: 100 });
    return { query, filter, source: parsed.source, payments };
  }

  async function explain(id: string) {
    return explainFailure(await getPayment(id), opts.llm);
  }

  // ---------- analytics ----------
  async function overview() {
    const current = now();
    const t = current.getTime();
    const [payments, ledger, customers] = await Promise.all([
      store.listPayments({ limit: 5000 }),
      store.listLedger(),
      store.listCustomers(),
    ]);

    const win = (from: number, to: number) => ({
      ledger: ledger.filter((l) => l.createdAt >= new Date(from).toISOString() && l.createdAt < new Date(to).toISOString()),
      payments: payments.filter((p) => p.createdAt >= new Date(from).toISOString() && p.createdAt < new Date(to).toISOString()),
    });
    const cur = win(t - 30 * DAY, t + 1);
    const prev = win(t - 60 * DAY, t - 30 * DAY);

    const charges = (xs: typeof ledger) => xs.filter((l) => l.type === "charge").length;
    const active = (xs: typeof payments) => new Set(xs.map((p) => p.customerId)).size;

    const revenue = netRevenueCents(cur.ledger);
    const revenuePrev = netRevenueCents(prev.ledger);
    const refunds = refundedCents(cur.ledger);
    const refundsPrev = refundedCents(prev.ledger);

    const startOfToday = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate());
    const series = Array.from({ length: 30 }, (_, i) => {
      const from = startOfToday - (29 - i) * DAY;
      const day = win(from, from + DAY).ledger;
      return { date: new Date(from).toISOString().slice(0, 10), cents: netRevenueCents(day) };
    });

    const share = { succeeded: 0, processing: 0, failed: 0 };
    for (const p of cur.payments) {
      if (p.status === "failed") share.failed++;
      else if (p.status === "processing") share.processing++;
      else share.succeeded++;
    }
    const total = cur.payments.length || 1;
    const pct = (n: number) => Math.round((n / total) * 1000) / 10;

    // last-24h facts for the daily summary (computed in code, only narrated by the LLM)
    const d24 = win(t - DAY, t + 1);
    const p24 = win(t - 2 * DAY, t - DAY);
    const failed24 = d24.payments.filter((p) => p.status === "failed");
    const codeCounts = new Map<string, number>();
    failed24.forEach((p) => codeCounts.set(p.failureCode ?? "unknown", (codeCounts.get(p.failureCode ?? "unknown") ?? 0) + 1));
    const top = [...codeCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    const facts: SummaryFacts = {
      revenue24hCents: netRevenueCents(d24.ledger),
      revenuePrev24hCents: netRevenueCents(p24.ledger),
      payments24h: d24.payments.length,
      failed24h: failed24.length,
      failureRatePct: d24.payments.length ? (failed24.length / d24.payments.length) * 100 : 0,
      topFailureCode: top ? top[0] : null,
    };

    return {
      cards: {
        revenueCents: revenue,
        revenueChangePct: pctChange(revenue, revenuePrev),
        successfulPayments: charges(cur.ledger),
        successfulChangePct: pctChange(charges(cur.ledger), charges(prev.ledger)),
        activeCustomers: active(cur.payments),
        activeCustomersChangePct: pctChange(active(cur.payments), active(prev.payments)),
        refundsCents: refunds,
        refundsChangePct: pctChange(refunds, refundsPrev),
        totalCustomers: customers.length,
      },
      series,
      statusShare: { succeeded: pct(share.succeeded), processing: pct(share.processing), failed: pct(share.failed) },
      recent: payments.slice(0, 5),
      summaryFacts: facts,
    };
  }

  async function summary() {
    const o = await overview();
    const s = await dailySummary(o.summaryFacts, opts.llm);
    return { ...s, facts: o.summaryFacts };
  }

  async function customers() {
    return store.listCustomers();
  }

  // ---------- webhooks ----------
  const EVENT_TO_STATUS: Record<string, PaymentStatus> = {
    "payment.succeeded": "succeeded",
    "payment.failed": "failed",
    "payment.refunded": "refunded",
  };

  async function handleWebhook(rawBody: string, signatureHeader: string | null) {
    verifyWebhook({
      secret: opts.webhookSecret ?? "",
      header: signatureHeader,
      body: rawBody,
      nowSec: Math.floor(now().getTime() / 1000),
    });

    let event: any;
    try {
      event = JSON.parse(rawBody);
    } catch {
      throw new DomainError("VALIDATION", "Body is not valid JSON", 400);
    }
    const to = EVENT_TO_STATUS[event?.type];
    const paymentId = event?.data?.paymentId;
    if (typeof event?.id !== "string" || !to || typeof paymentId !== "string")
      throw new DomainError("VALIDATION", "Unsupported or malformed event", 422);

    let status: "applied" | "ignored" = "applied";
    let reason: string | undefined;
    try {
      await store.applyTransition(paymentId, to, to === "failed" ? (isFailureCode(event.data.failureCode) ? event.data.failureCode : "unknown") : null, now());
    } catch (e) {
      // Out-of-order or replayed events must not make the processor retry forever.
      if (e instanceof DomainError && (e.code === "INVALID_TRANSITION" || e.code === "NOT_FOUND")) {
        status = "ignored";
        reason = e.code;
      } else {
        throw e; // real failure -> non-2xx -> processor retries
      }
    }
    const isNew = await store.recordWebhookEvent(event.id);
    return { status, reason, duplicate: !isNew };
  }

  return { signup, login, createPayment, transition, getPayment, listPayments, search, explain, overview, summary, customers, handleWebhook };
}

export type Service = ReturnType<typeof createService>;
