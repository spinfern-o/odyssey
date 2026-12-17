import { count } from 'drizzle-orm';
import { restaurants } from '../src/db/schema';
import { seed } from '../src/db/seed';
import { migrateDb, withDevDb } from './dev-db';

// Migrates and seeds DATABASE_URL (dev database by default). Safe to re-run: it seeds only an empty database.
// The seed installs publicly known demo tokens, so devDbUrl() only allows the dev database on a loopback host.
await withDevDb(async (db) => {
  await migrateDb(db);
  const [row] = await db.select({ n: count() }).from(restaurants);
  if ((row?.n ?? 0) > 0) {
    console.log('Already seeded; skipping seed.');
  } else {
    await seed(db);
    console.log('Migrated and seeded.');
  }
});
