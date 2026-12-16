import { and, eq, sql } from 'drizzle-orm';
import type { Executor } from '../db/client';
import { menuItems } from '../db/schema';
import { menuItemColumns } from './catalog';
import { DomainError } from './errors';
import { menuItemPatchSchema } from './schemas';
import type { MenuItem, MenuItemPatch } from './schemas';
import type { TenantContext } from './tenant';

/** One version-conditional UPDATE. Touches only menu_items, never restaurant_settings (lock order). */
export async function patchMenuItem(
  exec: Executor,
  ctx: TenantContext,
  input: { menuItemId: string; expectedVersion: number; patch: MenuItemPatch },
): Promise<MenuItem> {
  const patch = menuItemPatchSchema.safeParse(input.patch);
  if (!patch.success) throw new DomainError('VALIDATION_FAILED', 'Menu item patch is invalid', patch.error.issues);
  const tenantItem = and(eq(menuItems.restaurantId, ctx.restaurantId), eq(menuItems.id, input.menuItemId));
  const [row] = await exec
    .update(menuItems)
    .set({ ...patch.data, version: sql`${menuItems.version} + 1` })
    .where(and(tenantItem, eq(menuItems.version, input.expectedVersion)))
    .returning(menuItemColumns);
  if (row) return row;

  const [current] = await exec.select(menuItemColumns).from(menuItems).where(tenantItem);
  if (!current) throw new DomainError('NOT_FOUND', 'Menu item not found');
  throw new DomainError('STALE_VERSION', 'Menu item changed since it was last read', {
    currentVersion: current.version,
    current,
  });
}
