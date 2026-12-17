import { count, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../src/app';
import { customers, orderLines, orders, quotes } from '../src/db/schema';
import { SEED } from '../src/db/seed';
import { errorEnvelopeSchema } from '../src/domain/errors';
import { customerSchema, menuItemSchema, settingsSchema } from '../src/domain/schemas';
import { call, fixedClock, OPEN_INSTANT, resetDb, testDb } from './helpers';
import { noModels } from './scripted-model';
import { QUOTE_TTL_MS } from '../src/lib/ttl';

const { db, close } = testDb();
afterAll(close);
beforeEach(() => resetDb(db));

const app = createApp({ db, clock: fixedClock(OPEN_INSTANT).now, models: noModels() });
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
  ).rejects.toMatchObject({ cause: { code: '23503', constraint_name: 'order_lines_menu_item_fk' } });
});

test('db rejects an order whose customer differs from its quote', async () => {
  const s = SEED.sakura;
  const at = new Date(OPEN_INSTANT);
  const [quote] = await db
    .insert(quotes)
    .values({
      restaurantId: s.restaurantId,
      customerId: s.customers.kenji,
      mode: 'pickup',
      subtotalCents: 1450,
      feeCents: 0,
      totalCents: 1450,
      fulfillmentAt: at,
      createdAt: at,
      expiresAt: new Date(at.getTime() + QUOTE_TTL_MS),
    })
    .returning({ id: quotes.id });
  if (!quote) throw new Error('quote insert returned no row');
  await expect(
    db.insert(orders).values({
      restaurantId: s.restaurantId,
      quoteId: quote.id,
      customerId: s.customers.emma,
      mode: 'pickup',
      status: 'pending',
      subtotalCents: 1450,
      feeCents: 0,
      totalCents: 1450,
      fulfillmentAt: at,
      createdAt: at,
    }),
  ).rejects.toMatchObject({ cause: { code: '23503', constraint_name: 'orders_quote_customer_fk' } });
});

test('every tenant-to-tenant foreign key includes restaurant_id', async () => {
  const fks = z
    .array(z.object({ name: z.string(), ref: z.string(), cols: z.array(z.string()), refCols: z.array(z.string()) }))
    .parse(
      await db.execute(sql`
        select c.conname::text as name, c.confrelid::regclass::text as ref,
          array(select a.attname::text from unnest(c.conkey) with ordinality k(n, i)
                join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.n order by k.i) as cols,
          array(select a.attname::text from unnest(c.confkey) with ordinality k(n, i)
                join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.n order by k.i) as "refCols"
        from pg_constraint c
        where c.contype = 'f' and c.connamespace = 'public'::regnamespace`),
    );
  expect(fks.length).toBeGreaterThan(0);
  for (const fk of fks) {
    if (fk.ref === 'restaurants') {
      expect({ name: fk.name, cols: fk.cols, refCols: fk.refCols }).toEqual({
        name: fk.name,
        cols: ['restaurant_id'],
        refCols: ['id'],
      });
    } else {
      expect({ name: fk.name, col: fk.cols[0], refCol: fk.refCols[0], width: fk.cols.length > 1 }).toEqual({
        name: fk.name,
        col: 'restaurant_id',
        refCol: 'restaurant_id',
        width: true,
      });
    }
  }
});

test('malformed or non-JSON bodies are client errors, not 500', async () => {
  for (const [body, ct] of [
    ['{"name":', 'application/json'],
    ['', 'application/json'],
    ['{"name":"a"}', 'text/plain'],
  ] as const) {
    const res = await app.request('/customers', {
      method: 'POST',
      headers: { Authorization: `Bearer ${SEED.harbor.token}`, 'Content-Type': ct },
      body,
    });
    expect(res.status).toBe(422);
    expect(errorEnvelopeSchema.parse(await res.json()).error.code).toBe('VALIDATION_FAILED');
  }
});

test('NUL bytes are rejected as validation errors', async () => {
  for (const body of [{ name: 'a\u0000b' }, { name: 'a', notes: 'x\u0000' }, { name: 'a', phone: '1\u0000' }]) {
    const res = await call(app, SEED.harbor.token, 'POST', '/customers', body);
    expect(res.status).toBe(422);
  }
});

test('bearer scheme is case-insensitive', async () => {
  const res = await call(app, null, 'GET', '/menu', undefined, { Authorization: `bearer ${SEED.harbor.token}` });
  expect(res.status).toBe(200);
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
