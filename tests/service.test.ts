import assert from "node:assert/strict";
import { test } from "node:test";
import { signWebhook } from "@/lib/domain/webhook";
import { netRevenueCents } from "@/lib/domain/ledger";
import { DEMO_EMAIL, DEMO_PASSWORD } from "@/lib/seed";
import { createService } from "@/lib/service";
import { MemoryStore } from "@/lib/store/memory";

const NOW = new Date("2026-12-01T12:00:00Z");
const setup = () => {
  const store = new MemoryStore(NOW);
  const svc = createService(store, { now: () => NOW, webhookSecret: "whsec", llm: { apiKey: "" } });
  return { store, svc };
};

test("seed data is deterministic and internally consistent", async () => {
  const a = await setup().store.listLedger();
  const b = await setup().store.listLedger();
  assert.equal(a.length, b.length);
  const { store } = setup();
  const payments = await store.listPayments({ limit: 5000 });
  const ledger = await store.listLedger();
  // every succeeded/refunded payment has exactly one charge entry
  const charged = new Set(ledger.filter((l) => l.type === "charge").map((l) => l.paymentId));
  for (const p of payments) {
    assert.equal(charged.has(p.id), p.status === "succeeded" || p.status === "refunded", p.id);
  }
});

test("signup + login", async () => {
  const { svc } = setup();
  const u = await svc.signup({ name: "Mantu", email: "Mantu@Example.com ", password: "longenough1" });
  assert.equal(u.email, "mantu@example.com");
  assert.equal((await svc.login("mantu@example.com", "longenough1")).id, u.id);
  await assert.rejects(svc.login("mantu@example.com", "nope"), /Incorrect/);
  await assert.rejects(svc.login("ghost@example.com", "whatever1"), /Incorrect/);
  await assert.rejects(svc.signup({ name: "X", email: "mantu@example.com", password: "longenough1" }), /already/);
  await assert.rejects(svc.signup({ name: "X", email: "bad", password: "longenough1" }), /valid email/);
  await assert.rejects(svc.signup({ name: "X", email: "x@y.co", password: "short" }), /Password/);
  assert.equal((await svc.login(DEMO_EMAIL, DEMO_PASSWORD)).name, "Demo User");
});

test("create payment validates input", async () => {
  const { svc } = setup();
  const bad = [
    { customerId: "cus_001", amountCents: 0 },
    { customerId: "cus_001", amountCents: 10.5 },
    { customerId: "cus_001", amountCents: 999_999_999 },
    { customerId: "cus_001", amountCents: "100" },
    { customerId: "cus_001", amountCents: 100, currency: "XXX" },
    { customerId: "nope", amountCents: 100 },
  ];
  for (const b of bad) await assert.rejects(svc.createPayment(b as any));
});

test("idempotency: same key+params returns same payment, different params rejected", async () => {
  const { svc, store } = setup();
  const input = { customerId: "cus_001", amountCents: 2500 };
  const first = await svc.createPayment(input, "order-1");
  const again = await svc.createPayment(input, "order-1");
  assert.equal(first.created, true);
  assert.equal(again.created, false);
  assert.equal(again.payment.id, first.payment.id);
  await assert.rejects(svc.createPayment({ ...input, amountCents: 2600 }, "order-1"), /different parameters/);
  const all = await store.listPayments({ limit: 5000 });
  assert.equal(all.filter((p) => p.idempotencyKey === "order-1").length, 1);
});

test("concurrent requests with one key create a single payment", async () => {
  const { svc, store } = setup();
  const input = { customerId: "cus_002", amountCents: 1234 };
  const results = await Promise.all(Array.from({ length: 5 }, () => svc.createPayment(input, "race-key")));
  assert.equal(new Set(results.map((r) => r.payment.id)).size, 1);
  assert.equal((await store.listPayments({ limit: 5000 })).filter((p) => p.idempotencyKey === "race-key").length, 1);
});

test("transition updates ledger once; repeats are rejected", async () => {
  const { svc, store } = setup();
  const { payment } = await svc.createPayment({ customerId: "cus_003", amountCents: 5000 });
  const before = netRevenueCents(await store.listLedger());
  await svc.transition(payment.id, "succeeded");
  assert.equal(netRevenueCents(await store.listLedger()), before + 5000);
  await assert.rejects(svc.transition(payment.id, "succeeded"), /Cannot move/);
  await svc.transition(payment.id, "refunded");
  assert.equal(netRevenueCents(await store.listLedger()), before);
  await assert.rejects(svc.transition("pi_missing", "succeeded"), /not found/i);
  await assert.rejects(svc.transition(payment.id, "bogus"), /Invalid target/);
});

test("webhook: applies, dedupes, ignores out-of-order, rejects bad signature", async () => {
  const { svc } = setup();
  const { payment } = await svc.createPayment({ customerId: "cus_004", amountCents: 700 });
  const body = JSON.stringify({ id: "evt_1", type: "payment.succeeded", data: { paymentId: payment.id } });
  const sign = (b: string) => signWebhook("whsec", Math.floor(NOW.getTime() / 1000), b);

  assert.deepEqual(await svc.handleWebhook(body, sign(body)), { status: "applied", reason: undefined, duplicate: false });
  const dup = await svc.handleWebhook(body, sign(body));
  assert.equal(dup.status, "ignored");
  assert.equal(dup.duplicate, true);
  assert.equal((await svc.getPayment(payment.id)).status, "succeeded");

  const late = JSON.stringify({ id: "evt_2", type: "payment.failed", data: { paymentId: payment.id } });
  assert.equal((await svc.handleWebhook(late, sign(late))).status, "ignored");
  assert.equal((await svc.getPayment(payment.id)).status, "succeeded");

  await assert.rejects(svc.handleWebhook(body, "t=1,v1=abc"), /tolerance|mismatch/i);
  const evil = body.replace(payment.id, "pi_other");
  await assert.rejects(svc.handleWebhook(evil, sign(body)), /mismatch/i);
  const unsupported = JSON.stringify({ id: "evt_3", type: "payment.exploded", data: { paymentId: payment.id } });
  await assert.rejects(svc.handleWebhook(unsupported, sign(unsupported)), /Unsupported/);
});

test("overview numbers reconcile with the ledger", async () => {
  const { svc, store } = setup();
  const o = await svc.overview();
  const ledger = await store.listLedger();
  const from = new Date(NOW.getTime() - 30 * 86_400_000).toISOString();
  const expected = netRevenueCents(ledger.filter((l) => l.createdAt >= from));
  assert.equal(o.cards.revenueCents, expected);
  assert.equal(o.series.length, 30);
  assert.equal(o.recent.length, 5);
  const share = o.statusShare.succeeded + o.statusShare.processing + o.statusShare.failed;
  assert.ok(Math.abs(share - 100) < 0.5, `share=${share}`);
  assert.ok(o.cards.revenueCents > 0);
});

test("customer totals equal net ledger per customer", async () => {
  const { svc, store } = setup();
  const customers = await svc.customers();
  const ledger = await store.listLedger();
  const payments = await store.listPayments({ limit: 5000 });
  const owner = new Map(payments.map((p) => [p.id, p.customerId]));
  for (const c of customers) {
    const sum = ledger.filter((l) => owner.get(l.paymentId) === c.id).reduce((s, l) => s + l.amountCents, 0);
    assert.equal(c.totalSpentCents, sum);
  }
});
