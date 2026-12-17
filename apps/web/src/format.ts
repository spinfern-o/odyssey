// Mirrored by apps/api/src/domain/hours.ts WEEKDAY_NAMES and apps/api/src/domain/propose.ts hhmm/euros; keep in step.
// Single place for display formatting. Money is always integer cents on the wire.
const euro = new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' });

export function formatMoney(cents: number): string {
  return euro.format(cents / 100);
}

/** Weekday indices in the API's order (0 = Sunday); the one list the settings form iterates. */
export const WEEKDAYS: readonly number[] = Array.from({ length: 7 }, (_, i) => i);

const weekdayFmt = new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: 'UTC' });

/** Weekday index as stored by the API: 0 = Sunday. 2024-01-07 was a Sunday. */
export function weekdayName(weekday: number): string {
  return weekdayFmt.format(new Date(Date.UTC(2024, 0, 7 + weekday)));
}

export function minutesToClock(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Returns null when the text is not HH:MM (24:00 allowed for the end of day). */
export function clockToMinutes(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (match === null) return null;
  const total = Number(match[1]) * 60 + Number(match[2]);
  return Number(match[2]) < 60 && total <= 1440 ? total : null;
}

/** Short id for display: the tail, since ids can share a prefix (the seeded ones do) and the tail is what differs. */
export function shortId(id: string): string {
  return id.slice(-8);
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' });
}

/** Narrow a DOM string to one of the generated enum values without a cast. */
export function pick<T extends string>(values: readonly T[], value: string): T | undefined {
  return values.find((v) => v === value);
}
