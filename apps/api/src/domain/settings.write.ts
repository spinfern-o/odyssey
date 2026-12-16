import { and, eq, sql } from 'drizzle-orm';
import { inTx } from '../db/client';
import type { Executor } from '../db/client';
import { openingHours, restaurantSettings } from '../db/schema';
import { DomainError } from './errors';
import { settingsWritableSchema } from './schemas';
import type { Settings, SettingsReceipt, SettingsPatch } from './schemas';
import { diffSettingsPatch, mergeSettings } from './settings.merge';
import { getSettings } from './settings.read';
import type { TenantContext } from './tenant';

const stale = (current: Settings) =>
  new DomainError('STALE_VERSION', 'Settings changed since they were last read', {
    currentVersion: current.version,
    current,
  });

/**
 * Merges the patch over current settings and validates the whole result before writing anything.
 * A patch that changes nothing returns the current version without a write.
 * Lock order: the version-conditional settings UPDATE takes the row lock first, then hours are replaced.
 */
export function patchSettings(
  exec: Executor,
  ctx: TenantContext,
  input: { expectedVersion: number; patch: SettingsPatch },
): Promise<SettingsReceipt> {
  return inTx(exec, async (tx) => {
    const current = await getSettings(tx, ctx);
    // Validation runs before the version check, so a patch that is both invalid and stale gets 422.
    mergeSettings(current, input.patch);
    if (current.version !== input.expectedVersion) throw stale(current);

    const diff = diffSettingsPatch(current, input.patch);
    const changed = settingsWritableSchema.keyof().options.filter((k) => diff[k] !== undefined);
    if (changed.length === 0) return { version: current.version, changed };

    const { hours, ...columns } = diff;
    const [row] = await tx
      .update(restaurantSettings)
      .set({ ...columns, version: sql`${restaurantSettings.version} + 1` })
      .where(and(eq(restaurantSettings.restaurantId, ctx.restaurantId), eq(restaurantSettings.version, input.expectedVersion)))
      .returning({ version: restaurantSettings.version });
    if (!row) throw stale(await getSettings(tx, ctx));

    if (hours !== undefined) {
      await tx.delete(openingHours).where(eq(openingHours.restaurantId, ctx.restaurantId));
      if (hours.length > 0) {
        await tx.insert(openingHours).values(hours.map((w) => ({ ...w, restaurantId: ctx.restaurantId })));
      }
    }
    return { version: row.version, changed };
  });
}
