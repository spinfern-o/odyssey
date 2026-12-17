import { z } from 'zod';
import { MAX_QUANTITY } from '../lib/cart-limits';
import type { FulfillmentMode } from '../db/schema';
import { isOpenAt } from './hours';
import { computeTotals } from './pricing';
import type { Settings } from './schemas';

export const REASON_CODES = [
  'ORDERING_DISABLED',
  'MODE_DISABLED',
  'CLOSED_AT_FULFILLMENT',
  'ITEM_NOT_FOUND',
  'ITEM_UNAVAILABLE',
  'INVALID_QUANTITY',
  'BELOW_MINIMUM',
] as const;

export const reasonSchema = z.object({
  code: z.enum(REASON_CODES),
  menuItemId: z.string().optional(),
  quantity: z.number().optional(),
  requiredCents: z.number().int().optional(),
  subtotalCents: z.number().int().optional(),
});
export type Reason = z.infer<typeof reasonSchema>;

export type CartLine = {
  menuItemId: string;
  quantity: number;
  item: { priceCents: number; available: boolean } | undefined;
};

export function fulfillmentAt(settings: Settings, now: Date): Date {
  return new Date(now.getTime() + settings.prepMinutes * 60_000);
}

/** Order: settings reasons, line reasons in cart order, then BELOW_MINIMUM over the valid lines. */
export function evaluate(input: {
  settings: Settings;
  mode: FulfillmentMode;
  now: Date;
  cart?: readonly CartLine[];
}): Reason[] {
  const { settings, mode, now, cart = [] } = input;
  const reasons: Reason[] = [];
  if (!settings.acceptingOrders) reasons.push({ code: 'ORDERING_DISABLED' });
  if (!(mode === 'pickup' ? settings.pickupEnabled : settings.deliveryEnabled)) reasons.push({ code: 'MODE_DISABLED' });
  if (!isOpenAt(settings.hours, settings.timezone, fulfillmentAt(settings, now))) {
    reasons.push({ code: 'CLOSED_AT_FULFILLMENT' });
  }

  const valid: { unitPriceCents: number; quantity: number }[] = [];
  for (const { menuItemId, quantity, item } of cart) {
    if (!item) reasons.push({ code: 'ITEM_NOT_FOUND', menuItemId });
    else if (!item.available) reasons.push({ code: 'ITEM_UNAVAILABLE', menuItemId });
    else if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      reasons.push({ code: 'INVALID_QUANTITY', menuItemId, quantity });
    } else valid.push({ unitPriceCents: item.priceCents, quantity });
  }

  if (valid.length > 0) {
    const { subtotalCents } = computeTotals(mode, valid, settings);
    const requiredCents = mode === 'pickup' ? settings.pickupMinCents : settings.deliveryMinCents;
    if (subtotalCents < requiredCents) reasons.push({ code: 'BELOW_MINIMUM', requiredCents, subtotalCents });
  }
  return reasons;
}
