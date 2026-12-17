import { expect, test } from 'vitest';
import { REDACTED, redact } from '../scripts/redact';

test('redacts tokens and phones deeply', () => {
  const out = redact({ a: 'demo-harbor', b: [{ phone: '+31 6 0000 0001' }], c: 'call +31 6 0000 0002' }, ['demo-harbor']);
  expect(JSON.stringify(out)).not.toMatch(/demo-harbor|0000 000/);
});

test('replaces a secret inside a longer string, every occurrence', () => {
  expect(redact('Bearer demo-harbor then demo-harbor again', ['demo-harbor'])).toBe(`Bearer ${REDACTED} then ${REDACTED} again`);
});

test('a phone key is replaced whatever its value, and nested arrays are walked', () => {
  const out = redact({ rows: [[{ phone: 12345 }, { phone: null }, { nested: [{ phone: '' }] }]] }, []);
  expect(out).toEqual({ rows: [[{ phone: REDACTED }, { phone: REDACTED }, { nested: [{ phone: REDACTED }] }]] });
});

test('phone-shaped text is replaced inside a longer string; short plus-numbers stay', () => {
  expect(redact('ring +31 6 0000 0003, now', [])).toBe(`ring ${REDACTED}, now`);
  expect(redact('+1234 and +123456', [])).toBe('+1234 and +123456');
});

test('non-string leaves are untouched and the input is not mutated', () => {
  const input = { n: 1, b: true, z: null, list: [1, 'demo-sakura'], deep: { phone: '+31 6 0000 0004' } };
  const snapshot = structuredClone(input);
  const out = redact(input, ['demo-sakura']);
  expect(input).toEqual(snapshot);
  expect(out).toEqual({ n: 1, b: true, z: null, list: [1, REDACTED], deep: { phone: REDACTED } });
});

test('an empty secret never rewrites the text', () => {
  expect(redact('plain text', [''])).toBe('plain text');
});

test('phone keys match case-insensitively and as a substring', () => {
  const out = redact({ Phone: 'x', customerPhone: 1, PHONE_NUMBER: 'y', telephone: 'z', other: 'keep' }, []);
  expect(out).toEqual({ Phone: REDACTED, customerPhone: REDACTED, PHONE_NUMBER: REDACTED, telephone: REDACTED, other: 'keep' });
});

test('object keys that contain a secret are redacted too', () => {
  const out = redact({ 'Bearer demo-harbor': 1, plain: 2 }, ['demo-harbor']);
  expect(JSON.stringify(out)).not.toContain('demo-harbor');
  expect(out).toEqual({ [`Bearer ${REDACTED}`]: 1, plain: 2 });
});

test('a longer secret wins over a shorter one it contains', () => {
  expect(redact('key abc-def-123', ['abc', 'abc-def-123'])).toBe(`key ${REDACTED}`);
});

test.each(['ring 06 1234 5678 now', 'ring +31-6-1234-5678 now', 'ring 0031 6 1234 5678 now', 'ring 06-12345678 now'])('phone numbers without a plus are redacted: %s', (text) => {
  const out = String(redact(text, []));
  expect(out).not.toMatch(/\d{4}/);
  expect(out).toContain(REDACTED);
});

test('ordinary numbers survive: cents, versions, epoch seconds, dates and UUIDs', () => {
  const text = 'min 2000 fee 350 version 3 at 1700000000 on 2026-12-17T01:31:20.532Z order 00000005-0000-4000-8000-000000000001 and 8c5ae480-db01-4996-9717-1370f5a645e7';
  expect(redact(text, [])).toBe(text);
  expect(redact({ n: 2000, m: 350, t: 1700000000 }, [])).toEqual({ n: 2000, m: 350, t: 1700000000 });
});

test('a Date becomes an ISO string, a Map an object and a Set an array', () => {
  const out = redact({ at: new Date('2026-12-17T01:31:20.000Z'), m: new Map([['k', 'demo-harbor']]), s: new Set(['demo-harbor', 1]) }, ['demo-harbor']);
  expect(out).toEqual({ at: '2026-12-17T01:31:20.000Z', m: { k: REDACTED }, s: [REDACTED, 1] });
});
