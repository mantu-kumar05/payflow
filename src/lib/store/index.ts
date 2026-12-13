import { MemoryStore } from "./memory";
import { PostgresStore } from "./postgres";
import type { Store } from "./types";

const g = globalThis as unknown as { __payflowStore?: Store };

/**
 * DATABASE_URL set  -> PostgreSQL (production).
 * DATABASE_URL unset -> seeded in-memory demo store (local dev only; resets on restart).
 */
export function getStore(): Store {
  if (!g.__payflowStore) {
    const url = process.env.DATABASE_URL;
    g.__payflowStore = url ? new PostgresStore(url) : new MemoryStore();
  }
  return g.__payflowStore;
}
