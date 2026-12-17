import type { DayWindow } from './schemas';

// Mirrored in apps/web/src/format.ts (weekday names, HH:MM, euro formatting); keep in step.
/** Index = weekday as stored (0 = Sunday), in Intl's en-US short form. */
export const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const WEEKDAYS: ReadonlyMap<string, number> = new Map(WEEKDAY_NAMES.map((name, day) => [name, day]));
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Local weekday (0 = Sunday) and minute-of-day at an instant in a timezone. */
export function localParts(timeZone: string, at: Date): { weekday: number; minute: number } {
  const parts = formatterFor(timeZone).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const weekday = WEEKDAYS.get(get('weekday'));
  if (weekday === undefined) throw new Error(`Unparseable weekday for ${timeZone}`);
  const hour = Number.parseInt(get('hour'), 10);
  const min = Number.parseInt(get('minute'), 10);
  if (!Number.isFinite(hour) || !Number.isFinite(min)) throw new Error(`Unparseable time for ${timeZone}`);
  // Some ICU builds render midnight as "24" under h23.
  return { weekday, minute: (hour % 24) * 60 + min };
}

/** Window start inclusive, end exclusive. A window with closes <= opens carries into the next day. */
export function isOpenAt(hours: readonly DayWindow[], timeZone: string, at: Date): boolean {
  const { weekday, minute } = localParts(timeZone, at);
  const today = hours.find((w) => w.weekday === weekday);
  const yesterday = hours.find((w) => w.weekday === (weekday + 6) % 7);
  if (today) {
    const open = today.closesMin > today.opensMin ? minute >= today.opensMin && minute < today.closesMin : minute >= today.opensMin;
    if (open) return true;
  }
  return Boolean(yesterday && yesterday.closesMin <= yesterday.opensMin && minute < yesterday.closesMin);
}
