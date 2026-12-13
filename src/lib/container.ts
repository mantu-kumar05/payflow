import { createService } from "./service";
import type { Service } from "./service";
import { getStore } from "./store";

const g = globalThis as unknown as { __payflowService?: Service };

export function getService(): Service {
  if (!g.__payflowService) {
    g.__payflowService = createService(getStore(), { webhookSecret: process.env.WEBHOOK_SECRET ?? "" });
  }
  return g.__payflowService;
}
