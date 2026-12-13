import { NextResponse } from "next/server";
import { handle, requireSession } from "@/lib/http";

export const GET = handle(async (req) => {
  const s = requireSession(req);
  return NextResponse.json({ user: { id: s.sub, email: s.email, name: s.name } });
});
