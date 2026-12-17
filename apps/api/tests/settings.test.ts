import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../src/app';
import { openingHours } from '../src/db/schema';
import { SEED } from '../src/db/seed';
import { errorEnvelopeSchema } from '../src/domain/errors';
import { getOrder } from '../src/domain/orders.read';
import { actOnOrder } from '../src/domain/orders.write';
import { MAX_CENTS, quoteViewSchema, settingsSchema } from '../src/domain/schemas';
import { getSettings } from '../src/domain/settings.read';
import { proposeSettingsChange } from '../src/domain/propose';
import { patchSettings } from '../src/domain/settings.write';
import { call, fixedClock, OPEN_INSTANT, resetDb, testDb } from './helpers';
import { noModels } from './scripted-model';

const { db, close } = testDb();
afterAll(close);
const clock = fixedClock(OPEN_INSTANT);
const app = createApp({ db, clock: clock.now, models: noModels() });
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

test('an unknown key inside an hours entry is rejected and nothing is written', async () => {
  const before = await current();
  const res = await patch({ expectedVersion: 1, patch: { hours: [{ weekday: 1, opensMin: 600, closesMin: 1200, open: true }] } });
  expect(res.status).toBe(422);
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

test('delivery fee is capped so totals cannot overflow int32', async () => {
  const p = await call(app, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: { deliveryFeeCents: 2 ** 31 - 1 } });
  expect(p.status).toBe(422);
  const fee = (await current()).deliveryFeeCents;
  const q = await call(app, h.token, 'POST', '/quotes', { customerId: h.customers.anna, mode: 'delivery', items: [{ menuItemId: h.items.margherita, quantity: 2 }] });
  expect(q.status).toBe(201);
  const view = quoteViewSchema.parse(q.body);
  expect(view.feeCents).toBe(fee);
  expect(view.totalCents).toBe(view.subtotalCents + fee);
});

test('a settings patch never touches another restaurant', async () => {
  const other = { restaurantId: SEED.sakura.restaurantId };
  const before = await getSettings(db, other);
  const res = await patch({ expectedVersion: 1, patch: { deliveryFeeCents: 350 } });
  expect(res.status).toBe(200);
  expect((await current()).deliveryFeeCents).toBe(350);
  expect(await getSettings(db, other)).toEqual(before);
});

test('a confirmed settings proposal never touches another restaurant', async () => {
  const other = { restaurantId: SEED.sakura.restaurantId };
  const before = await getSettings(db, other);
  const view = await proposeSettingsChange(db, ctx, clock.now, { deliveryFeeCents: 350 });
  expect((await call(app, h.token, 'POST', `/proposals/${view.id}/confirm`)).status).toBe(200);
  expect((await current()).deliveryFeeCents).toBe(350);
  expect(await getSettings(db, other)).toEqual(before);
});

test('minimum order amounts are capped', async () => {
  const before = await current();
  const pickup = await patch({ expectedVersion: 1, patch: { pickupMinCents: MAX_CENTS + 1 } });
  const delivery = await patch({ expectedVersion: 1, patch: { deliveryMinCents: MAX_CENTS + 1 } });
  expect([pickup.status, delivery.status]).toEqual([422, 422]);
  expect(await current()).toEqual(before);
  expect((await patch({ expectedVersion: 1, patch: { deliveryMinCents: MAX_CENTS } })).status).toBe(200);
});

test('no-op patch keeps the version and reports nothing changed', async () => {
  const before = await current();
  const res = await patch({ expectedVersion: 1, patch: { deliveryFeeCents: before.deliveryFeeCents } });
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ version: 1, changed: [] });
  // Same week in a different order is also no change.
  const sameWeek = await patch({ expectedVersion: 1, patch: { hours: [...before.hours].reverse(), autoAccept: before.autoAccept } });
  expect(sameWeek.body).toEqual({ version: 1, changed: [] });
  expect(await current()).toEqual(before);
  // Only fields that really change are reported.
  const mixed = await patch({ expectedVersion: 1, patch: { deliveryFeeCents: before.deliveryFeeCents, deliveryMinCents: 2000 } });
  expect(mixed.body).toEqual({ version: 2, changed: ['deliveryMinCents'] });
});

test('stale no-op patch is a conflict', async () => {
  expect((await patch({ expectedVersion: 1, patch: { deliveryFeeCents: 300 } })).status).toBe(200);
  const res = await patch({ expectedVersion: 1, patch: { deliveryFeeCents: 300 } });
  expect(res.status).toBe(409);
  expect(err(res.body)).toMatchObject({ code: 'STALE_VERSION', details: { currentVersion: 2 } });
});

test('timezone is stored canonically and fixed offsets are rejected', async () => {
  const res = await patch({ expectedVersion: 1, patch: { timezone: 'europe/london' } });
  expect(res.status).toBe(200);
  expect((await current()).timezone).toBe('Europe/London');
  const before = await current();
  const offset = await patch({ expectedVersion: 2, patch: { timezone: '+01:00' } });
  expect(offset.status).toBe(422);
  expect(await current()).toEqual(before);
});

test('domain rejects an invalid merged result and writes nothing', async () => {
  const before = await current();
  await expect(
    patchSettings(db, ctx, { expectedVersion: 1, patch: { hours: [{ weekday: 1, opensMin: 600, closesMin: 600 }] } }),
  ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  await expect(patchSettings(db, ctx, { expectedVersion: 1, patch: { deliveryFeeCents: MAX_CENTS + 1 } })).rejects.toMatchObject({
    code: 'VALIDATION_FAILED',
  });
  expect(await current()).toEqual(before);
});

test('settings read returns exactly the tenant\'s own hours, and an empty week as []', async () => {
  for (const r of [SEED.harbor, SEED.sakura]) {
    const stored = await db
      .select({ weekday: openingHours.weekday, opensMin: openingHours.opensMin, closesMin: openingHours.closesMin })
      .from(openingHours)
      .where(eq(openingHours.restaurantId, r.restaurantId))
      .orderBy(asc(openingHours.weekday));
    expect(stored.length).toBeGreaterThan(0);
    expect((await getSettings(db, { restaurantId: r.restaurantId })).hours).toEqual(stored);
  }
  expect((await patch({ expectedVersion: 1, patch: { hours: [] } })).status).toBe(200);
  expect(await current()).toMatchObject({ hours: [], version: 2 });
});
