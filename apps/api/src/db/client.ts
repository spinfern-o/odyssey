import { drizzle } from 'drizzle-orm/postgres-js';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

export type Db = PostgresJsDatabase<typeof schema>;
/** A Db or an open transaction, so reads can run inside either. */
export type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

export function createDb(
  url: string,
  opts: { max?: number } = {},
): { db: Db; close: () => Promise<void> } {
  // Notices (e.g. migrator "already exists, skipping") are informational, not errors.
  const client = postgres(url, { max: opts.max ?? 10, onnotice: () => undefined });
  return { db: drizzle(client, { schema }), close: () => client.end() };
}
