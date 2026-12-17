export const REDACTED = '[REDACTED]';
const PHONE_KEY = /phone/i;

// Alternatives are tried left to right at each position, so a UUID or an ISO date is consumed whole (and kept) before the
// phone pattern could match digit groups inside it.
const KEEP = String.raw`[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{4}-\d{2}-\d{2}`;
// Plan rule: a plus sign followed by 8 or more digits and spaces. Separated groups of digits without a plus (06 1234 5678,
// +31-6-1234-5678). Shortcut: digits written as 3+ separated groups, or two groups starting with 0, count as a phone; a list
// of bare amounts such as "1100 2200 3300" in free text would too.
const PLUS_PHONE = String.raw`\+\d[\d ]{7,}`;
const SEPARATED_PHONE = String.raw`(?<![\d-])\d{1,10}(?:[ -]\d{1,10})+(?![\d-])`;
const SCAN = new RegExp(`(${KEEP})|(${PLUS_PHONE})|(${SEPARATED_PHONE})`, 'gi');

function looksLikePhone(text: string): boolean {
  const groups = text.split(/[ -]/);
  const digits = groups.join('').length;
  return digits >= 8 && (groups.length >= 3 || text.startsWith('0'));
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A redacted deep copy: every secret substring (in values and in object keys), every value under a key containing
 * "phone" (any case) and every phone-shaped string becomes [REDACTED]. Dates become ISO strings, Maps objects and
 * Sets arrays. Other non-string leaves are kept; the input is never mutated.
 */
export function redact(value: unknown, secrets: readonly string[]): unknown {
  // Longest first, so a secret that contains another is replaced whole.
  const live = secrets.filter((s) => s !== '').sort((a, b) => b.length - a.length);
  const scrub = (text: string): string => live.reduce((t, s) => t.replaceAll(s, REDACTED), text);
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      return scrub(v).replace(SCAN, (match, keep: string | undefined, plus: string | undefined) =>
        keep !== undefined ? match : plus !== undefined || looksLikePhone(match) ? REDACTED : match,
      );
    }
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString();
    if (v instanceof Map) return walk(Object.fromEntries([...v].map(([k, x]) => [String(k), x])));
    if (v instanceof Set) return [...v].map(walk);
    if (Array.isArray(v)) return v.map(walk);
    if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [scrub(k), PHONE_KEY.test(k) ? REDACTED : walk(x)]));
    return v;
  };
  return walk(value);
}
