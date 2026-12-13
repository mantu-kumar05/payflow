# PayFlow – System Design

## 1. Problem
Payment operators need to see money movement as it happens, find problem payments fast, and understand failures without digging through logs. The system must **never** double-charge, lose a state change, or show totals that disagree with the underlying money movement.

**Scope (v1):** single currency (USD), one processor integration via signed webhooks, one organisation. Out of scope: real card processing, multi-tenant isolation, RBAC.

## 2. Architecture

```
 Browser (React, Next.js App Router)
        │  fetch, httpOnly session cookie
        ▼
 Next.js Route Handlers  (/api/*)        ← Vercel serverless
   ├─ auth + rate limiting + error mapping   (lib/http.ts)
   ├─ Service layer  (lib/service.ts)        ← all business rules, no framework imports
   │    ├─ Domain: state machine, ledger, idempotency, webhook verification
   │    └─ LLM: NL search, failure explainer, daily briefing  (+ rules fallback)
   └─ Store interface (lib/store/types.ts)
        ├─ PostgresStore  (Neon)  ← production
        └─ MemoryStore            ← local demo + unit tests

 Processor ──signed webhook──► /api/webhooks/processor
 LLM provider (Groq / Gemini / Claude) ◄── only validated, PII-free prompts ── LLM layer
```

**Why this shape:** the service layer depends on a `Store` interface, so the same business logic runs against Postgres in production and an in-memory store in tests (26 tests run in ~1 s with no database). Route handlers are thin: parse, authenticate, call the service, map errors.

## 3. Data model

| Table | Purpose | Key constraints |
|---|---|---|
| `customers` | people who pay | unique email |
| `payments` | one row per payment attempt | `status` CHECK, `amount_cents` 1..5,000,000, partial **unique index on `idempotency_key`** |
| `ledger_entries` | append-only money movement | PK `led_<payment>_<charge|refund>` → a duplicate write is physically impossible |
| `users` | dashboard operators | unique email, scrypt password hash |
| `webhook_events` | processed event ids | PK event id |

Money is stored as **integer cents**, never floats.

## 4. Correctness guarantees

**Payment state machine.** `processing → succeeded | failed`, `succeeded → refunded`. Everything else (including repeats) is rejected with `409 INVALID_TRANSITION`. One pure function, `planTransition`, is used by both stores, so the rule exists in exactly one place.

**Ledger as source of truth.** `succeeded` writes +amount, `refunded` writes −amount, in the **same DB transaction** as the status update (`SELECT … FOR UPDATE` on the payment row). Dashboard revenue, refunds and customer totals are all derived from the ledger, and tests assert they reconcile.

**Idempotency.** `POST /api/payments` accepts an `Idempotency-Key`. Same key + same body → the original payment is returned (`replayed: true`). Same key + different body → `422`. Two concurrent requests with one key are resolved by the unique index; the loser re-reads the winner's row. (A test caught a real check-then-write race in the in-memory store while this was being built.)

**Webhooks.** HMAC-SHA256 over `timestamp.body`, constant-time comparison, 5-minute replay window. Events are applied through the same state machine; replays and out-of-order events return `200 {status:"ignored"}` so the processor stops retrying, while genuine failures return non-2xx so it retries.

## 5. LLM integration

Three features, chosen from how an operator actually uses the dashboard:

| Feature | Input to model | Output used for |
|---|---|---|
| Natural-language search ("failed payments over $200 last week") | the query + current time | a **validated filter object** |
| Failure explainer | failure code, amount, timestamp | 2-sentence explanation + suggested action |
| Daily briefing | numbers computed in code | 2–3 sentence narrative |

**Design rules**
1. **The model never touches the database.** Search output is parsed, then passed through `validateFilter` (whitelist of keys, type/range clamps, text sanitised) and executed with parameterised queries. Prompt injection can at worst produce an odd filter.
2. **Numbers come from code.** The briefing model only narrates facts we computed.
3. **No PII to the model.** Customer names/emails are never sent (tested with a spy on the HTTP body).
4. **Always degrade gracefully.** Timeout (8 s), one retry, then a deterministic rules implementation. With no API key the product works identically, labelled "rules" in the UI.
5. **Cost/abuse control.** Provider-agnostic adapter (`lib/llm/provider.ts`) defaulting to free tiers (Groq, Gemini); per-user rate limit on AI endpoints; short `max_tokens`; failures are logged with the provider's error, never silent.

## 6. Security
- Passwords: scrypt with per-user salt. Sessions: HS256 JWT in an `httpOnly`, `SameSite=Lax`, `Secure` (prod) cookie; tokens expire in 7 days; `SESSION_SECRET` is mandatory in production.
- Login/signup rate-limited; unknown-email logins run a dummy hash so timing does not reveal which emails exist.
- All inputs validated server-side; unexpected errors return a generic 500 (no stack traces); queries are parameterised.

## 7. Trade-offs and known limits (deliberate, documented)
| Limit | Why acceptable now | Path forward |
|---|---|---|
| Rate limiter is per serverless instance | demo scale | Upstash Redis / Vercel KV |
| In-memory store when `DATABASE_URL` unset | zero-setup local demo | never used in production |
| Dashboard aggregates computed in app code over ≤5,000 rows | simple, testable | SQL aggregates / materialised daily rollups |
| Single currency | totals only valid within one currency | `currency` already stored; add per-currency rollups |
| No roles/permissions (any signed-in user can transition payments) | single-operator demo | `role` claim in the JWT + service-level checks |
| Processor is simulated (`npm run webhook:send`) | no live merchant account | Stripe test-mode adapter behind the same webhook endpoint |

## 8. Testing
`npm test` (Node ≥ 22.18, no dependencies needed): state machine, ledger invariants, webhook signature (valid/tampered/stale/missing), password + token handling, idempotency (including a concurrency test), webhook replay/out-of-order handling, LLM fallbacks (HTTP error, garbage output, timeout, retry), prompt-injection sanitising, PII-not-sent, and that dashboard numbers reconcile with the ledger. CI runs tests and a production build on every push.
