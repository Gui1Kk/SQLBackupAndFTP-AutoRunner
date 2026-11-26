import { deliverOneWebhook, materializeWebhookDeliveries } from './webhooks.ts';

export async function drainWebhookQueue(maxDeliveries = 5, maxDurationMs = 15_000) {
  const limit = Math.max(0, Math.min(Number(maxDeliveries) || 5, 50));
  const deadline = Date.now() + Math.max(1_000, Number(maxDurationMs) || 15_000);
  const materialized = await materializeWebhookDeliveries(Math.max(25, limit * 20));
  let delivered = 0;
  for (let index = 0; index < limit; index += 1) {
    if (Date.now() >= deadline) break;
    if (!(await deliverOneWebhook())) break;
    delivered += 1;
  }
  return { materialized, delivered };
}
