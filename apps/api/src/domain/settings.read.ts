import { asc, eq } from 'drizzle-orm';
import type { Executor } from '../db/client';
import { openingHours, restaurantSettings } from '../db/schema';
import { DomainError } from './errors';
import type { Settings } from './schemas';
import type { TenantContext } from './tenant';

export async function getSettings(db: Executor, ctx: TenantContext): Promise<Settings> {
  const [row] = await db
    .select({
      acceptingOrders: restaurantSettings.acceptingOrders,
      pickupEnabled: restaurantSettings.pickupEnabled,
      deliveryEnabled: restaurantSettings.deliveryEnabled,
      timezone: restaurantSettings.timezone,
      prepMinutes: restaurantSettings.prepMinutes,
      pickupMinCents: restaurantSettings.pickupMinCents,
      deliveryMinCents: restaurantSettings.deliveryMinCents,
      deliveryFeeCents: restaurantSettings.deliveryFeeCents,
      autoAccept: restaurantSettings.autoAccept,
      version: restaurantSettings.version,
    })
    .from(restaurantSettings)
    .where(eq(restaurantSettings.restaurantId, ctx.restaurantId));
  if (!row) throw new DomainError('NOT_FOUND', 'Settings not found');

  const hours = await db
    .select({ weekday: openingHours.weekday, opensMin: openingHours.opensMin, closesMin: openingHours.closesMin })
    .from(openingHours)
    .where(eq(openingHours.restaurantId, ctx.restaurantId))
    .orderBy(asc(openingHours.weekday));
  return { ...row, hours };
}
