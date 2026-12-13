import { NextResponse } from "next/server";
import { getService } from "@/lib/container";
import { handle, rateLimit, requireSession } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  const s = requireSession(req);
  rateLimit(req, "ai", s.sub);
  return NextResponse.json(await getService().summary());
});
