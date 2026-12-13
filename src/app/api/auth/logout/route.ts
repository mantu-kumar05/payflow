import { NextResponse } from "next/server";
import { handle, withSessionCookie } from "@/lib/http";

export const POST = handle(async () => withSessionCookie(NextResponse.json({ ok: true }), "", 0));
