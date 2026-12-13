import { NextResponse } from "next/server";
import { getService } from "@/lib/container";
import { DomainError } from "@/lib/domain/errors";
import { handle, rateLimit, readJson, requireSession } from "@/lib/http";

export const POST = handle(async (req) => {
  const s = requireSession(req);
  rateLimit(req, "ai", s.sub);
  const { query } = await readJson(req);
  if (typeof query !== "string" || !query.trim()) throw new DomainError("VALIDATION", "query is required", 422);
  return NextResponse.json(await getService().search(query));
});
