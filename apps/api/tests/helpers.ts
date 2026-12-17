import { URL } from 'node:url';
import { getTableName, is, sql } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { createDb } from '../src/db/client';
import type { Db } from '../src/db/client';
import * as schema from '../src/db/schema';
import { seed } from '../src/db/seed';
import type { Clock } from '../src/domain/clock';

export const OPEN_INSTANT = '2026-03-26T12:00:00Z';

// The one disposable database tests may touch; a suffix match could pick another project's _test db.
export const TEST_DB_NAME = 'ody_test';
export const DEFAULT_TEST_URL = `postgres://ody:ody@localhost:54329/${TEST_DB_NAME}`;

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Only ody_test on this machine. Query and fragment are refused: postgres.js reads host/dbname overrides from them. */
export function assertTestUrl(url: string): string {
  // new URL() silently drops tab/CR/LF; postgres.js parses the raw string, so they must not exist at all.
  if (/[\t\r\n]/.test(url)) throw new Error('Refusing to run tests against a URL containing tab, CR or LF');
  const parsed = new URL(url);
  const dbName = parsed.pathname.replace(/^\//, '');
  if (dbName !== TEST_DB_NAME || !LOOPBACK_HOSTS.has(parsed.hostname) || parsed.search !== '' || parsed.hash !== '') {
    throw new Error(`Refusing to run tests against "${parsed.hostname}/${dbName}${parsed.search}${parsed.hash}"; only ${TEST_DB_NAME} on a loopback host is allowed`);
  }
  return url;
}

export function testUrl(): string {
  return assertTestUrl(process.env['TEST_DATABASE_URL'] ?? DEFAULT_TEST_URL);
}

export function testDb(): { db: Db; close: () => Promise<void> } {
  return createDb(testUrl(), { max: 2 });
}

// Every table in db/schema.ts, so a new table is truncated without editing this list.
const ALL_TABLES = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map((table) => `"${getTableName(table)}"`)
  .join(', ');

const currentDbRows = z.array(z.object({ name: z.string() })).length(1);

/** Checks the identity of the connected database, on the same connection, before truncating. */
export async function resetDb(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = currentDbRows.parse(await tx.execute(sql`SELECT current_database() AS name`));
    if (row?.name !== TEST_DB_NAME) throw new Error(`Refusing to reset "${row?.name ?? '?'}"; expected ${TEST_DB_NAME}`);
    await tx.execute(sql.raw(`TRUNCATE ${ALL_TABLES} RESTART IDENTITY CASCADE`));
  });
  await seed(db);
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
