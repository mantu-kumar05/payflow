/** Fixed-window limiter. Per-instance memory: fine for one server, use Redis/Upstash when scaling out. */
export function createLimiter(opts: { limit: number; windowMs: number }) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return {
    check(key: string, nowMs: number = Date.now()): { ok: boolean; retryAfterSec: number } {
      if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt <= nowMs) hits.delete(k);
      const h = hits.get(key);
      if (!h || h.resetAt <= nowMs) {
        hits.set(key, { count: 1, resetAt: nowMs + opts.windowMs });
        return { ok: true, retryAfterSec: 0 };
      }
      h.count++;
      return h.count <= opts.limit
        ? { ok: true, retryAfterSec: 0 }
        : { ok: false, retryAfterSec: Math.ceil((h.resetAt - nowMs) / 1000) };
    },
  };
}
