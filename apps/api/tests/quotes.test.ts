import { randomUUID } from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../src/app';
import { quoteLines, quotes, restaurantSettings } from '../src/db/schema';
import { SEED } from '../src/db/seed';
import { errorEnvelopeSchema } from '../src/domain/errors';
import { getSettings } from '../src/domain/settings.read';
import { loadCart } from '../src/domain/cart.read';
import { quoteViewSchema } from '../src/domain/schemas';
import { call, fixedClock, OPEN_INSTANT, resetDb, testDb } from './helpers';
import { noModels } from './scripted-model';
import { MAX_LINES, MAX_QUANTITY } from '../src/lib/cart-limits';
import { QUOTE_TTL_MS } from '../src/lib/ttl';

const { db, close } = testDb();
afterAll(close);
// The seed already holds quotes and lines (from seeded orders), so assert against the post-reset baseline.
let baseQuotes: number | undefined;
let baseLines: number | undefined;
beforeEach(async () => {
  await resetDb(db);
  baseQuotes = await quoteCount();
  baseLines = await lineCount();
});

const app = createApp({ db, clock: fixedClock(OPEN_INSTANT).now, models: noModels() });
const h = SEED.harbor;
const s = SEED.sakura;

const quoteCount = async () => (await db.select({ n: count() }).from(quotes))[0]?.n;
const lineCount = async () => (await db.select({ n: count() }).from(quoteLines))[0]?.n;

async function expectIneligible(res: { status: number; body: unknown }, code: string) {
  expect(res.status).toBe(422);
  const err = errorEnvelopeSchema.parse(res.body).error;
  expect(err.code).toBe('INELIGIBLE');
  expect(JSON.stringify(err.details)).toContain(code);
  expect(await quoteCount()).toBe(baseQuotes);
  expect(await lineCount()).toBe(baseLines);
}

test('delivery quote persists server totals', async () => {
  const res = await call(app, h.token, 'POST', '/quotes', {
    customerId: h.customers.anna,
    mode: 'delivery',
    items: [{ menuItemId: h.items.margherita, quantity: 2 }],
  });
  expect(res.status).toBe(201);
  const view = quoteViewSchema.parse(res.body);
  expect(view).toMatchObject({ subtotalCents: 2200, feeCents: 250, totalCents: 2450 });
  expect(view.lines).toEqual([
    { menuItemId: h.items.margherita, name: 'Margherita', quantity: 2, unitPriceCents: 1100, lineTotalCents: 2200 },
  ]);
  expect(new Date(view.expiresAt).getTime()).toBe(new Date(OPEN_INSTANT).getTime() + QUOTE_TTL_MS);
  expect(new Date(view.fulfillmentAt).getTime()).toBe(new Date(OPEN_INSTANT).getTime() + (await getSettings(db, { restaurantId: h.restaurantId })).prepMinutes * 60_000);
  const [row] = await db.select().from(quotes).where(eq(quotes.id, view.id));
  expect(row?.totalCents).toBe(2450);
  expect(row?.restaurantId).toBe(h.restaurantId);
  expect(await lineCount()).toBe((baseLines ?? 0) + 1);
});

test('pickup quote has zero fee', async () => {
  const res = await call(app, h.token, 'POST', '/quotes', {
    customerId: h.customers.anna,
    mode: 'pickup',
    items: [{ menuItemId: h.items.cola, quantity: 1 }],
  });
  expect(res.status).toBe(201);
  expect(quoteViewSchema.parse(res.body)).toMatchObject({ subtotalCents: 300, feeCents: 0, totalCents: 300 });
});

test('below delivery minimum is 422 with reason', async () => {
  const res = await call(app, h.token, 'POST', '/quotes', {
    customerId: h.customers.anna,
    mode: 'delivery',
    items: [{ menuItemId: h.items.cola, quantity: 1 }],
  });
  await expectIneligible(res, 'BELOW_MINIMUM');
  const details = errorEnvelopeSchema.parse(res.body).error.details;
  expect(details).toMatchObject({ reasons: [{ code: 'BELOW_MINIMUM' }] });
});

test('unavailable item rejected', async () => {
  const res = await call(app, h.token, 'POST', '/quotes', {
    customerId: h.customers.anna,
    mode: 'pickup',
    items: [{ menuItemId: h.items.calzone, quantity: 1 }],
  });
  await expectIneligible(res, 'ITEM_UNAVAILABLE');
});

test('foreign menu item looks absent', async () => {
  const res = await call(app, h.token, 'POST', '/quotes', {
    customerId: h.customers.anna,
    mode: 'pickup',
    items: [{ menuItemId: s.items.gyoza, quantity: 1 }],
  });
  await expectIneligible(res, 'ITEM_NOT_FOUND');
});

test('foreign customer is 404', async () => {
  const res = await call(app, h.token, 'POST', '/quotes', {
    customerId: s.customers.kenji,
    mode: 'pickup',
    items: [{ menuItemId: h.items.cola, quantity: 1 }],
  });
  expect(res.status).toBe(404);
  expect(errorEnvelopeSchema.parse(res.body).error.code).toBe('NOT_FOUND');
  expect(await quoteCount()).toBe(baseQuotes);
});

test('delivery disabled at sakura', async () => {
  const res = await call(app, s.token, 'POST', '/quotes', {
    customerId: s.customers.kenji,
    mode: 'delivery',
    items: [{ menuItemId: s.items.gyoza, quantity: 5 }],
  });
  await expectIneligible(res, 'MODE_DISABLED');
});

