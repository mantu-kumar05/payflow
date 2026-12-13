import assert from "node:assert/strict";
import { test } from "node:test";
import { DomainError } from "@/lib/domain/errors";
import { grossCents, netRevenueCents, refundedCents } from "@/lib/domain/ledger";
import { canTransition, planTransition } from "@/lib/domain/payment";
import type { Payment } from "@/lib/domain/payment";
import { signWebhook, verifyWebhook } from "@/lib/domain/webhook";
import { hashPassword, signSession, verifyPassword, verifySession } from "@/lib/auth";

const base: Payment = {
  id: "pi_1", customerId: "c1", customerName: "A", amountCents: 1000, currency: "USD",
  status: "processing", failureCode: null, createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z", idempotencyKey: null, fingerprint: null,
};
const now = new Date("2026-01-01T00:01:00Z");

test("state machine allows only legal moves", () => {
  assert.equal(canTransition("processing", "succeeded"), true);
  assert.equal(canTransition("processing", "failed"), true);
  assert.equal(canTransition("succeeded", "refunded"), true);
  assert.equal(canTransition("failed", "succeeded"), false);
  assert.equal(canTransition("refunded", "succeeded"), false);
  assert.equal(canTransition("succeeded", "succeeded"), false);
  assert.equal(canTransition("processing", "refunded"), false);
});

test("illegal transition throws 409", () => {
  assert.throws(
    () => planTransition({ ...base, status: "failed" }, "succeeded", null, now),
    (e: unknown) => e instanceof DomainError && e.code === "INVALID_TRANSITION" && e.status === 409,
  );
});

test("failed requires a failure code", () => {
  assert.throws(() => planTransition(base, "failed", null, now), /failure code/i);
  assert.equal(planTransition(base, "failed", "card_declined", now).payment.failureCode, "card_declined");
});

test("ledger: charge then refund nets to zero", () => {
  const ok = planTransition(base, "succeeded", null, now);
  assert.equal(ok.ledger?.amountCents, 1000);
  const rf = planTransition(ok.payment, "refunded", null, now);
  assert.equal(rf.ledger?.amountCents, -1000);
  const entries = [ok.ledger!, rf.ledger!];
  assert.equal(netRevenueCents(entries), 0);
  assert.equal(grossCents(entries), 1000);
  assert.equal(refundedCents(entries), 1000);
});

test("ledger entry ids are deterministic (duplicate writes collide)", () => {
  const a = planTransition(base, "succeeded", null, now).ledger!;
  const b = planTransition(base, "succeeded", null, new Date("2030-01-01")).ledger!;
  assert.equal(a.id, b.id);
});

test("failed payments never touch the ledger", () => {
  assert.equal(planTransition(base, "failed", "expired_card", now).ledger, null);
});

test("webhook signature: valid, tampered, stale, missing", () => {
  const body = '{"id":"evt_1"}';
  const t = 1_800_000_000;
  const header = signWebhook("s3cret", t, body);
  const ok = { secret: "s3cret", body, nowSec: t + 10 };
  assert.doesNotThrow(() => verifyWebhook({ ...ok, header }));
  assert.throws(() => verifyWebhook({ ...ok, header, body: body + " " }), /mismatch/i);
  assert.throws(() => verifyWebhook({ ...ok, header, secret: "other" }), /mismatch/i);
  assert.throws(() => verifyWebhook({ ...ok, header, nowSec: t + 4000 }), /tolerance/i);
  assert.throws(() => verifyWebhook({ ...ok, header: null }), /missing/i);
  assert.throws(() => verifyWebhook({ ...ok, header: "garbage" }), DomainError);
});

test("password hashing and session tokens", () => {
  const h = hashPassword("correct horse");
  assert.equal(verifyPassword("correct horse", h), true);
  assert.equal(verifyPassword("wrong", h), false);
  assert.notEqual(hashPassword("correct horse"), h); // salted

  const token = signSession({ sub: "u1", email: "a@b.co", name: "A" }, "k".repeat(20), 1000, 60);
  assert.equal(verifySession(token, "k".repeat(20), 1010)?.sub, "u1");
  assert.equal(verifySession(token, "k".repeat(20), 1100), null); // expired
  assert.equal(verifySession(token, "x".repeat(20), 1010), null); // wrong key
  const [h1, p, s] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ sub: "admin", exp: 9e9 })).toString("base64url");
  assert.equal(verifySession(`${h1}.${forged}.${s}`, "k".repeat(20), 1010), null); // tampered payload
  assert.equal(verifySession(undefined, "k", 1), null);
  assert.ok(p);
});
