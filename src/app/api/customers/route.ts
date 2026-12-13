import { NextResponse } from "next/server";
import { getService } from "@/lib/container";
import { handle, requireSession } from "@/lib/http";

export const GET = handle(async (req) => {
  requireSession(req);
  return NextResponse.json({ customers: await getService().customers() });
});
