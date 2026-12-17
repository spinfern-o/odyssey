import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Executor } from '../db/client';
import { restaurantSettings } from '../db/schema';
import { DomainError } from './errors';
import { dayWindowSchema } from './schemas';
import type { Settings } from './schemas';
import type { TenantContext } from './tenant';

const storedHoursSchema = z.array(dayWindowSchema);

/** One statement, so settings, version and hours always come from the same snapshot. Takes no locks. */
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
      // Spelled out with an alias: drizzle renders columns unqualified here, which would bind the
      // correlation to opening_hours itself.
      hours: sql<unknown>`coalesce((
        SELECT json_agg(json_build_object('weekday', oh.weekday, 'opensMin', oh.opens_min, 'closesMin', oh.closes_min) ORDER BY oh.weekday)
        FROM opening_hours oh WHERE oh.restaurant_id = restaurant_settings.restaurant_id
      ), '[]'::json)`,
    })
    .from(restaurantSettings)
    .where(eq(restaurantSettings.restaurantId, ctx.restaurantId));
  if (!row) throw new DomainError('NOT_FOUND', 'Settings not found');
  return { ...row, hours: storedHoursSchema.parse(row.hours) };
}
