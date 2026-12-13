// Simulates the payment processor: sends a correctly signed webhook to a running PayFlow.
//   WEBHOOK_SECRET=... node scripts/send-webhook.mjs pi_8f29d1 payment.succeeded
//   (types: payment.succeeded | payment.failed | payment.refunded)
import { createHmac } from "node:crypto";

const [paymentId, type = "payment.succeeded"] = process.argv.slice(2);
const secret = process.env.WEBHOOK_SECRET;
const base = process.env.PAYFLOW_URL ?? "http://localhost:3000";
if (!paymentId || !secret) {
  console.error("Usage: WEBHOOK_SECRET=... node scripts/send-webhook.mjs <paymentId> [eventType]");
  process.exit(1);
}

const body = JSON.stringify({
  id: `evt_${Date.now()}`,
  type,
  data: { paymentId, failureCode: type === "payment.failed" ? "card_declined" : undefined },
});
const t = Math.floor(Date.now() / 1000);
const sig = `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;

const res = await fetch(`${base}/api/webhooks/processor`, {
  method: "POST",
  headers: { "content-type": "application/json", "payflow-signature": sig },
  body,
});
console.log(res.status, await res.text());
