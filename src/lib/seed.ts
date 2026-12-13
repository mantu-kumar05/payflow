import { hashPassword } from "./auth";
import type { LedgerEntry } from "./domain/ledger";
import { FAILURE_CODES, fingerprint, planTransition } from "./domain/payment";
import type { FailureCode, Payment } from "./domain/payment";
import type { UserRecord } from "./store/types";

export interface SeedCustomer {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

export const DEMO_EMAIL = "demo@payflow.dev";
export const DEMO_PASSWORD = "demo1234";

const FIRST = ["Aarav", "Emma", "Noah", "Olivia", "Liam", "Sofia", "Mateo", "Yuki", "Lars", "Amara", "Chen", "Isabella", "Omar", "Priya", "Lucas", "Hannah", "Diego", "Mei", "Oliver", "Zara", "Ethan", "Nora", "Arjun", "Elena"];
const LAST = ["Sharma", "Wilson", "Williams", "Brown", "Müller", "Rossi", "García", "Tanaka", "Nielsen", "Okafor", "Wei", "Silva", "Haddad", "Patel", "Costa", "Fischer", "Lopez", "Zhang", "Jensen", "Khan", "Moore", "Berg", "Mehta", "Petrova"];

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SeedData {
  customers: SeedCustomer[];
  payments: Payment[];
  ledger: LedgerEntry[];
  user: UserRecord;
}

/** Deterministic demo dataset: 60 days of traffic, realistic failure/refund mix. */
export function buildSeed(now: Date, count = 180): SeedData {
  const rnd = mulberry32(42);
  const pick = <T,>(arr: readonly T[]) => arr[Math.floor(rnd() * arr.length)];
  const DAY = 86_400_000;

  const customers: SeedCustomer[] = FIRST.map((first, i) => {
    const last = LAST[i];
    const ascii = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
    return {
      id: `cus_${String(i + 1).padStart(3, "0")}`,
      name: `${first} ${last}`,
      email: `${ascii(first)}.${ascii(last)}@example.com`,
      createdAt: new Date(now.getTime() - (60 + Math.floor(rnd() * 200)) * DAY).toISOString(),
    };
  });

  // Newer days get more traffic.
  const times = Array.from({ length: count }, () => {
    const ageDays = 60 * Math.pow(rnd(), 1.4);
    return new Date(now.getTime() - ageDays * DAY);
  }).sort((a, b) => a.getTime() - b.getTime());

  const payments: Payment[] = [];
  const ledger: LedgerEntry[] = [];

  times.forEach((created, i) => {
    const customer = pick(customers);
    const big = rnd() < 0.18;
    const amountCents = Math.round((big ? 150 + rnd() * 420 : 12 + rnd() * 140) * 100);
    const base: Payment = {
      id: `pi_${(0x8f29d1 + i * 7919).toString(16).padStart(6, "0")}`,
      customerId: customer.id,
      customerName: customer.name,
      amountCents,
      currency: "USD",
      status: "processing",
      failureCode: null,
      createdAt: created.toISOString(),
      updatedAt: created.toISOString(),
      idempotencyKey: null,
      fingerprint: fingerprint({ customerId: customer.id, amountCents, currency: "USD" }),
    };

    const isRecent = now.getTime() - created.getTime() < 3 * 3_600_000;
    const r = rnd();
    const settle = new Date(created.getTime() + 20_000);
    let current = base;

    if (isRecent && r < 0.35) {
      // still processing
    } else if (r < 0.1) {
      const code: FailureCode = pick(FAILURE_CODES.filter((c) => c !== "unknown"));
      current = planTransition(base, "failed", code, settle).payment;
    } else {
      const ok = planTransition(base, "succeeded", null, settle);
      current = ok.payment;
      if (ok.ledger) ledger.push(ok.ledger);
      if (!isRecent && r > 0.94) {
        const refund = planTransition(current, "refunded", null, new Date(settle.getTime() + 2 * DAY));
        current = refund.payment;
        if (refund.ledger) ledger.push(refund.ledger);
      }
    }
    payments.push(current);
  });

  const user: UserRecord = {
    id: "usr_demo",
    email: DEMO_EMAIL,
    name: "Demo User",
    passwordHash: hashPassword(DEMO_PASSWORD),
    createdAt: now.toISOString(),
  };
  return { customers, payments, ledger, user };
}
