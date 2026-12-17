export const REDACTED = '[REDACTED]';
const PHONE_KEY = 'phone';
const PHONE_TEXT = /\+\d[\d ]{7,}/g;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A redacted deep copy: every secret substring, every `phone` value and every phone-shaped string becomes
 * [REDACTED]. Non-string leaves are kept; the input is never mutated.
 */
export function redact(value: unknown, secrets: readonly string[]): unknown {
  const live = secrets.filter((s) => s !== '');
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return live.reduce((text, s) => text.replaceAll(s, REDACTED), v).replace(PHONE_TEXT, REDACTED);
    if (Array.isArray(v)) return v.map(walk);
    if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === PHONE_KEY ? REDACTED : walk(x)]));
    return v;
  };
  return walk(value);
}
