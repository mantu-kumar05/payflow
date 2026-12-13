import assert from "node:assert/strict";
import { test } from "node:test";
import { activeProvider, askLlm } from "@/lib/llm/provider";
import { explainFailure, rulesExplain, rulesSummary } from "@/lib/llm/insights";
import { parseQuery, rulesParse, validateFilter } from "@/lib/llm/nlquery";
import { createService } from "@/lib/service";
import { MemoryStore } from "@/lib/store/memory";

const NOW = new Date("2026-12-01T12:00:00Z");
const reply = (text: string, ok = true) =>
  (async () => ({ ok, status: ok ? 200 : 500, json: async () => ({ content: [{ type: "text", text }] }) })) as unknown as typeof fetch;

test("rules parser: status, amounts, dates", () => {
  const f = rulesParse("failed payments over $5,000 in the last 7 days", NOW);
  assert.equal(f.status, "failed");
  assert.equal(f.minCents, 500_000);
  assert.equal(f.fromIso, new Date(NOW.getTime() - 7 * 86_400_000).toISOString());
  assert.equal(f.text, undefined);

  assert.equal(rulesParse("successful under 100", NOW).maxCents, 10_000);
  const b = rulesParse("between 50 and 2k", NOW);
  assert.deepEqual([b.minCents, b.maxCents], [5000, 200_000]);
  assert.equal(rulesParse("yesterday", NOW).toIso, "2026-12-01T00:00:00.000Z");
  assert.equal(rulesParse("show me emma", NOW).text, "emma");
  assert.deepEqual(rulesParse("", NOW), {});
});

test("validateFilter rejects junk, clamps, strips injection", () => {
  assert.deepEqual(validateFilter(null), {});
  assert.deepEqual(validateFilter("DROP TABLE payments"), {});
  const f = validateFilter({
    status: "hacked", minCents: -5, maxCents: 1e15, text: "x'; DROP TABLE users;--",
    fromIso: "not a date", toIso: "1999-01-01", evil: "yes",
  });
  // apostrophes stay (O'Brien); safety comes from parameterized queries, not from stripping
  assert.deepEqual(f, { text: "x' DROP TABLE users--" });
  assert.deepEqual(validateFilter({ minCents: 900, maxCents: 100 }), { minCents: 100, maxCents: 900 });
});

test("parseQuery uses the LLM when enabled and validates its output", async () => {
  const out = await parseQuery("big failures", NOW, {
    apiKey: "k",
    fetchImpl: reply('Sure: {"status":"failed","minCents":100000,"status2":"x","text":"<script>"}'),
  });
  assert.equal(out.source, "llm");
  assert.deepEqual(out.filter, { status: "failed", minCents: 100000, text: "script" });
});

test("parseQuery falls back to rules on HTTP error, garbage, or no key", async () => {
  const deps = { apiKey: "k", retries: 0 };
  assert.equal((await parseQuery("failed", NOW, { ...deps, fetchImpl: reply("x", false) })).source, "rules");
  assert.equal((await parseQuery("failed", NOW, { ...deps, fetchImpl: reply("no json here") })).source, "rules");
  const thrower = (async () => { throw new Error("network"); }) as unknown as typeof fetch;
  const r = await parseQuery("failed over 10", NOW, { ...deps, fetchImpl: thrower });
  assert.equal(r.source, "rules");
  assert.equal(r.filter.status, "failed");
  assert.equal((await parseQuery("failed", NOW, { apiKey: "" })).source, "rules");
});

test("askLlm retries once then succeeds; times out", async () => {
  let calls = 0;
  const flaky = (async () => {
    calls++;
    if (calls === 1) throw new Error("boom");
    return { ok: true, status: 200, json: async () => ({ content: [{ type: "text", text: "hi" }] }) };
  }) as unknown as typeof fetch;
  assert.equal(await askLlm("s", "u", { apiKey: "k", fetchImpl: flaky, retries: 1 }), "hi");
  assert.equal(calls, 2);

  const hang = ((_u: string, init: RequestInit) =>
    new Promise((_r, rej) => init.signal!.addEventListener("abort", () => rej(new Error("aborted"))))) as unknown as typeof fetch;
  await assert.rejects(askLlm("s", "u", { apiKey: "k", fetchImpl: hang, timeoutMs: 20, retries: 0 }), /aborted/);
});

