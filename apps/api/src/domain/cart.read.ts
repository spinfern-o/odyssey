import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Executor } from '../db/client';
import { menuItems } from '../db/schema';
import type { CartLine } from './eligibility';
import type { CartItem } from './schemas';
import type { TenantContext } from './tenant';

export type LoadedCartLine = Omit<CartLine, 'item'> & {
  item: (NonNullable<CartLine['item']> & { name: string }) | undefined;
};

/** Tenant-scoped: an id from another restaurant maps to `item: undefined`, same as an unknown id. */
export async function loadCart(
  tx: Executor,
  ctx: TenantContext,
  items: readonly CartItem[],
  opts: { lock: boolean } = { lock: false },
): Promise<LoadedCartLine[]> {
  if (items.length === 0) return [];
  const ids = [...new Set(items.map((i) => i.menuItemId))];
  const query = tx
    .select({ id: menuItems.id, name: menuItems.name, priceCents: menuItems.priceCents, available: menuItems.available })
    .from(menuItems)
    .where(and(eq(menuItems.restaurantId, ctx.restaurantId), inArray(menuItems.id, ids)))
    .orderBy(asc(menuItems.id));
  const rows = await (opts.lock ? query.for('share') : query);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return items.map(({ menuItemId, quantity }) => ({ menuItemId, quantity, item: byId.get(menuItemId) }));
}
