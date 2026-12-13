import { NextResponse } from "next/server";
import { activeProvider } from "@/lib/llm/provider";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    status: "ok",
    store: getStore().kind,
    analyst: activeProvider() ? "llm" : "rules",
    provider: activeProvider()
  });
}
