import { expect, test } from 'vitest';
import { z } from 'zod';
import { CYCLE, REDACTED, redact } from '../scripts/redact';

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

const numbers = (v: unknown) => z.record(z.string(), z.number()).parse(v);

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

test.each(['ring 012345678 now', 'ring 0612345678 now', 'ring 06.12.34.56.78 now', 'ring +31.6.1234.5678 now'])('unseparated 0-led runs and dotted shapes are redacted: %s', (text) => {
  const out = String(redact(text, []));
  expect(out).toContain(REDACTED);
  expect(out).not.toMatch(/\d{4}/);
});

test('versions, epoch seconds, decimals and dotted dates survive', () => {
  const text = 'v1.2.10 and 10.20.30 and 3.50 at 1700000000 and 1700000000.123 on 2026.12.17 and 2026-12-17';
  expect(redact(text, [])).toBe(text);
});

test('whitespace-only secrets are ignored', () => {
  expect(redact('a b  c', [' ', '  ', '\t'])).toBe('a b  c');
});

test('a cycle becomes a fixed marker instead of overflowing, shared references stay', () => {
  const a: Record<string, unknown> = { name: 'demo-harbor' };
  a['self'] = a;
  const shared = { x: 1 };
  expect(redact(a, ['demo-harbor'])).toEqual({ name: REDACTED, self: CYCLE });
  expect(redact({ p: shared, q: shared }, [])).toEqual({ p: { x: 1 }, q: { x: 1 } });
});

test('keys that collide after redaction are kept apart', () => {
  const out = redact({ 'Bearer a-secret-1': 1, 'Bearer a-secret-2': 2 }, ['a-secret-1', 'a-secret-2']);
  expect(Object.values(numbers(out)).sort()).toEqual([1, 2]);
  expect(Object.keys(numbers(out))).toHaveLength(2);
});

test('Map object keys do not collapse to [object Object]', () => {
  const out = redact(new Map<unknown, number>([[{ a: 1 }, 1], [{ b: 2 }, 2]]), []);
  expect(Object.values(numbers(out)).sort()).toEqual([1, 2]);
  expect(JSON.stringify(out)).not.toContain('[object Object]');
});

test('an own __proto__ key survives as an own property and pollutes nothing', () => {
  const input: Record<string, unknown> = {};
  Object.defineProperty(input, '__proto__', { value: { a: 1 }, enumerable: true, configurable: true, writable: true });
  const out = redact(input, []);
  expect(Object.getOwnPropertyDescriptor(out, '__proto__')?.value).toEqual({ a: 1 });
  expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
  expect(Reflect.get({}, 'a')).toBeUndefined();
});

test('the collision suffix loops until the name is free', () => {
  const out = numbers(redact({ 'a#2': 1, a: 2, 'b#2': 9 }, []));
  expect(Object.keys(out)).toHaveLength(3);
  const secretKeys = numbers(redact({ 'a#2': 1, 'ax': 2, 'ay': 3 }, ['x', 'y']));
  expect(Object.keys(secretKeys)).toHaveLength(3);
  expect(Object.values(secretKeys).sort()).toEqual([1, 2, 3]);
});

test('zero-padded ids, 0.12345678 and dotted IPv4 are redacted (the safe direction)', () => {
  for (const text of ['0.12345678', 'id 000123456789 x', '192.168.100.200']) expect(redact(text, [])).not.toMatch(/\d{4}/);
});
