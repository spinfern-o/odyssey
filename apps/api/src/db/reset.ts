import { getTableName, is, sql } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { Db, Executor } from './client';
import * as schema from './schema';
import { seed } from './seed';

// Every table in db/schema.ts, so a new table is truncated without editing this list.
const ALL_TABLES = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map((table) => `"${getTableName(table)}"`)
  .join(', ');

const currentDbRows = z.array(z.object({ name: z.string() })).length(1);

/** Throws unless the connection is to the database called `expectedName`, checked on the connection itself. */
export async function assertCurrentDatabase(db: Executor, expectedName: string): Promise<void> {
  const [row] = currentDbRows.parse(await db.execute(sql`SELECT current_database() AS name`));
  if (row?.name !== expectedName) throw new Error(`Refusing to reset "${row?.name ?? '?'}"; expected ${expectedName}`);
}

/**
 * Empties every table and reseeds the demo data, deterministically. It checks the identity of the connected
 * database, on the same connection, before truncating; callers pass the one name they may touch.
 */
export async function resetDatabase(db: Db, expectedName: string): Promise<void> {
  await db.transaction(async (tx) => {
    await assertCurrentDatabase(tx, expectedName);
    await tx.execute(sql.raw(`TRUNCATE ${ALL_TABLES} RESTART IDENTITY CASCADE`));
  });
  await seed(db);
}