test("explainFailure: rules for each code, LLM when enabled, no PII sent", async () => {
  for (const code of ["card_declined", "insufficient_funds", "expired_card", "processor_timeout", "fraud_suspected", "unknown"] as const) {
    const e = rulesExplain({ status: "failed", failureCode: code });
    assert.ok(e.explanation.length > 10 && e.suggestedAction.length > 10);
  }
  assert.match(rulesExplain({ status: "succeeded", failureCode: null }).explanation, /no failure/);

  const store = new MemoryStore(NOW);
  const failed = (await store.listPayments({ status: "failed", limit: 1 }))[0];
  let sent = "";
  const spy = (async (_u: string, init: RequestInit) => {
    sent = String(init.body);
    return { ok: true, status: 200, json: async () => ({ content: [{ type: "text", text: '{"explanation":"Bank said no.","suggestedAction":"Retry."}' }] }) };
  }) as unknown as typeof fetch;
  const r = await explainFailure(failed, { apiKey: "k", fetchImpl: spy });
  assert.equal(r.source, "llm");
  assert.ok(!sent.includes(failed.customerName), "customer name must not be sent to the model");
  assert.ok(!sent.includes(failed.customerId));
});

test("summary: numbers come from code; LLM failure falls back", async () => {
  const facts = { revenue24hCents: 123_456, revenuePrev24hCents: 100_000, payments24h: 10, failed24h: 2, failureRatePct: 20, topFailureCode: "card_declined" };
  const t = rulesSummary(facts);
  assert.match(t, /\$1,234\.56/);
  assert.match(t, /up 23\.5%/);
  assert.match(t, /card declined/);

  const svc = createService(new MemoryStore(NOW), { now: () => NOW, llm: { apiKey: "k", retries: 0, fetchImpl: reply("x", false) } });
  const s = await svc.summary();
  assert.equal(s.source, "rules");
  assert.ok(s.text.length > 20);
});

test("service.search end to end (rules mode)", async () => {
  const svc = createService(new MemoryStore(NOW), { now: () => NOW, llm: { apiKey: "" } });
  const r = await svc.search("failed payments over 100");
  assert.equal(r.source, "rules");
  assert.ok(r.payments.length > 0);
  assert.ok(r.payments.every((p) => p.status === "failed" && p.amountCents >= 10_000));
});

test("provider request/response shapes: groq, gemini, anthropic", async () => {
  const seen: { url: string; headers: Record<string, string>; body: any }[] = [];
  const mk = (payload: unknown) =>
    (async (url: string, init: RequestInit) => {
      seen.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      return { ok: true, status: 200, json: async () => payload };
    }) as unknown as typeof fetch;

  const g = await askLlm("sys", "usr", { provider: "groq", apiKey: "gk", fetchImpl: mk({ choices: [{ message: { content: " hello " } }] }) });
  assert.equal(g, "hello");
  assert.match(seen[0].url, /api\.groq\.com\/openai\/v1\/chat\/completions/);
  assert.equal(seen[0].headers.authorization, "Bearer gk");
  assert.equal(seen[0].body.messages[0].role, "system");

  const m = await askLlm("sys", "usr", { provider: "gemini", apiKey: "mk", model: "gemini-x", fetchImpl: mk({ candidates: [{ content: { parts: [{ text: "a" }, { text: "b" }] } }] }) });
  assert.equal(m, "ab");
  assert.match(seen[1].url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-x:generateContent/);
  assert.equal(seen[1].headers["x-goog-api-key"], "mk");
  assert.ok(!seen[1].url.includes("mk"), "API key must not appear in the URL");

  const a = await askLlm("sys", "usr", { apiKey: "ak", fetchImpl: mk({ content: [{ type: "text", text: "claude" }] }) });
  assert.equal(a, "claude");
  assert.equal(seen[2].headers["x-api-key"], "ak");
});

test("provider is auto-detected from environment keys; empty key disables", () => {
  const keep = { ...process.env };
  try {
    for (const k of ["GROQ_API_KEY", "GEMINI_API_KEY", "ANTHROPIC_API_KEY", "LLM_PROVIDER", "LLM_MODEL"]) delete process.env[k];
    assert.equal(activeProvider(), null);
    process.env.ANTHROPIC_API_KEY = "a";
    assert.equal(activeProvider(), "anthropic");
    process.env.GEMINI_API_KEY = "g";
    assert.equal(activeProvider(), "gemini");
    process.env.GROQ_API_KEY = "q";
    assert.equal(activeProvider(), "groq"); // free providers win by default
    process.env.LLM_PROVIDER = "anthropic";
    assert.equal(activeProvider(), "anthropic");
    assert.equal(activeProvider({ apiKey: "" }), null);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
  }
});

test("failed calls are logged with the reason (no silent failures)", async () => {
  const logs: unknown[][] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => void logs.push(a);
  try {
    const bad = (async () => ({ ok: false, status: 404, text: async () => '{"error":"model not found"}', json: async () => ({}) })) as unknown as typeof fetch;
    await assert.rejects(askLlm("s", "u", { provider: "groq", apiKey: "k", fetchImpl: bad, retries: 0 }), /404/);
  } finally {
    console.warn = orig;
  }
  assert.ok(logs.some((l) => String(l[l.length - 1]).includes("model not found")));
});

