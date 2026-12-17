import { join } from 'node:path';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb } from '../src/db/client';
import { assertCurrentDatabase } from '../src/db/reset';
import { TEST_DB_NAME } from '../src/lib/local-db';
import { testUrl } from './helpers';

// Migrates the test database only; testUrl() refuses any database but ody_test.
export default async function setup(): Promise<void> {
  const { db, close } = createDb(testUrl(), { max: 1 });
  try {
    await assertCurrentDatabase(db, TEST_DB_NAME);
    await migrate(db, { migrationsFolder: join(import.meta.dirname, '..', 'drizzle') });
  } finally {
    await close();
  }
}
