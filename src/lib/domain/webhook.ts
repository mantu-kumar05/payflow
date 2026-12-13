import { createHmac, timingSafeEqual } from "node:crypto";
import { DomainError } from "./errors";

/** Header format (Stripe-style): `t=<unix seconds>,v1=<hex hmac-sha256 of "t.body">` */
export function signWebhook(secret: string, timestampSec: number, body: string): string {
  const mac = createHmac("sha256", secret).update(`${timestampSec}.${body}`).digest("hex");
  return `t=${timestampSec},v1=${mac}`;
}

export function verifyWebhook(opts: {
  secret: string;
  header: string | null;
  body: string;
  nowSec: number;
  toleranceSec?: number;
}): void {
  const { secret, header, body, nowSec, toleranceSec = 300 } = opts;
  if (!secret) throw new DomainError("WEBHOOK_NOT_CONFIGURED", "Webhook secret missing", 500);
  if (!header) throw new DomainError("INVALID_SIGNATURE", "Missing signature header", 401);

  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const t = Number(parts.t);
  const given = parts.v1;
  if (!Number.isFinite(t) || !given) {
    throw new DomainError("INVALID_SIGNATURE", "Malformed signature header", 401);
  }
  if (Math.abs(nowSec - t) > toleranceSec) {
    throw new DomainError("STALE_SIGNATURE", "Timestamp outside tolerance", 401);
  }

  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(given, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new DomainError("INVALID_SIGNATURE", "Signature mismatch", 401);
  }
}
