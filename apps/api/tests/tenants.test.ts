import { count, eq } from 'drizzle-orm';
import { z } from 'zod';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../src/app';
import { customers, orderLines } from '../src/db/schema';
import { SEED } from '../src/db/seed';
import { errorEnvelopeSchema } from '../src/domain/errors';
import { customerSchema, menuItemSchema, settingsSchema } from '../src/domain/schemas';
import { call, fixedClock, OPEN_INSTANT, resetDb, testDb } from './helpers';

const { db, close } = testDb();
afterAll(close);
beforeEach(() => resetDb(db));

const app = createApp({ db, clock: fixedClock(OPEN_INSTANT).now });
const errorCode = (body: unknown) => errorEnvelopeSchema.parse(body).error.code;

test('missing and unknown tokens are 401', async () => {
  for (const token of [null, 'nope']) {
    const res = await call(app, token, 'GET', '/menu');
    expect(res.status).toBe(401);
    expect(errorCode(res.body)).toBe('UNAUTHORIZED');
  }
});

test('each token sees only its own menu', async () => {
  const res = await call(app, SEED.harbor.token, 'GET', '/menu');
  expect(res.status).toBe(200);
  const ids = z.array(menuItemSchema).parse(res.body).map((item) => item.id);
  expect(ids.sort()).toEqual(Object.values(SEED.harbor.items).sort());
  for (const sakuraId of Object.values(SEED.sakura.items)) expect(ids).not.toContain(sakuraId);
});

test('customers projection hides phone', async () => {
  const res = await call(app, SEED.harbor.token, 'GET', '/customers');
  expect(res.status).toBe(200);
  const rows = z.array(z.record(z.string(), z.unknown())).parse(res.body);
  expect(rows).toHaveLength(3);
  expect(rows[0]).not.toHaveProperty('phone');
  expect(z.array(customerSchema).parse(rows).map((c) => c.id).sort()).toEqual(
    Object.values(SEED.harbor.customers).sort(),
  );
});

test('createCustomer rejects restaurantId field', async () => {
  const countAll = async () => (await db.select({ n: count() }).from(customers))[0]?.n;
  const before = await countAll();

  const res = await call(app, SEED.harbor.token, 'POST', '/customers', {
    name: 'Mallory',
    restaurantId: SEED.sakura.restaurantId,
  });
  expect(res.status).toBe(422);
  expect(errorCode(res.body)).toBe('VALIDATION_FAILED');
  expect(await countAll()).toBe(before);

  // The same body without restaurantId succeeds, and the tenant comes from the token.
  const ok = await call(app, SEED.harbor.token, 'POST', '/customers', { name: 'Mallory' });
  expect(ok.status).toBe(201);
  const created = customerSchema.parse(ok.body);
  const [row] = await db.select().from(customers).where(eq(customers.id, created.id));
  expect(row?.restaurantId).toBe(SEED.harbor.restaurantId);
});

test('db rejects a cross-tenant order line', async () => {
  await expect(
    db.insert(orderLines).values({
      restaurantId: SEED.harbor.restaurantId,
      orderId: SEED.harbor.orders.pending,
      lineNo: 99,
      menuItemId: SEED.sakura.items.gyoza,
      itemName: 'Gyoza',
      unitPriceCents: 650,
      quantity: 1,
      lineTotalCents: 650,
    }),
  ).rejects.toMatchObject({ cause: { code: '23503' } }); // foreign_key_violation
});

test('settings read returns all ten settings and hours', async () => {
  const res = await call(app, SEED.harbor.token, 'GET', '/settings');
  expect(res.status).toBe(200);
  const settings = settingsSchema.parse(res.body);
  expect(settings).toMatchObject({
    acceptingOrders: true,
    pickupEnabled: true,
    deliveryEnabled: true,
    timezone: 'Europe/Amsterdam',
    prepMinutes: 20,
    pickupMinCents: 0,
    deliveryMinCents: 1500,
    deliveryFeeCents: 250,
    autoAccept: false,
    version: 1,
  });
  expect(settings.hours).toHaveLength(7);
  expect(settings.hours.find((w) => w.weekday === 5)).toEqual({ weekday: 5, opensMin: 1020, closesMin: 120 });
});
