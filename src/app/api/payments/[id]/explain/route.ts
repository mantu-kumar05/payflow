import { NextResponse } from "next/server";
import { getService } from "@/lib/container";
import { handle, rateLimit, requireSession } from "@/lib/http";

export const POST = handle(async (req, ctx) => {
  const s = requireSession(req);
  rateLimit(req, "ai", s.sub);
  const { id } = await ctx.params;
  return NextResponse.json(await getService().explain(id));
});
