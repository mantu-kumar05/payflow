import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { DomainError } from "./domain/errors";

export const SESSION_COOKIE = "payflow_session";
export const SESSION_TTL_SEC = 60 * 60 * 24 * 7;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

export interface SessionPayload {
  sub: string;
  email: string;
  name: string;
  exp: number; // unix seconds
}

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64url");

export function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length >= 16) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new DomainError("CONFIG", "SESSION_SECRET must be set (min 16 chars)", 500);
  }
  return "dev-only-secret-change-me";
}

export function signSession(
  data: Omit<SessionPayload, "exp">,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
  ttlSec = SESSION_TTL_SEC,
): string {
  const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64(JSON.stringify({ ...data, exp: nowSec + ttlSec }));
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

export function verifySession(
  token: string | undefined | null,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): SessionPayload | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  try {
    if (JSON.parse(Buffer.from(header, "base64url").toString()).alg !== "HS256") return null;
    const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest();
    const given = Buffer.from(sig, "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString()) as SessionPayload;
    if (typeof data.exp !== "number" || data.exp < nowSec) return null;
    return data;
  } catch {
    return null;
  }
}
