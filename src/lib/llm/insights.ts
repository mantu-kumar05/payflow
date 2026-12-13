import type { Payment } from "../domain/payment";
import { askLlm, llmEnabled } from "./provider";
import type { LlmDeps } from "./provider";

export interface Explanation {
  explanation: string;
  suggestedAction: string;
  source: "llm" | "rules";
}

const KNOWLEDGE: Record<string, { cause: string; action: string }> = {
  card_declined: {
    cause: "The issuing bank declined the card without giving a specific reason.",
    action: "Ask the customer to retry with another card or contact their bank.",
  },
  insufficient_funds: {
    cause: "The card or account did not have enough available balance.",
    action: "Offer a smaller amount or another payment method; retry later is usually safe.",
  },
  expired_card: {
    cause: "The card on file is past its expiry date.",
    action: "Ask the customer to update their card details.",
  },
  processor_timeout: {
    cause: "The payment processor did not respond in time, so the outcome is unknown.",
    action: "Check the processor dashboard before retrying to avoid a duplicate charge.",
  },
  fraud_suspected: {
    cause: "Risk checks flagged this payment as potentially fraudulent.",
    action: "Do not retry automatically; review the customer and escalate to risk.",
  },
  unknown: {
    cause: "The processor reported a failure without a recognised reason.",
    action: "Check processor logs and retry once if the customer confirms.",
  },
};

export function rulesExplain(p: Pick<Payment, "failureCode" | "status">): Explanation {
  if (p.status !== "failed") {
    return {
      explanation: `This payment is ${p.status}; there is no failure to explain.`,
      suggestedAction: "No action needed.",
      source: "rules",
    };
  }
  const k = KNOWLEDGE[p.failureCode ?? "unknown"] ?? KNOWLEDGE.unknown;
  return { explanation: k.cause, suggestedAction: k.action, source: "rules" };
}

// For these codes the safe next step is fixed by policy. The model may explain, but never decides the action.
const POLICY_ACTION_CODES = new Set(["processor_timeout", "fraud_suspected"]);

const EXPLAIN_SYSTEM = `You are a payments support analyst. Given facts about ONE failed payment,
reply with ONLY JSON: {"explanation":"<=2 sentences, plain language","suggestedAction":"<=1 sentence"}.
Use only the provided facts. Do not invent amounts, names or bank details. No personal data is provided.
"knownCause" and "requiredAction" come from company policy. Your explanation must agree with knownCause and
your suggestedAction must agree with requiredAction. Never advise retrying a payment unless requiredAction says so.`;

export async function explainFailure(p: Payment, deps: LlmDeps = {}): Promise<Explanation> {
  const fallback = rulesExplain(p);
  if (p.status !== "failed" || !llmEnabled(deps)) return fallback;
  try {
    // Privacy: no customer name/email is sent to the model.
    const facts = {
      failureCode: p.failureCode,
      amountUsd: p.amountCents / 100,
      createdAt: p.createdAt,
      knownCause: fallback.explanation,
      requiredAction: fallback.suggestedAction,
    };
    const text = await askLlm(EXPLAIN_SYSTEM, JSON.stringify(facts), deps, 220);
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error("no JSON");
    const j = JSON.parse(m[0]);
    if (typeof j.explanation !== "string" || typeof j.suggestedAction !== "string") throw new Error("bad shape");
    return {
      explanation: j.explanation.slice(0, 400),
      // Safety-critical failure codes always use the policy action, whatever the model says.
      suggestedAction: POLICY_ACTION_CODES.has(p.failureCode ?? "")
        ? fallback.suggestedAction
        : j.suggestedAction.slice(0, 250),
      source: "llm",
    };
  } catch {
    return fallback;
  }
}

export interface SummaryFacts {
  revenue24hCents: number;
  revenuePrev24hCents: number;
  payments24h: number;
  failed24h: number;
  failureRatePct: number;
  topFailureCode: string | null;
}

const usd = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function rulesSummary(f: SummaryFacts): string {
  const delta =
    f.revenuePrev24hCents > 0
      ? ((f.revenue24hCents - f.revenuePrev24hCents) / f.revenuePrev24hCents) * 100
      : null;
  const trend = delta === null ? "" : ` (${delta >= 0 ? "up" : "down"} ${Math.abs(delta).toFixed(1)}% vs the previous 24 hours)`;
  const fail =
    f.failed24h === 0
      ? "No payments failed."
      : `${f.failed24h} of ${f.payments24h} payments failed (${f.failureRatePct.toFixed(1)}%)${f.topFailureCode ? `, most often ${f.topFailureCode.replace(/_/g, " ")}` : ""}.`;
  return `Net revenue in the last 24 hours was ${usd(f.revenue24hCents)}${trend}. ${fail}`;
}

const SUMMARY_SYSTEM = `You write a 2-3 sentence daily briefing for a payments operations dashboard.
All money values in the JSON are in US dollars. Use ONLY the numbers in the JSON; never compute new numbers
or add facts. Write complete sentences. Plain text, no markdown.`;

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;

/** Facts handed to the model: dollars (not cents) and the % change already computed. */
export function llmFacts(f: SummaryFacts) {
  return {
    revenueLast24hUsd: round(f.revenue24hCents / 100, 2),
    revenuePrevious24hUsd: round(f.revenuePrev24hCents / 100, 2),
    revenueChangePct:
      f.revenuePrev24hCents > 0
        ? round(((f.revenue24hCents - f.revenuePrev24hCents) / f.revenuePrev24hCents) * 100, 1)
        : null,
    paymentsLast24h: f.payments24h,
    failedPayments: f.failed24h,
    failureRatePct: round(f.failureRatePct, 1),
    mostCommonFailureReason: f.topFailureCode,
  };
}

/** Every number in the model's text must come from the facts (the model only narrates). */
export function numbersGrounded(text: string, facts: SummaryFacts): boolean {
  const allowed = new Set<number>([24]);
  for (const v of Object.values(llmFacts(facts))) {
    if (typeof v === "number") {
      allowed.add(v);
      allowed.add(Math.round(v));
      allowed.add(round(v, 1));
      allowed.add(Math.abs(v));
      allowed.add(Math.abs(Math.round(v)));
      allowed.add(Math.abs(round(v, 1)));
    }
  }
  const found = text.match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
  return found.every((raw) => {
    const n = parseFloat(raw.replace(/,/g, ""));
    return [...allowed].some((a) => Math.abs(a - n) < 0.011);
  });
}

const looksComplete = (t: string) => t.length >= 30 && /[.!?]["')]?$/.test(t);

export async function dailySummary(
  f: SummaryFacts,
  deps: LlmDeps = {},
): Promise<{ text: string; source: "llm" | "rules" }> {
  const fallback = { text: rulesSummary(f), source: "rules" as const };
  if (!llmEnabled(deps)) return fallback;
  try {
    const text = (await askLlm(SUMMARY_SYSTEM, JSON.stringify(llmFacts(f)), deps, 220)).slice(0, 600);
    if (!looksComplete(text) || !numbersGrounded(text, f)) throw new Error("summary failed validation");
    return { text, source: "llm" };
  } catch {
    return fallback;
  }
}
