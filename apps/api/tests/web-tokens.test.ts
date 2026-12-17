import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { expect, test } from 'vitest';
import { SEED } from '../src/db/seed';

// Read as text, never imported: api tests must not depend on web code.
const webTokens = readFileSync(new URL('../../web/src/tokens.ts', import.meta.url), 'utf8');

test('every seeded demo token appears in the web token picker', () => {
  for (const tenant of Object.values(SEED)) expect(webTokens, tenant.token).toContain(`'${tenant.token}'`);
});
