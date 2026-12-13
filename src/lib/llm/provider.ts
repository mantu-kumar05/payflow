// One small adapter for several LLM providers. Free options: Groq, Google Gemini. Paid: Anthropic.
// With no key configured the app uses deterministic rules (see nlquery.ts / insights.ts).

export type Provider = "groq" | "gemini" | "anthropic";

export interface LlmDeps {
  provider?: Provider;
  apiKey?: string;
  model?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
}

const DEFAULT_MODEL: Record<Provider, string> = {
  groq: "openai/gpt-oss-120b",
  gemini: "gemini-2.5-flash",
  anthropic: "claude-haiku-5-5",
};

export interface ResolvedLlm {
  provider: Provider | null;
  apiKey: string;
  model: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  retries: number;
}

export function resolveLlm(deps: LlmDeps = {}): ResolvedLlm {
  const env = process.env;
  let provider: Provider | null = null;
  let apiKey = "";

  if (deps.apiKey !== undefined) {
    // Explicit config (tests, or callers that pass their own key); empty string = disabled.
    apiKey = deps.apiKey;
    provider = apiKey ? (deps.provider ?? "anthropic") : null;
  } else {
    const wanted = (deps.provider ?? env.LLM_PROVIDER) as Provider | undefined;
    const keys: Record<Provider, string | undefined> = {
      groq: env.GROQ_API_KEY,
      gemini: env.GEMINI_API_KEY,
      anthropic: env.ANTHROPIC_API_KEY,
    };
    const order: Provider[] = wanted && keys[wanted] ? [wanted] : ["groq", "gemini", "anthropic"];
    for (const p of order) {
      if (keys[p]) {
        provider = p;
        apiKey = keys[p] as string;
        break;
      }
    }
  }

  return {
    provider,
    apiKey,
    model: deps.model ?? env.LLM_MODEL ?? DEFAULT_MODEL[provider ?? "anthropic"],
    fetchImpl: deps.fetchImpl ?? fetch,
    timeoutMs: deps.timeoutMs ?? 8000,
    retries: deps.retries ?? 1,
  };
}

export function llmEnabled(deps: LlmDeps = {}): boolean {
  return resolveLlm(deps).provider !== null;
}

export function activeProvider(deps: LlmDeps = {}): Provider | null {
  return resolveLlm(deps).provider;
}

function buildRequest(
  cfg: ResolvedLlm,
  system: string,
  user: string,
  maxTokens: number,
): { url: string; headers: Record<string, string>; body: unknown } {
  switch (cfg.provider) {
    case "groq":
      return {
        url: "https://api.groq.com/openai/v1/chat/completions",
        headers: { authorization: `Bearer ${cfg.apiKey}` },
        body: {
          model: cfg.model,
          // Reasoning models (e.g. gpt-oss) spend part of this budget thinking, so leave headroom.
          max_tokens: Math.max(maxTokens * 5, 1200),
          temperature: 0,
          ...(cfg.model.startsWith("openai/gpt-oss") ? { reasoning_effort: "low" } : {}),
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        },
      };
    case "gemini":
      return {
        url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`,
        headers: { "x-goog-api-key": cfg.apiKey },
        body: {
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: "user", parts: [{ text: user }] }],
          // Gemini 2.5 models spend part of this budget on internal reasoning, so leave headroom.
          generationConfig: { maxOutputTokens: Math.max(maxTokens * 5, 1200), temperature: 0 },
        },
      };
    default:
      return {
        url: "https://api.anthropic.com/v1/messages",
        headers: { "x-api-key": cfg.apiKey, "anthropic-version": "2023-06-01" },
        body: { model: cfg.model, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] },
      };
  }
}

function extractText(provider: Provider | null, data: any): { text: string; truncated: boolean } {
  if (provider === "groq") {
    const c = data?.choices?.[0];
    return { text: String(c?.message?.content ?? ""), truncated: c?.finish_reason === "length" };
  }
  if (provider === "gemini") {
    const c = data?.candidates?.[0];
    const parts: { text?: string }[] = c?.content?.parts ?? [];
    return { text: parts.map((p) => p.text ?? "").join(""), truncated: c?.finishReason === "MAX_TOKENS" };
  }
  const blocks: { text?: string }[] = data?.content ?? [];
  return { text: blocks.map((b) => b.text ?? "").join(""), truncated: data?.stop_reason === "max_tokens" };
}

/** One LLM call with timeout + retry. Throws on failure (callers fall back to rules). */
export async function askLlm(system: string, user: string, deps: LlmDeps = {}, maxTokens = 300): Promise<string> {
  const cfg = resolveLlm(deps);
  if (!cfg.provider) throw new Error("LLM disabled");
  const req = buildRequest(cfg, system, user, maxTokens);

  let lastError: unknown;
  for (let attempt = 0; attempt <= cfg.retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    try {
      const res = await cfg.fetchImpl(req.url, {
        method: "POST",
        signal: controller.signal,
        headers: { "content-type": "application/json", ...req.headers },
        body: JSON.stringify(req.body),
      });
      if (!res.ok) {
        const detail = typeof res.text === "function" ? (await res.text().catch(() => "")).slice(0, 200) : "";
        throw new Error(`HTTP ${res.status} ${detail}`.trim());
      }
      const out = extractText(cfg.provider, await res.json());
      const text = out.text.trim();
      if (!text) throw new Error("empty response");
      // A reply cut off by the token limit is never trusted (it may be half a sentence or broken JSON).
      if (out.truncated) throw new Error("response truncated (token limit)");
      return text;
    } catch (e) {
      lastError = e;
      console.warn(`[payflow:llm] ${cfg.provider}/${cfg.model} attempt ${attempt + 1} failed:`, e instanceof Error ? e.message : e);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("LLM failed");
}
