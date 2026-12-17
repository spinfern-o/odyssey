export const REDACTED = '[REDACTED]';
/** Stands in for a reference to an object that is already being walked. */
export const CYCLE = '[CYCLE]';
const PHONE_KEY = /phone/i;

// Alternatives are tried left to right at each position, so a UUID or a date is consumed whole (and kept) before the
// phone patterns could match digit groups inside it.
const KEEP = String.raw`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{4}[-.]\d{2}[-.]\d{2}`;
// Plan rule: a plus sign followed by 8 or more digits and spaces.
const PLUS_PHONE = String.raw`\+\d[\d ]{7,}`;
// Unseparated national numbers: 9 or more digits starting with 0 (epoch seconds and cents start with 1-9).
const NATIONAL_PHONE = String.raw`(?<![\d.-])0\d{8,}(?![\d.-])`;
// Separated groups (space, dot or dash), no plus: 06 1234 5678, 06.12.34.56.78, +31-6-1234-5678.
// Shortcut: 3+ separated groups totalling 8+ digits, or two groups starting with 0, count as a phone; a list of bare
// numbers such as "1100 2200 3300" in free text would too. Also redacted, in the safe direction: 0.12345678, zero-padded
// ids such as 000123456789, and dotted IPv4 addresses (4 groups, 8+ digits).
const SEPARATED_PHONE = String.raw`(?<![\d.-])\d{1,10}(?:[ .-]\d{1,10})+(?![\d.-])`;
const SCAN = new RegExp(`(${KEEP})|(${PLUS_PHONE})|(${NATIONAL_PHONE})|(${SEPARATED_PHONE})`, 'gi');

function looksLikePhone(text: string): boolean {
  const groups = text.split(/[ .-]/);
  const digits = groups.join('').length;
  return digits >= 8 && (groups.length >= 3 || text.startsWith('0'));
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A redacted deep copy: every secret substring (in values and in object keys), every value under a key containing
 * "phone" (any case) and every phone-shaped string becomes [REDACTED]. Dates become ISO strings, Maps objects and
 * Sets arrays; a cycle becomes CYCLE. Keys that collide after redaction get an index suffix. Other non-string leaves are
 * kept; the input is never mutated.
 */
export function redact(value: unknown, secrets: readonly string[]): unknown {
  // Longest first, so a secret that contains another is replaced whole. Whitespace-only secrets would corrupt the text.
  const live = secrets.filter((s) => s.trim() !== '').sort((a, b) => b.length - a.length);
  const scrub = (text: string): string => live.reduce((t, s) => t.replaceAll(s, REDACTED), text);
  const walking = new WeakSet<object>(); // ancestors of the current node: a repeat here is a cycle, a repeat elsewhere is not

  const entriesOf = (pairs: readonly (readonly [string, unknown])[]): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    pairs.forEach(([key, x], i) => {
      const clean = scrub(key);
      let name = clean;
      for (let n = i; Object.hasOwn(out, name); n += 1) name = `${clean}#${String(n)}`; // loop until the name is free
      // defineProperty, not assignment: an own "__proto__" key must stay an own property, never set the prototype.
      Object.defineProperty(out, name, { value: PHONE_KEY.test(key) ? REDACTED : walk(x), enumerable: true, writable: true, configurable: true });
    });
    return out;
  };
  const keyText = (k: unknown): string => (typeof k === 'string' ? k : JSON.stringify(walk(k)));

  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      return scrub(v).replace(SCAN, (match, keep: string | undefined, plus: string | undefined, national: string | undefined) =>
        keep !== undefined ? match : plus !== undefined || national !== undefined || looksLikePhone(match) ? REDACTED : match,
      );
    }
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString();
    if (typeof v !== 'object' || v === null) return v;
    if (walking.has(v)) return CYCLE;
    walking.add(v);
    try {
      if (v instanceof Map) return entriesOf([...v].map(([k, x]) => [keyText(k), x] as const));
      if (v instanceof Set) return [...v].map(walk);
      if (Array.isArray(v)) return v.map(walk);
      if (isRecord(v)) return entriesOf(Object.entries(v));
      return v;
    } finally {
      walking.delete(v);
    }
  };
  return walk(value);
}
