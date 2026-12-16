import { drizzle } from 'drizzle-orm/postgres-js';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { PgTransaction } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import * as schema from './schema';

export type Db = PostgresJsDatabase<typeof schema>;
/** A Db or an open transaction, so reads can run inside either. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Executor = Db | Tx;

/** Runs fn in a new transaction on a Db, or directly in the caller's transaction (no savepoint). */
export function inTx<T>(exec: Executor, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return exec instanceof PgTransaction ? fn(exec) : exec.transaction(fn);
}

export function createDb(
  url: string,
  opts: { max?: number } = {},
): { db: Db; close: () => Promise<void> } {
  // Notices (e.g. migrator "already exists, skipping") are informational, not errors.
  const client = postgres(url, { max: opts.max ?? 10, onnotice: () => undefined });
  return { db: drizzle(client, { schema }), close: () => client.end() };
}
