import { join } from 'node:path';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb } from '../src/db/client';
import type { Db } from '../src/db/client';
import { assertCurrentDatabase, resetDatabase } from '../src/db/reset';
import { assertDevUrl, DEFAULT_DEV_URL, DEV_DB_NAME } from '../src/lib/local-db';

/** DATABASE_URL, or the local default; refused unless it is the dev database on a loopback host (never ody_test). */
export const devDbUrl = (env: Record<string, string | undefined> = process.env): string => assertDevUrl(env['DATABASE_URL'] ?? DEFAULT_DEV_URL);

/** One short-lived connection to the dev database. */
export async function withDevDb<T>(fn: (db: Db) => Promise<T>, url: string = devDbUrl()): Promise<T> {
  const { db, close } = createDb(assertDevUrl(url), { max: 1 });
  try {
    return await fn(db);
  } finally {
    await close();
  }
}

export const migrateDb = (db: Db): Promise<void> => migrate(db, { migrationsFolder: join(import.meta.dirname, '..', 'drizzle') });

/** Migrate, then empty every table and reseed: the same demo data every time. */
export async function migrateAndReset(db: Db): Promise<void> {
  await assertCurrentDatabase(db, DEV_DB_NAME); // before any migration touches the database
  await migrateDb(db);
  await resetDatabase(db, DEV_DB_NAME);
}