const FACTS = { revenue24hCents: 58_646, revenuePrev24hCents: 56_000, payments24h: 10, failed24h: 1, failureRatePct: 10, topFailureCode: "card_declined" };

test("briefing: model gets dollars; ungrounded numbers, cut-off text and truncation are rejected", async () => {
  const { numbersGrounded, llmFacts, dailySummary } = await import("@/lib/llm/insights");
  const f = llmFacts(FACTS);
  assert.equal(f.revenueLast24hUsd, 586.46);
  assert.equal(f.revenueChangePct, 4.7);

  assert.equal(numbersGrounded("Revenue was $586.46, up 4.7% from yesterday. 1 of 10 payments failed (10%).", FACTS), true);
  assert.equal(numbersGrounded("Revenue was 58646 cents.", FACTS), false); // the real bug we hit
  assert.equal(numbersGrounded("Revenue grew 12% this week.", FACTS), false); // invented number

  const groqReply = (text: string) =>
    (async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text }, finish_reason: "stop" }] }) })) as unknown as typeof fetch;
  const llm = (text: string) => ({ apiKey: "k", provider: "groq" as const, retries: 0, fetchImpl: groqReply(text) });

  const good = await dailySummary(FACTS, llm("Net revenue was $586.46, up 4.7% on the previous day. One of 10 payments failed, mostly card declines."));
  assert.equal(good.source, "llm");
  const cut = await dailySummary(FACTS, llm("Revenue in the last 24 hours was $586.46. The"));
  assert.equal(cut.source, "rules");
  const wrongUnits = await dailySummary(FACTS, llm("Revenue in the last 24 hours was 58646 cents, which is healthy overall."));
  assert.equal(wrongUnits.source, "rules");

  const truncatedByApi = (async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "Revenue was $586.46 and" }, finish_reason: "length" }] }) })) as unknown as typeof fetch;
  const t = await dailySummary(FACTS, { apiKey: "k", provider: "groq", retries: 0, fetchImpl: truncatedByApi });
  assert.equal(t.source, "rules");
});

test("groq gpt-oss requests use low reasoning effort and a generous token budget", async () => {
  let body: any;
  const spy = (async (_u: string, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }) };
  }) as unknown as typeof fetch;
  await askLlm("s", "u", { provider: "groq", apiKey: "k", model: "openai/gpt-oss-120b", fetchImpl: spy }, 220);
  assert.equal(body.reasoning_effort, "low");
  assert.ok(body.max_tokens >= 1000);
  await askLlm("s", "u", { provider: "groq", apiKey: "k", model: "llama-x", fetchImpl: spy }, 220);
  assert.equal(body.reasoning_effort, undefined);
});

test("explainer: unsafe model advice cannot override policy for timeouts and fraud", async () => {
  const store = new MemoryStore(NOW);
  const base = (await store.listPayments({ status: "failed", limit: 1 }))[0];
  const answer = (text: string) =>
    (async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text }, finish_reason: "stop" }] }) })) as unknown as typeof fetch;
  const risky = '{"explanation":"It timed out.","suggestedAction":"Retry the payment after a few minutes."}';
  const deps = (t: string) => ({ apiKey: "k", provider: "groq" as const, retries: 0, fetchImpl: answer(t) });

  const timeout = await explainFailure({ ...base, failureCode: "processor_timeout" }, deps(risky));
  assert.equal(timeout.source, "llm");
  assert.match(timeout.suggestedAction, /before retrying/i);
  assert.ok(!/after a few minutes/i.test(timeout.suggestedAction));

  const fraud = await explainFailure({ ...base, failureCode: "fraud_suspected" }, deps(risky));
  assert.match(fraud.suggestedAction, /Do not retry/i);

  // non-critical codes may use the model's own wording
  const declined = await explainFailure({ ...base, failureCode: "card_declined" }, deps('{"explanation":"Bank declined.","suggestedAction":"Ask for another card."}'));
  assert.equal(declined.suggestedAction, "Ask for another card.");

  // the policy text is passed to the model as context
  let sent = "";
  const spy = (async (_u: string, init: RequestInit) => {
    sent = String(init.body);
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: risky }, finish_reason: "stop" }] }) };
  }) as unknown as typeof fetch;
  await explainFailure({ ...base, failureCode: "processor_timeout" }, { apiKey: "k", provider: "groq", retries: 0, fetchImpl: spy });
  assert.ok(sent.includes("requiredAction") && sent.includes("before retrying"));
});
