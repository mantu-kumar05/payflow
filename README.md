# PayFlow

**Payment Operations Platform with AI-assisted search and failure analysis**

![PayFlow dashboard](docs/payflow-dashboard.png)

PayFlow is a payment operations dashboard backed by a real API and database. It tracks payments through a strict state machine, records every money movement in an append-only ledger, accepts signed processor webhooks, and uses an LLM (free Groq or Gemini tier, or Claude) to turn plain-English questions into safe filters and to explain failed payments. Demo data is synthetic.

## 🚀 Features

- **Payment lifecycle:** `processing → succeeded | failed`, `succeeded → refunded`; illegal moves are rejected
- **Ledger-backed revenue:** revenue, refunds and customer totals are derived from an append-only ledger
- **Idempotent payment creation** via the `Idempotency-Key` header (safe retries, concurrency-safe)
- **Signed webhooks** (HMAC-SHA256, replay window, duplicate and out-of-order handling)
- **AI search:** "failed payments over $200 last week" → validated filter (the model never writes SQL)
- **AI failure explainer** and **daily briefing** (numbers computed in code, narrated by the model)
- Works **without an API key** using deterministic fallbacks, clearly labelled in the UI
- Session auth (httpOnly cookie), rate limiting, input validation
- 26 automated tests, GitHub Actions CI

## 🏗️ Architecture

```
Browser ──► Next.js route handlers (/api/*) ──► Service layer ──► Store interface
                  │                                  │               ├─ PostgreSQL (Neon)
           auth · rate limit · errors         domain rules + LLM     └─ In-memory (tests/demo)
                                                     │
Processor ── signed webhook ──► /api/webhooks/processor      LLM provider (validated, PII-free)
```

Full design, data model, guarantees and trade-offs: **[docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md)**.

## 🛠️ Technology Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 16 (App Router), React 19, TypeScript |
| Styling | Tailwind CSS 4, shadcn/ui |
| Database | PostgreSQL (Neon) via `postgres` |
| Auth | scrypt password hashing, HS256 session cookie |
| AI | Groq / Google Gemini (free tiers) or Anthropic Claude, with a deterministic rules fallback |
| Tests / CI | `node:test`, GitHub Actions |

## ⚙️ Getting Started

**Prerequisites:** Node.js 22.18+ (needed for `npm test`; the app itself runs on Node 20+).

```bash
git clone https://github.com/mantu-kumar05/payflow.git
cd payflow
npm install
cp .env.example .env.local     # Windows: copy .env.example .env.local
npm run dev
```

Open http://localhost:3000 and click **Use demo account** (`demo@payflow.dev` / `demo1234`).
With `DATABASE_URL` empty the app uses a seeded in-memory store, which resets on restart.

### Use PostgreSQL
1. Create a free database at [neon.tech](https://neon.tech) and copy the **pooled** connection string.
2. Put it in `.env.local` as `DATABASE_URL=...`
3. `npm run db:setup` (creates tables and seeds demo data; add `-- --reset` to start over)

### Enable the AI features (free)
1. Create a free API key at [console.groq.com](https://console.groq.com) (or [Google AI Studio](https://aistudio.google.com) for Gemini).
2. Put it in `.env.local` as `GROQ_API_KEY=...` (or `GEMINI_API_KEY=...`) and restart `npm run dev`.
3. Check `GET /api/health` → `"analyst": "llm"` and the provider name. Failed AI calls print `[payflow:llm]` errors in the server log and fall back to rules.

Set `LLM_MODEL` to override the default model if your provider has retired it.

### Simulate the processor
```bash
WEBHOOK_SECRET=whsec_change_me npm run webhook:send -- pi_8f29d1 payment.succeeded
```
(Windows CMD: `set WEBHOOK_SECRET=whsec_change_me` first.) Replaying the same call returns `ignored`.

## 🔌 API

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/auth/signup` · `/login` · `/logout` | Session management |
| GET | `/api/auth/me` | Current user |
| GET | `/api/payments` | List/filter (`status`, `q`, `min`, `max`) |
| POST | `/api/payments` | Create (supports `Idempotency-Key`) |
| POST | `/api/payments/{id}/transition` | `{ "to": "succeeded" \| "failed" \| "refunded", "failureCode"? }` |
| POST | `/api/payments/{id}/explain` | AI failure analysis |
| POST | `/api/ai/search` | `{ "query": "..." }` → interpreted filter + results |
| GET | `/api/ai/summary` | Daily briefing |
| GET | `/api/overview` · `/api/customers` | Dashboard data |
| POST | `/api/webhooks/processor` | Signed processor events |
| GET | `/api/health` | Store and analyst mode |

## ☁️ Deploy (Vercel + Neon)

1. Push to GitHub, import the repo in Vercel.
2. Add environment variables: `DATABASE_URL`, `SESSION_SECRET` (32+ random chars), `WEBHOOK_SECRET`, optionally `GROQ_API_KEY` or `GEMINI_API_KEY`.
3. Run `npm run db:setup` once locally with the same `DATABASE_URL`.
4. Deploy, then check `/api/health`.

## 🧪 Tests

```bash
npm test
```

## ⚠️ Limitations

Single currency, simulated processor, no role-based permissions, per-instance rate limiting. See the trade-off table in the design doc.

## 📄 License

Educational, demonstration and portfolio use.
