import { migrateAndReset, withDevDb } from './dev-db';

// Resets the dev database to the seed. devDbUrl() refuses ody_test and anything not on a loopback host.
await withDevDb(migrateAndReset);
console.log('Dev database reset: migrated and reseeded.');
