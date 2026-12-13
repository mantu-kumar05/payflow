import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { SESSION_COOKIE, getSessionSecret, verifySession } from "./auth";
import type { SessionPayload } from "./auth";
import { DomainError } from "./domain/errors";
import { createLimiter } from "./rate-limit";

type Ctx = { params: Promise<Record<string, string>> };

export function errorResponse(e: unknown) {
  if (e instanceof DomainError) {
    return NextResponse.json({ error: { code: e.code, message: e.message } }, { status: e.status });
  }
  console.error("[payflow] unhandled error", e);
  return NextResponse.json({ error: { code: "INTERNAL", message: "Something went wrong" } }, { status: 500 });
}

/** Wraps a route handler: DomainError -> proper status, anything else -> generic 500 (no leaks). */
export function handle(fn: (req: NextRequest, ctx: Ctx) => Promise<Response>) {
  // ctx is `any` on purpose: Next generates a strict per-route type check for the second argument.
  return async (req: NextRequest, ctx: any) => {
    const started = Date.now();
    try {
      const res = await fn(req, ctx as Ctx);
      console.log(`[payflow] ${req.method} ${req.nextUrl.pathname} ${res.status} ${Date.now() - started}ms`);
      return res;
    } catch (e) {
      const res = errorResponse(e);
      console.log(`[payflow] ${req.method} ${req.nextUrl.pathname} ${res.status} ${Date.now() - started}ms`);
      return res;
    }
  };
}

export function getSession(req: NextRequest): SessionPayload | null {
  return verifySession(req.cookies.get(SESSION_COOKIE)?.value, getSessionSecret());
}

export function requireSession(req: NextRequest): SessionPayload {
  const s = getSession(req);
  if (!s) throw new DomainError("UNAUTHENTICATED", "Please sign in", 401);
  return s;
}

export function clientIp(req: NextRequest): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
}

const limiters = {
  auth: createLimiter({ limit: 10, windowMs: 60_000 }),
  ai: createLimiter({ limit: 20, windowMs: 60_000 }),
};

export function rateLimit(req: NextRequest, bucket: keyof typeof limiters, key = clientIp(req)) {
  const r = limiters[bucket].check(`${bucket}:${key}`);
  if (!r.ok) {
    throw new DomainError("RATE_LIMITED", `Too many requests. Try again in ${r.retryAfterSec}s`, 429);
  }
}

export async function readJson(req: NextRequest): Promise<Record<string, unknown>> {
  try {
    const v = await req.json();
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    throw new DomainError("VALIDATION", "Request body must be JSON", 400);
  }
}

export function withSessionCookie(res: NextResponse, token: string, maxAgeSec: number) {
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: maxAgeSec,
  });
  return res;
}
