import { createDb } from '../src/db/client';
import type { Db } from '../src/db/client';
import type { Clock } from '../src/domain/clock';

export const OPEN_INSTANT = '2026-03-26T12:00:00Z';

const DEFAULT_TEST_URL = 'postgres://ody:ody@localhost:54329/ody_test';

export function assertTestUrl(url: string): string {
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (!dbName.endsWith('_test')) {
    throw new Error(`Refusing to run tests against non-test database "${dbName}"`);
  }
  return url;
}

export function testDb(): { db: Db; close: () => Promise<void> } {
  return createDb(assertTestUrl(process.env['TEST_DATABASE_URL'] ?? DEFAULT_TEST_URL), { max: 2 });
}

export function fixedClock(iso: string): { now: Clock; set: (iso: string) => void } {
  let current = new Date(iso);
  return {
    now: () => new Date(current),
    set: (next) => {
      current = new Date(next);
    },
  };
}

export async function call(
  app: { request: (input: string, init?: RequestInit) => Response | Promise<Response> },
  token: string | null,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: unknown }> {
  const h = new Headers(headers);
  if (token !== null) h.set('Authorization', `Bearer ${token}`);
  if (body !== undefined) h.set('Content-Type', 'application/json');
  const res = await app.request(path, {
    method,
    headers: h,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const isJson = res.headers.get('content-type')?.includes('json') === true;
  const parsed: unknown = isJson ? await res.json() : null;
  return { status: res.status, body: parsed };
}
