import { sql } from 'drizzle-orm';
import { createDb } from '../src/db/client';
import type { Db } from '../src/db/client';
import { resetDatabase } from '../src/db/reset';
import type { Clock } from '../src/domain/clock';
import { assertLocalDbUrl, DEFAULT_TEST_URL, TEST_DB_NAME } from '../src/lib/local-db';

export const OPEN_INSTANT = '2026-03-26T12:00:00Z';

export { DEFAULT_TEST_URL, TEST_DB_NAME };

/** Only ody_test on this machine (see lib/local-db). */
export const assertTestUrl = (url: string): string => assertLocalDbUrl(url, TEST_DB_NAME);

export function testUrl(): string {
  return assertTestUrl(process.env['TEST_DATABASE_URL'] ?? DEFAULT_TEST_URL);
}

export function testDb(): { db: Db; close: () => Promise<void> } {
  return createDb(testUrl(), { max: 2 });
}

export const resetDb = (db: Db): Promise<void> => resetDatabase(db, TEST_DB_NAME);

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

const POLL_MS = 10;
const POLL_TRIES = 300;

/** Resolves once another session's statement matching the fragment is blocked on a lock: a known point mid-transaction. */
export async function lockWaiter(db: Db, queryFragment: string): Promise<void> {
  for (let i = 0; i < POLL_TRIES; i += 1) {
    const rows = await db.execute(
      sql`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pid <> pg_backend_pid() AND position(${queryFragment} in query) > 0`,
    );
    if (rows.length > 0) return;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  throw new Error(`no session blocked on a lock while running ${queryFragment}`);
}

/** Resolves once no other session is running a statement that mentions the fragment (in-flight work has finished). */
export async function noActiveQuery(db: Db, queryFragment: string): Promise<void> {
  for (let i = 0; i < POLL_TRIES; i += 1) {
    const rows = await db.execute(
      sql`SELECT 1 FROM pg_stat_activity WHERE state = 'active' AND pid <> pg_backend_pid() AND position(${queryFragment} in query) > 0`,
    );
    if (rows.length === 0) return;
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
  throw new Error(`a session is still running a statement that mentions ${queryFragment}`);
}
