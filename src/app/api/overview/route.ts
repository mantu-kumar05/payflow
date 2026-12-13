import { NextResponse } from "next/server";
import { getService } from "@/lib/container";
import { handle, requireSession } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = handle(async (req) => {
  requireSession(req);
  const { summaryFacts: _facts, ...overview } = await getService().overview();
  return NextResponse.json(overview);
});
