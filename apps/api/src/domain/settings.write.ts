import { and, eq, sql } from 'drizzle-orm';
import { inTx } from '../db/client';
import type { Executor } from '../db/client';
import { openingHours, restaurantSettings } from '../db/schema';
import { DomainError } from './errors';
import { canonicalTimezone, settingsSchema, settingsWritableSchema } from './schemas';
import type { DayWindow, Settings, SettingsPatch, SettingsReceipt } from './schemas';
import { getSettings } from './settings.read';
import type { TenantContext } from './tenant';

const weekKey = (ws: readonly DayWindow[]) =>
  ws
    .map((w) => `${String(w.weekday)}:${String(w.opensMin)}-${String(w.closesMin)}`)
    .sort()
    .join(',');

/**
 * Pure: the part of a valid patch that differs from current settings. Timezone is compared and
 * returned in canonical form; hours compare as a set of windows. false and 0 are values.
 */
export function diffSettingsPatch(current: Settings, patch: SettingsPatch): SettingsPatch {
  const next: SettingsPatch =
    patch.timezone === undefined ? patch : { ...patch, timezone: canonicalTimezone(patch.timezone) };
  const out: SettingsPatch = {};
  const keep = <K extends keyof SettingsPatch>(key: K, value: SettingsPatch[K]) => {
    out[key] = value;
  };
  for (const key of settingsWritableSchema.keyof().options) {
    const differs =
      key === 'hours'
        ? next.hours !== undefined && weekKey(next.hours) !== weekKey(current.hours)
        : next[key] !== undefined && next[key] !== current[key];
    if (differs) keep(key, next[key]);
  }
  return out;
}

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
    // Undefined entries are omissions, not values; false and 0 survive the filter.
    const defined = Object.fromEntries(Object.entries(input.patch).filter(([, v]) => v !== undefined));
    // Validation runs before the version check, so a patch that is both invalid and stale gets 422.
    const merged = settingsSchema.safeParse({ ...current, ...defined });
    if (!merged.success) throw new DomainError('VALIDATION_FAILED', 'Settings are invalid', merged.error.issues);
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
