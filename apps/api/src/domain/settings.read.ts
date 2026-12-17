import { eq, sql } from 'drizzle-orm';
import type { Executor } from '../db/client';
import { openingHours, restaurantSettings } from '../db/schema';
import { DomainError } from './errors';
import { hoursSchema } from './schemas';
import type { Settings } from './schemas';
import type { TenantContext } from './tenant';

/** One statement (one snapshot), so settings, version and hours always come from the same snapshot. Takes no locks. */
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
      // In a joined select drizzle qualifies every column, so the aggregate stays scoped to this tenant's rows.
      hours: sql<unknown>`coalesce(
        json_agg(json_build_object('weekday', ${openingHours.weekday}, 'opensMin', ${openingHours.opensMin}, 'closesMin', ${openingHours.closesMin}) ORDER BY ${openingHours.weekday})
          FILTER (WHERE ${openingHours.weekday} IS NOT NULL),
        '[]'::json)`,
    })
    .from(restaurantSettings)
    .leftJoin(openingHours, eq(openingHours.restaurantId, restaurantSettings.restaurantId))
    .where(eq(restaurantSettings.restaurantId, ctx.restaurantId))
    .groupBy(restaurantSettings.restaurantId);
  if (!row) throw new DomainError('NOT_FOUND', 'Settings not found');
  return { ...row, hours: hoursSchema.parse(row.hours) };
}
