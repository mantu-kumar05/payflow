import { NextResponse } from "next/server";
import { getService } from "@/lib/container";
import { handle } from "@/lib/http";

// Raw body is required for signature verification, so read text() — never json() — here.
export const POST = handle(async (req) => {
  const raw = await req.text();
  const result = await getService().handleWebhook(raw, req.headers.get("payflow-signature"));
  return NextResponse.json(result);
});
