import { join } from 'node:path';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb } from '../src/db/client';
import { testUrl } from './helpers';

// Migrates the test database only; testUrl() refuses any database not ending in _test.
export default async function setup(): Promise<void> {
  const { db, close } = createDb(testUrl(), { max: 1 });
  try {
    await migrate(db, { migrationsFolder: join(import.meta.dirname, '..', 'drizzle') });
  } finally {
    await close();
  }
}