test('closed restaurant', async () => {
  const closedApp = createApp({ db, clock: fixedClock('2026-03-30T12:00:00Z').now, models: noModels() });
  const res = await call(closedApp, s.token, 'POST', '/quotes', {
    customerId: s.customers.kenji,
    mode: 'pickup',
    items: [{ menuItemId: s.items.gyoza, quantity: 1 }],
  });
  await expectIneligible(res, 'CLOSED_AT_FULFILLMENT');
});

test('ordering disabled', async () => {
  await db.update(restaurantSettings).set({ acceptingOrders: false }).where(eq(restaurantSettings.restaurantId, h.restaurantId));
  const res = await call(app, h.token, 'POST', '/quotes', {
    customerId: h.customers.anna,
    mode: 'pickup',
    items: [{ menuItemId: h.items.cola, quantity: 1 }],
  });
  await expectIneligible(res, 'ORDERING_DISABLED');
});

test('extra field rejected', async () => {
  const res = await call(app, h.token, 'POST', '/quotes', {
    customerId: h.customers.anna,
    mode: 'pickup',
    items: [{ menuItemId: h.items.cola, quantity: 1, priceCents: 1 }],
  });
  expect(res.status).toBe(422);
  expect(errorEnvelopeSchema.parse(res.body).error.code).toBe('VALIDATION_FAILED');
  expect(await quoteCount()).toBe(baseQuotes);
});

test('duplicate menu items in one cart rejected', async () => {
  const res = await call(app, h.token, 'POST', '/quotes', {
    customerId: h.customers.anna,
    mode: 'pickup',
    items: [
      { menuItemId: h.items.cola, quantity: MAX_QUANTITY },
      { menuItemId: h.items.cola, quantity: MAX_QUANTITY },
    ],
  });
  expect(res.status).toBe(422);
  expect(errorEnvelopeSchema.parse(res.body).error.code).toBe('VALIDATION_FAILED');
  expect(await quoteCount()).toBe(baseQuotes);
});

test('loadCart with an empty cart returns empty', async () => {
  expect(await loadCart(db, { restaurantId: h.restaurantId }, [])).toEqual([]);
});

test('below the pickup minimum is 422 with the pickup requirement and nothing persisted', async () => {
  const res = await call(app, s.token, 'POST', '/quotes', {
    customerId: s.customers.kenji,
    mode: 'pickup',
    items: [{ menuItemId: s.items.gyoza, quantity: 1 }],
  });
  await expectIneligible(res, 'BELOW_MINIMUM');
  expect(errorEnvelopeSchema.parse(res.body).error.details).toMatchObject({ reasons: [{ code: 'BELOW_MINIMUM', requiredCents: 1000, subtotalCents: 650 }] });
});

test('changing the timezone closes the restaurant at the fixed instant', async () => {
  const body = { customerId: h.customers.anna, mode: 'pickup', items: [{ menuItemId: h.items.margherita, quantity: 1 }] };
  expect((await call(app, h.token, 'POST', '/quotes', body)).status).toBe(201);
  const patched = await call(app, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: { timezone: 'America/New_York' } });
  expect(patched.status).toBe(200);
  const closed = await call(app, h.token, 'POST', '/quotes', body);
  expect(closed.status).toBe(422);
  expect(JSON.stringify(errorEnvelopeSchema.parse(closed.body).error.details)).toContain('CLOSED_AT_FULFILLMENT');
  expect(await quoteCount()).toBe((baseQuotes ?? 0) + 1); // only the open-hours quote above exists
});

test('more than MAX_LINES lines is a 422 and nothing is persisted', async () => {
  const items = Array.from({ length: MAX_LINES + 1 }, () => ({ menuItemId: randomUUID(), quantity: 1 }));
  const res = await call(app, h.token, 'POST', '/quotes', { customerId: h.customers.anna, mode: 'pickup', items });
  expect(res.status).toBe(422);
  expect(errorEnvelopeSchema.parse(res.body).error.code).toBe('VALIDATION_FAILED');
  expect(await quoteCount()).toBe(baseQuotes);
});

test('a quantity above MAX_QUANTITY is rejected as ineligible', async () => {
  const res = await call(app, h.token, 'POST', '/quotes', { customerId: h.customers.anna, mode: 'pickup', items: [{ menuItemId: h.items.cola, quantity: MAX_QUANTITY + 1 }] });
  await expectIneligible(res, 'INVALID_QUANTITY');
});

test('closing at a fixed instant: a restaurant with Friday-night hours is closed in the early hours of Friday', async () => {
  const early = createApp({ db, clock: fixedClock('2026-03-27T00:00:00Z').now, models: noModels() });
  const res = await call(early, h.token, 'POST', '/quotes', { customerId: h.customers.anna, mode: 'pickup', items: [{ menuItemId: h.items.cola, quantity: 1 }] });
  await expectIneligible(res, 'CLOSED_AT_FULFILLMENT');
});

test('pickup disabled rejects a pickup quote over HTTP while delivery still quotes', async () => {
  expect((await call(app, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: { pickupEnabled: false } })).status).toBe(200);
  const pickup = await call(app, h.token, 'POST', '/quotes', { customerId: h.customers.anna, mode: 'pickup', items: [{ menuItemId: h.items.margherita, quantity: 2 }] });
  await expectIneligible(pickup, 'MODE_DISABLED');
  const delivery = await call(app, h.token, 'POST', '/quotes', { customerId: h.customers.anna, mode: 'delivery', items: [{ menuItemId: h.items.margherita, quantity: 2 }] });
  expect(delivery.status).toBe(201);
});
