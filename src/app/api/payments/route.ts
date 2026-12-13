import { NextResponse } from "next/server";
import { getService } from "@/lib/container";
import { isStatus } from "@/lib/domain/payment";
import { handle, readJson, requireSession } from "@/lib/http";
import { validateFilter } from "@/lib/llm/nlquery";

export const GET = handle(async (req) => {
  requireSession(req);
  const sp = req.nextUrl.searchParams;
  const num = (k: string) => (sp.get(k) ? Math.round(Number(sp.get(k)) * 100) : undefined);
  const status = sp.get("status");
  const filter = validateFilter({
    status: status && isStatus(status) ? status : undefined,
    text: sp.get("q") ?? undefined,
    minCents: num("min"),
    maxCents: num("max"),
  });
  return NextResponse.json({ payments: await getService().listPayments({ ...filter, limit: 200 }) });
});

export const POST = handle(async (req) => {
  requireSession(req);
  const { payment, created } = await getService().createPayment(
    await readJson(req),
    req.headers.get("idempotency-key"),
  );
  return NextResponse.json({ payment, replayed: !created }, { status: created ? 201 : 200 });
});
