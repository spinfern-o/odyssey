import { DomainError } from './errors';
import { canonicalTimezone, settingsSchema, settingsWritableSchema } from './schemas';
import type { DayWindow, Settings, SettingsPatch } from './schemas';

// Pure settings rules shared by the write and by proposals. No DB access, so propose.ts can use them.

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

/** Pure: the patch merged over current settings, validated as a whole. Throws VALIDATION_FAILED. */
export function mergeSettings(current: Settings, patch: SettingsPatch): Settings {
  // Undefined entries are omissions, not values; false and 0 survive the filter.
  const defined = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  const merged = settingsSchema.safeParse({ ...current, ...defined });
  if (!merged.success) throw new DomainError('VALIDATION_FAILED', 'Settings are invalid', merged.error.issues);
  return merged.data;
}
