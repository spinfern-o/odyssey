import type { FulfillmentMode } from '../db/schema';
import type { Settings } from './schemas';

/** Integer cents only. The fee applies to delivery. */
export function computeTotals(
  mode: FulfillmentMode,
  lines: readonly { unitPriceCents: number; quantity: number }[],
  settings: Settings,
): { subtotalCents: number; feeCents: number; totalCents: number } {
  const subtotalCents = lines.reduce((sum, l) => sum + l.unitPriceCents * l.quantity, 0);
  const feeCents = mode === 'delivery' ? settings.deliveryFeeCents : 0;
  return { subtotalCents, feeCents, totalCents: subtotalCents + feeCents };
}
