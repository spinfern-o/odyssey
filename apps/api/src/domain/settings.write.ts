import { and, eq, sql } from 'drizzle-orm';
import { inTx } from '../db/client';
import type { Executor } from '../db/client';
import { openingHours, restaurantSettings } from '../db/schema';
import { DomainError } from './errors';
import { settingsSchema, settingsWritableSchema } from './schemas';
import type { SettingsPatch, SettingsReceipt } from './schemas';
import { getSettings } from './settings.read';
import type { TenantContext } from './tenant';

/**
 * Merges the patch over current settings and validates the whole result before writing anything.
 * Lock order: the version-conditional settings UPDATE takes the row lock first, then hours are replaced.
 */
export function patchSettings(
  exec: Executor,
  ctx: TenantContext,
  input: { expectedVersion: number; patch: SettingsPatch },
): Promise<SettingsReceipt> {
  return inTx(exec, async (tx) => {
    const { hours, ...columns } = input.patch;
    const changed = settingsWritableSchema.keyof().options.filter((k) => input.patch[k] !== undefined);
    if (changed.length === 0) throw new DomainError('VALIDATION_FAILED', 'patch must change at least one setting');

    // Undefined entries are omissions, not values; false and 0 survive the filter.
    const defined = Object.fromEntries(Object.entries(input.patch).filter(([, v]) => v !== undefined));
    const merged = settingsSchema.safeParse({ ...(await getSettings(tx, ctx)), ...defined });
    if (!merged.success) throw new DomainError('VALIDATION_FAILED', 'Settings are invalid', merged.error.issues);

    const [row] = await tx
      .update(restaurantSettings)
      .set({ ...columns, version: sql`${restaurantSettings.version} + 1` })
      .where(and(eq(restaurantSettings.restaurantId, ctx.restaurantId), eq(restaurantSettings.version, input.expectedVersion)))
      .returning({ version: restaurantSettings.version });
    if (!row) {
      const current = await getSettings(tx, ctx);
      throw new DomainError('STALE_VERSION', 'Settings changed since they were last read', {
        currentVersion: current.version,
        current,
      });
    }

    if (hours !== undefined) {
      await tx.delete(openingHours).where(eq(openingHours.restaurantId, ctx.restaurantId));
      if (hours.length > 0) {
        await tx.insert(openingHours).values(hours.map((w) => ({ ...w, restaurantId: ctx.restaurantId })));
      }
    }
    return { version: row.version, changed };
  });
}
