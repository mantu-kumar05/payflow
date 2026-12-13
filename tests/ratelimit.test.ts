import assert from "node:assert/strict";
import { test } from "node:test";
import { createLimiter } from "@/lib/rate-limit";

test("limiter blocks after the limit and recovers after the window", () => {
  const l = createLimiter({ limit: 3, windowMs: 1000 });
  assert.equal(l.check("a", 0).ok, true);
  assert.equal(l.check("a", 1).ok, true);
  assert.equal(l.check("a", 2).ok, true);
  const blocked = l.check("a", 3);
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterSec >= 1);
  assert.equal(l.check("b", 3).ok, true); // other keys unaffected
  assert.equal(l.check("a", 1001).ok, true); // new window
});
