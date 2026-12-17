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
