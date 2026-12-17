import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { customers, quoteLines, quotes } from '../db/schema';
import { QUOTE_TTL_MS } from '../lib/ttl';
import type { Clock } from './clock';
import { loadCart } from './cart.read';
import { evaluate, fulfillmentAt } from './eligibility';
import { DomainError } from './errors';
import { computeTotals } from './pricing';
import type { QuoteInput, QuoteView } from './schemas';
import { getSettings } from './settings.read';
import type { TenantContext } from './tenant';


export async function createQuote(db: Db, ctx: TenantContext, clock: Clock, input: QuoteInput): Promise<QuoteView> {
  const [customer] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.restaurantId, ctx.restaurantId), eq(customers.id, input.customerId)));
  if (!customer) throw new DomainError('NOT_FOUND', 'Customer not found');

  // Deliberately outside the insert transaction: a quote is advisory, and submit re-validates under FOR SHARE.
  const now = clock();
  const settings = await getSettings(db, ctx);
  const cart = await loadCart(db, ctx, input.items);
  const reasons = evaluate({ settings, mode: input.mode, now, cart });
  if (reasons.length > 0) throw new DomainError('INELIGIBLE', 'Cart is not eligible', { reasons });

  const lines = cart.flatMap((l) =>
    l.item ? [{ menuItemId: l.menuItemId, name: l.item.name, quantity: l.quantity, unitPriceCents: l.item.priceCents }] : [],
  );
  const totals = computeTotals(input.mode, lines, settings);
  const fulfil = fulfillmentAt(settings, now);
  const expiresAt = new Date(now.getTime() + QUOTE_TTL_MS);

  const id = await db.transaction(async (tx) => {
    const [quote] = await tx
      .insert(quotes)
      .values({
        restaurantId: ctx.restaurantId,
        customerId: input.customerId,
        mode: input.mode,
        ...totals,
        fulfillmentAt: fulfil,
        createdAt: now,
        expiresAt,
      })
      .returning({ id: quotes.id });
    if (!quote) throw new DomainError('INTERNAL', 'Quote insert returned no row');
    await tx.insert(quoteLines).values(
      lines.map((l, i) => ({
        restaurantId: ctx.restaurantId,
        quoteId: quote.id,
        lineNo: i + 1,
        menuItemId: l.menuItemId,
        quantity: l.quantity,
        unitPriceCents: l.unitPriceCents,
      })),
    );
    return quote.id;
  });

  return {
    id,
    mode: input.mode,
    ...totals,
    lines: lines.map((l) => ({ ...l, lineTotalCents: l.unitPriceCents * l.quantity })),
    fulfillmentAt: fulfil.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}
