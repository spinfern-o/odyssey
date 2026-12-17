import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client';
import { idempotencyKeys, orderEvents, orderLines, orders, quoteLines, quotes, restaurantSettings } from '../db/schema';
import { sha256Hex } from '../lib/hash';
import { loadCart } from './cart.read';
import { isExpired } from './clock';
import type { Clock } from './clock';
import { evaluate, fulfillmentAt } from './eligibility';
import { DomainError } from './errors';
import { getOrder } from './orders.read';
import { computeTotals } from './pricing';
import type { OrderDetail, SubmitOrder } from './schemas';
import { getSettings } from './settings.read';
import type { TenantContext } from './tenant';

// Drizzle wraps the postgres.js error; the SQLSTATE and constraint live on its cause.
const quoteAlreadyUsedSchema = z.object({
  cause: z.object({ code: z.literal('23505'), constraint_name: z.literal('orders_restaurant_id_quote_id') }),
});

/**
 * One transaction at READ COMMITTED. The key insert comes first: a concurrent duplicate blocks on the
 * primary key until the winner commits or rolls back. Any throw rolls back the key row, so only
 * committed successes replay.
 */
export async function submitOrder(
  db: Db,
  ctx: TenantContext,
  clock: Clock,
  input: SubmitOrder & { idempotencyKey: string },
): Promise<{ order: OrderDetail; replayed: boolean }> {
  // UUIDs are case-insensitive; canonicalise so a retry with different casing replays instead of conflicting.
  const quoteId = input.quoteId.toLowerCase();
  const fingerprint = await sha256Hex(JSON.stringify({ quoteId }));
  const now = clock();

  return db.transaction(async (tx) => {
    // 1. Claim the key, or replay / conflict. Runs before any quote check, so a retry after expiry still replays.
    const [claimed] = await tx
      .insert(idempotencyKeys)
      .values({ restaurantId: ctx.restaurantId, key: input.idempotencyKey, fingerprint })
      .onConflictDoNothing()
      .returning({ key: idempotencyKeys.key });
    if (!claimed) {
      const [existing] = await tx
        .select({ fingerprint: idempotencyKeys.fingerprint, orderId: idempotencyKeys.orderId })
        .from(idempotencyKeys)
        .where(and(eq(idempotencyKeys.restaurantId, ctx.restaurantId), eq(idempotencyKeys.key, input.idempotencyKey)));
      if (existing?.fingerprint === fingerprint && existing.orderId) {
        return { order: await getOrder(tx, ctx, existing.orderId), replayed: true };
      }
      throw new DomainError('IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used for a different request');
    }

    // 2. The quote, scoped to the tenant.
    const [quote] = await tx
      .select({
        id: quotes.id,
        customerId: quotes.customerId,
        mode: quotes.mode,
        feeCents: quotes.feeCents,
        totalCents: quotes.totalCents,
        expiresAt: quotes.expiresAt,
      })
      .from(quotes)
      .where(and(eq(quotes.restaurantId, ctx.restaurantId), eq(quotes.id, quoteId)));
    if (!quote) throw new DomainError('NOT_FOUND', 'Quote not found');
    if (isExpired(quote.expiresAt, now)) throw new DomainError('QUOTE_EXPIRED', 'Quote has expired');
    const items = await tx
      .select({ menuItemId: quoteLines.menuItemId, quantity: quoteLines.quantity, unitPriceCents: quoteLines.unitPriceCents })
      .from(quoteLines)
      .where(and(eq(quoteLines.restaurantId, ctx.restaurantId), eq(quoteLines.quoteId, quote.id)))
      .orderBy(asc(quoteLines.lineNo));

    // 3. Lock order: settings row FOR SHARE, hours (plain read), menu items FOR SHARE by id.
    await tx
      .select({ version: restaurantSettings.version })
      .from(restaurantSettings)
      .where(eq(restaurantSettings.restaurantId, ctx.restaurantId))
      .for('share');
    const settings = await getSettings(tx, ctx);
    const cart = await loadCart(tx, ctx, items, { lock: true });

    // 4. Re-evaluate with live data at submit time.
    const reasons = evaluate({ settings, mode: quote.mode, now, cart });
    if (reasons.length > 0) throw new DomainError('INELIGIBLE', 'Cart is no longer eligible', { reasons });

    // 5. Reprice with live prices. evaluate guarantees every line has an item.
    const lines = cart.flatMap((l) =>
      l.item ? [{ menuItemId: l.menuItemId, itemName: l.item.name, unitPriceCents: l.item.priceCents, quantity: l.quantity }] : [],
    );
    const totals = computeTotals(quote.mode, lines, settings);
    // Deliberately stricter than the spec (total only): any line price or fee change also needs a new
    // quote, so the stored snapshot always equals what the customer accepted.
    const linePriceChanged = cart.some((l, i) => l.item?.priceCents !== items[i]?.unitPriceCents); // loadCart keeps input order
    if (totals.totalCents !== quote.totalCents || totals.feeCents !== quote.feeCents || linePriceChanged) {
      throw new DomainError('QUOTE_CHANGED', 'Prices changed since the quote; request a new quote', totals);
    }

    // 6. Order, snapshot lines, creation event, key -> order.
    const status = settings.autoAccept ? 'accepted' : 'pending';
    let orderId: string;
    try {
      const [order] = await tx
        .insert(orders)
        .values({
          restaurantId: ctx.restaurantId,
          quoteId: quote.id,
          customerId: quote.customerId,
          mode: quote.mode,
          status,
          ...totals,
          fulfillmentAt: fulfillmentAt(settings, now),
          createdAt: now,
          version: 1,
        })
        .returning({ id: orders.id });
      if (!order) throw new DomainError('INTERNAL', 'Order insert returned no row');
      orderId = order.id;
    } catch (err) {
      if (quoteAlreadyUsedSchema.safeParse(err).success) {
        throw new DomainError('QUOTE_ALREADY_USED', 'This quote has already been ordered');
      }
      throw err;
    }
    await tx.insert(orderLines).values(
      lines.map((l, i) => ({
        restaurantId: ctx.restaurantId,
        orderId,
        lineNo: i + 1,
        ...l,
        lineTotalCents: l.unitPriceCents * l.quantity,
      })),
    );
    await tx.insert(orderEvents).values({
      restaurantId: ctx.restaurantId,
      orderId,
      fromStatus: null,
      toStatus: status,
      actor: 'customer',
      at: now,
    });
    await tx
      .update(idempotencyKeys)
      .set({ orderId })
      .where(and(eq(idempotencyKeys.restaurantId, ctx.restaurantId), eq(idempotencyKeys.key, input.idempotencyKey)));

    return { order: await getOrder(tx, ctx, orderId), replayed: false };
  });
}
