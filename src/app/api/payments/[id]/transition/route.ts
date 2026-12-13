import { NextResponse } from "next/server";
import { getService } from "@/lib/container";
import { handle, readJson, requireSession } from "@/lib/http";

export const POST = handle(async (req, ctx) => {
  requireSession(req);
  const { id } = await ctx.params;
  const body = await readJson(req);
  return NextResponse.json({ payment: await getService().transition(id, body.to, body.failureCode) });
});
