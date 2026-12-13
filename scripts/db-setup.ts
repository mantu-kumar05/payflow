// Creates the schema and loads the demo dataset into PostgreSQL.
//   npm run db:setup            -> create tables, seed if empty
//   npm run db:setup -- --reset -> drop everything first
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { buildSeed } from "../src/lib/seed";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set. Put it in .env.local or the shell environment.");
  process.exit(1);
}

const sql = postgres(url, { prepare: false, max: 1 });

try {
  if (process.argv.includes("--reset")) {
    await sql`DROP TABLE IF EXISTS webhook_events, ledger_entries, payments, customers, users CASCADE`;
    console.log("Dropped existing tables.");
  }

  await sql.unsafe(readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8"));
  console.log("Schema ready.");

  const [{ count }] = await sql`SELECT COUNT(*)::int AS count FROM customers`;
  if (count > 0) {
    console.log(`Customers table already has ${count} rows; skipping seed. Use --reset to start over.`);
  } else {
    const seed = buildSeed(new Date());
    await sql.begin(async (tx: any) => {
      for (const c of seed.customers) {
        await tx`INSERT INTO customers (id, name, email, created_at) VALUES (${c.id}, ${c.name}, ${c.email}, ${c.createdAt})`;
      }
      for (const p of seed.payments) {
        await tx`INSERT INTO payments (id, customer_id, amount_cents, currency, status, failure_code,
                                       idempotency_key, fingerprint, created_at, updated_at)
                 VALUES (${p.id}, ${p.customerId}, ${p.amountCents}, ${p.currency}, ${p.status}, ${p.failureCode},
                         ${p.idempotencyKey}, ${p.fingerprint}, ${p.createdAt}, ${p.updatedAt})`;
      }
      for (const l of seed.ledger) {
        await tx`INSERT INTO ledger_entries (id, payment_id, type, amount_cents, created_at)
                 VALUES (${l.id}, ${l.paymentId}, ${l.type}, ${l.amountCents}, ${l.createdAt})`;
      }
      const u = seed.user;
      await tx`INSERT INTO users (id, email, name, password_hash, created_at)
               VALUES (${u.id}, ${u.email}, ${u.name}, ${u.passwordHash}, ${u.createdAt})`;
    });
    console.log(
      `Seeded ${seed.customers.length} customers, ${seed.payments.length} payments, ${seed.ledger.length} ledger entries.`,
    );
    console.log("Demo login: demo@payflow.dev / demo1234");
  }
} finally {
  await sql.end();
}
