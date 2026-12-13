# PayFlow

**Payment operations platform with AI-assisted search and failure analysis**

![PayFlow dashboard](docs/payflow-dashboard.png)

PayFlow is a payment operations dashboard backed by a real API and database. It moves payments through a strict state machine, records every money movement in an append-only ledger, accepts signed processor webhooks, and uses an LLM (free Groq or Gemini tier, or Claude) to turn plain-English questions into safe filters and to explain failed payments. All demo data is synthetic; no real money moves.

## Features

**Payments core**
- **Payment lifecycle:** `processing → succeeded | failed`, `succeeded → refunded`. Illegal transitions are rejected.
- **Ledger-backed revenue:** revenue, refunds and customer totals are derived from an append-only ledger, so numbers always reconcile.
- **Idempotent creation** with the `Idempotency-Key` header: retried requests never create a duplicate, even under concurrency.
- **Signed webhooks** (HMAC-SHA256) with a replay window, plus duplicate and out-of-order event handling.
- **Auth and safety:** session auth (httpOnly cookie, scrypt password hashing), rate limiting, input validation.

**AI features**
- **Natural-language search:** "failed payments over $200 last week" becomes a validated filter. The model never writes SQL.
- **Failure explainer:** a plain-language cause and next step for a failed payment. For risky codes (timeouts, suspected fraud) the suggested action comes from policy, never from the model, so the AI cannot advise a blind retry that could double-charge a customer.
- **Daily briefing:** every number is computed in code. The model only narrates, and its text is rejected if it contains a number we did not give it.
- **Works without an API key** using deterministic rules. The UI labels each answer `AI` or `rules`.
- No customer names or emails are sent to the model.

**Quality**
- 32 automated tests (state machine, ledger, idempotency races, webhooks, rate limiting, LLM failures and prompt injection)
- GitHub Actions CI runs tests and a production build on every push

## Screenshots

| AI search | AI failure explainer |
|---|---|
| ![AI search turning "failed payments over 100" into filters](docs/payflow-ai-search.png) | ![Failure explanation with a policy-enforced safe action](docs/payflow-ai-explain.png) |

The explainer on a `processor_timeout` always recommends checking the processor before retrying, because a timeout means the outcome is unknown and a blind retry could charge the customer twice. That action comes from policy, not from the model.

## Architecture

```
Browser ──► Next.js route handlers (/api/*) ──► Service layer ──► Store interface
                 │                                  │               ├─ PostgreSQL (Neon)
          auth · rate limit · errors         domain rules + LLM     └─ In-memory (tests/demo)
                                                    │
Processor ── signed webhook ──► /api/webhooks/processor      LLM provider (validated, PII-free)
```

Full design, data model, guarantees and trade-offs: **[docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md)**.

## Tech stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16 (App Router), React 19, TypeScript |
| Styling | Tailwind CSS 4, shadcn/ui, Lucide icons |
| Database | PostgreSQL (Neon) via `postgres` |
| Auth | scrypt password hashing, HS256 session cookie |
| AI | Groq / Google Gemini (free tiers) or Anthropic Claude, with a rules fallback |
| Tests and CI | `node:test`, GitHub Actions |

## Pages

| Route | Page |
|---|---|
| `/` | Overview: revenue, volume, daily briefing, recent payments |
| `/payments` | Payments list, AI search, create, mark succeeded or failed, refund, explain failure |
| `/customers` | Customers with ledger-derived totals |
| `/profile`, `/settings` | Account pages |
| `/login`, `/signup`, `/forgot-password` | Authentication screens |

## Getting started

**Prerequisites:** Node.js 22.18 or newer (needed for `npm test`; the app itself runs on Node 20+).

```bash
git clone https://github.com/mantu-kumar05/payflow.git
cd payflow
npm install
cp .env.example .env.local     # Windows: copy .env.example .env.local
npm run dev
```

Open http://localhost:3000 and click **Use demo account** (`demo@payflow.dev` / `demo1234`).
With `DATABASE_URL` empty, the app uses a seeded in-memory store that resets on restart.

### Use PostgreSQL
1. Create a free database at [neon.tech](https://neon.tech) and copy the **pooled** connection string.
2. Put it in `.env.local` as `DATABASE_URL=...`
3. Run `npm run db:setup` to create the tables and seed demo data (add `-- --reset` to start over).

### Enable the AI features (free)
1. Create a free API key at [console.groq.com](https://console.groq.com), or at [Google AI Studio](https://aistudio.google.com) for Gemini.
2. Put it in `.env.local` as `GROQ_API_KEY=...` (or `GEMINI_API_KEY=...`) and restart `npm run dev`.
3. Open `GET /api/health`. It should show `"analyst": "llm"` and the provider name.

Failed AI calls print `[payflow:llm]` lines in the server log and fall back to rules. Set `LLM_MODEL` to override the default model if your provider retires it.

### Simulate the processor
```bash
WEBHOOK_SECRET=whsec_change_me npm run webhook:send -- <payment_id> payment.succeeded
```
On Windows CMD, run `set WEBHOOK_SECRET=whsec_change_me` first. Replaying the same call returns `ignored`.

### Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the dev server |
| `npm test` | Run the 32 tests |
| `npm run build` | Production build |
| `npm run start` | Run the production build |
| `npm run db:setup` | Create tables and seed data in PostgreSQL |
| `npm run webhook:send` | Send a signed test webhook |
| `npm run lint` | Run ESLint |

## API

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/auth/signup`, `/login`, `/logout` | Session management |
| GET | `/api/auth/me` | Current user |
| GET | `/api/payments` | List and filter (`status`, `q`, `min`, `max`) |
| POST | `/api/payments` | Create (supports `Idempotency-Key`) |
| POST | `/api/payments/{id}/transition` | `{ "to": "succeeded" \| "failed" \| "refunded", "failureCode"? }` |
| POST | `/api/payments/{id}/explain` | AI failure analysis |
| POST | `/api/ai/search` | `{ "query": "..." }` returns the interpreted filter and results |
| GET | `/api/ai/summary` | Daily briefing |
| GET | `/api/overview`, `/api/customers` | Dashboard data |
| POST | `/api/webhooks/processor` | Signed processor events |
| GET | `/api/health` | Store and analyst mode |

## Deploy (Vercel + Neon)

1. Push to GitHub and import the repo in Vercel.
2. Add environment variables: `DATABASE_URL`, `SESSION_SECRET` (32+ random characters), `WEBHOOK_SECRET`, and optionally `GROQ_API_KEY` or `GEMINI_API_KEY`.
3. Run `npm run db:setup` once locally with the same `DATABASE_URL`.
4. Deploy, then check `/api/health`. It should show `"store": "postgres"`.

## Limitations

Single currency, simulated processor (no real payment provider), no role-based permissions, and per-instance rate limiting. See the trade-off table in the design doc.

## License

Educational, demonstration and portfolio use.