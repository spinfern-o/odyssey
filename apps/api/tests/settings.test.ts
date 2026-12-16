import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../src/app';
import { SEED } from '../src/db/seed';
import { errorEnvelopeSchema } from '../src/domain/errors';
import { getOrder } from '../src/domain/orders.read';
import { actOnOrder } from '../src/domain/orders.write';
import { settingsSchema } from '../src/domain/schemas';
import { getSettings } from '../src/domain/settings.read';
import { patchSettings } from '../src/domain/settings.write';
import { call, fixedClock, OPEN_INSTANT, resetDb, testDb } from './helpers';

const { db, close } = testDb();
afterAll(close);
const clock = fixedClock(OPEN_INSTANT);
const app = createApp({ db, clock: clock.now });
const h = SEED.harbor;
const ctx = { restaurantId: h.restaurantId };

beforeEach(async () => {
  await resetDb(db);
});

const err = (body: unknown) => errorEnvelopeSchema.parse(body).error;
const patch = (body: unknown) => call(app, h.token, 'PATCH', '/settings', body);
const current = () => getSettings(db, ctx);

test('patch delivery min and fee preserves pickup', async () => {
  const before = await current();
  const res = await patch({ expectedVersion: 1, patch: { deliveryMinCents: 2000, deliveryFeeCents: 350 } });
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ version: 2, changed: ['deliveryMinCents', 'deliveryFeeCents'] });
  const after = await current();
  expect(after).toEqual({ ...before, deliveryMinCents: 2000, deliveryFeeCents: 350, version: 2 });
  expect(after.pickupMinCents).toBe(before.pickupMinCents);
  const viaApi = await call(app, h.token, 'GET', '/settings');
  expect(settingsSchema.parse(viaApi.body)).toEqual(after);
});

test('zero fee and false flags persist', async () => {
  const before = await current();
  const res = await patch({ expectedVersion: 1, patch: { deliveryFeeCents: 0, autoAccept: false, pickupEnabled: false } });
  expect(res.status).toBe(200);
  expect(await current()).toEqual({ ...before, deliveryFeeCents: 0, autoAccept: false, pickupEnabled: false, version: 2 });
  // And back from false to true, so a false flag is not mistaken for an omission.
  const again = await patch({ expectedVersion: 2, patch: { pickupEnabled: true, acceptingOrders: false } });
  expect(again.status).toBe(200);
  expect(await current()).toMatchObject({ pickupEnabled: true, acceptingOrders: false, deliveryFeeCents: 0, version: 3 });
});

test('invalid timezone keeps previous config', async () => {
  const before = await current();
  const res = await patch({ expectedVersion: 1, patch: { timezone: 'Mars/Base', deliveryFeeCents: 999 } });
  expect(res.status).toBe(422);
  expect(err(res.body).code).toBe('VALIDATION_FAILED');
  expect(await current()).toEqual(before);
  expect(before.version).toBe(1);
});

test('invalid hours rejected', async () => {
  const before = await current();
  const same = await patch({ expectedVersion: 1, patch: { hours: [{ weekday: 1, opensMin: 600, closesMin: 600 }] } });
  const day7 = await patch({ expectedVersion: 1, patch: { hours: [{ weekday: 7, opensMin: 600, closesMin: 1200 }] } });
  const dup = await patch({
    expectedVersion: 1,
    patch: { hours: [{ weekday: 1, opensMin: 600, closesMin: 1200 }, { weekday: 1, opensMin: 700, closesMin: 1300 }] },
  });
  expect([same.status, day7.status, dup.status]).toEqual([422, 422, 422]);
  expect(await current()).toEqual(before);
});

test('empty patch and unknown keys rejected', async () => {
  const before = await current();
  const results = await Promise.all([
    patch({ expectedVersion: 1, patch: {} }),
    patch({ expectedVersion: 1, patch: { foo: 1 } }),
    patch({ expectedVersion: 1, patch: { version: 5 } }),
    patch({ expectedVersion: 1, patch: { deliveryFeeCents: 100 }, restaurantId: SEED.sakura.restaurantId }),
    patch({ expectedVersion: 0, patch: { deliveryFeeCents: 100 } }),
    patch({ patch: { deliveryFeeCents: 100 } }),
    patch({ expectedVersion: 1, patch: { deliveryFeeCents: -1 } }),
  ]);
  expect(results.map((r) => r.status)).toEqual([422, 422, 422, 422, 422, 422, 422]);
  expect(await current()).toEqual(before);
});

test('hours replace the whole week', async () => {
  const res = await patch({ expectedVersion: 1, patch: { hours: [{ weekday: 1, opensMin: 600, closesMin: 1200 }] } });
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ version: 2, changed: ['hours'] });
  const after = settingsSchema.parse((await call(app, h.token, 'GET', '/settings')).body);
  expect(after.hours).toEqual([{ weekday: 1, opensMin: 600, closesMin: 1200 }]);
  // Sakura's hours are untouched.
  expect((await getSettings(db, { restaurantId: SEED.sakura.restaurantId })).hours.length).toBeGreaterThan(1);
});

test('writes compose inside a caller transaction and roll back with it', async () => {
  const before = await current();
  const pendingBefore = await getOrder(db, ctx, h.orders.pending);
  const rollback = new Error('rollback');
  await expect(
    db.transaction(async (tx) => {
      const s = await patchSettings(tx, ctx, { expectedVersion: 1, patch: { deliveryFeeCents: 0 } });
      expect(s.version).toBe(2);
      const o = await actOnOrder(tx, ctx, clock.now, { orderId: h.orders.pending, action: 'accept', expectedVersion: 1, actor: 'operator' });
      expect(o.toStatus).toBe('accepted');
      // A failed version check writes nothing and leaves the caller's transaction usable.
      await expect(patchSettings(tx, ctx, { expectedVersion: 1, patch: { deliveryFeeCents: 5 } })).rejects.toMatchObject({ code: 'STALE_VERSION' });
      expect((await getSettings(tx, ctx)).deliveryFeeCents).toBe(0);
      throw rollback;
    }),
  ).rejects.toBe(rollback);
  expect(await current()).toEqual(before);
  expect(await getOrder(db, ctx, h.orders.pending)).toEqual(pendingBefore);
});
