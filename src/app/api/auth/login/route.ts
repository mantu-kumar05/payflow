import { NextResponse } from "next/server";
import { SESSION_TTL_SEC, getSessionSecret, signSession } from "@/lib/auth";
import { getService } from "@/lib/container";
import { handle, rateLimit, readJson, withSessionCookie } from "@/lib/http";

export const POST = handle(async (req) => {
  rateLimit(req, "auth");
  const body = await readJson(req);
  const user = await getService().login(body.email, body.password);
  const token = signSession({ sub: user.id, email: user.email, name: user.name }, getSessionSecret());
  return withSessionCookie(
    NextResponse.json({ user: { id: user.id, email: user.email, name: user.name } }),
    token,
    SESSION_TTL_SEC,
  );
});
