import { and, count, eq } from 'drizzle-orm';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../src/app';
import { idempotencyKeys, menuItems, orderEvents, orders, restaurantSettings } from '../src/db/schema';
import { SEED } from '../src/db/seed';
import { errorEnvelopeSchema } from '../src/domain/errors';
import { orderDetailSchema, orderSummarySchema, quoteViewSchema } from '../src/domain/schemas';
import { getSettings } from '../src/domain/settings.read';
import { call, fixedClock, OPEN_INSTANT, resetDb, testDb } from './helpers';
import { noModels } from './scripted-model';
import { QUOTE_TTL_MS } from '../src/lib/ttl';

const { db, close } = testDb();
afterAll(close);
const clock = fixedClock(OPEN_INSTANT);
const app = createApp({ db, clock: clock.now, models: noModels() });
const h = SEED.harbor;
const s = SEED.sakura;

// The seed holds historical orders, so persisted-state checks compare against the post-reset baseline.
const orderTotal = async () => (await db.select({ n: count() }).from(orders))[0]?.n ?? 0;
const keyTotal = async () => (await db.select({ n: count() }).from(idempotencyKeys))[0]?.n ?? 0;
const ordersForQuote = async (quoteId: string) =>
  (await db.select({ n: count() }).from(orders).where(eq(orders.quoteId, quoteId)))[0]?.n;
let baseOrders = 0;
let baseKeys = 0;
beforeEach(async () => {
  clock.set(OPEN_INSTANT);
  await resetDb(db);
  baseOrders = await orderTotal();
  baseKeys = await keyTotal();
});

const code = (body: unknown) => errorEnvelopeSchema.parse(body).error.code;

async function quote(target: typeof h | typeof s = h, appUnderTest = app): Promise<string> {
  const body =
    target.restaurantId === h.restaurantId
      ? { customerId: h.customers.anna, mode: 'pickup', items: [{ menuItemId: h.items.margherita, quantity: 2 }] }
      : { customerId: s.customers.kenji, mode: 'pickup', items: [{ menuItemId: s.items.gyoza, quantity: 2 }] };
  const res = await call(appUnderTest, target.token, 'POST', '/quotes', body);
  expect(res.status).toBe(201);
  return quoteViewSchema.parse(res.body).id;
}

async function submit(token: string, quoteId: string, key: string, appUnderTest = app) {
  const res = await appUnderTest.request('/orders', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ quoteId }),
  });
  const body: unknown = await res.json();
  return { status: res.status, body, replayed: res.headers.get('Idempotent-Replayed') };
}

async function expectNothingPersisted() {
  expect(await orderTotal()).toBe(baseOrders);
  expect(await keyTotal()).toBe(baseKeys);
}

test('retry with same key returns the same order', async () => {
  const quoteId = await quote();
  const first = await submit(h.token, quoteId, 'key-retry-0001');
  expect(first.status).toBe(201);
  expect(first.replayed).toBeNull();
  const second = await submit(h.token, quoteId, 'key-retry-0001');
  expect(second.status).toBe(200);
  expect(second.replayed).toBe('true');
  const a = orderDetailSchema.parse(first.body);
  const b = orderDetailSchema.parse(second.body);
  expect(b.id).toBe(a.id);
  const initialEvents = (await db.select({ n: count() }).from(orderEvents).where(eq(orderEvents.orderId, a.id)))[0]?.n;
  expect([await ordersForQuote(quoteId), initialEvents]).toEqual([1, 1]);
  const [key] = await db.select().from(idempotencyKeys).where(eq(idempotencyKeys.key, 'key-retry-0001'));
  expect(key?.orderId).toBe(a.id);
});

test('retry after quote expiry still replays the original order', async () => {
  const quoteId = await quote();
  const first = await submit(h.token, quoteId, 'key-expiry-0001');
  expect(first.status).toBe(201);
  clock.set(new Date(Date.parse(OPEN_INSTANT) + QUOTE_TTL_MS + 60_000).toISOString());
  const second = await submit(h.token, quoteId, 'key-expiry-0001');
  expect(second.status).toBe(200);
  expect(second.replayed).toBe('true');
  expect(orderDetailSchema.parse(second.body).id).toBe(orderDetailSchema.parse(first.body).id);
  expect(await ordersForQuote(quoteId)).toBe(1);
});

test('same key with different quote conflicts', async () => {
  const q1 = await quote();
  const q2 = await quote();
  expect((await submit(h.token, q1, 'key-conflict-01')).status).toBe(201);
  const res = await submit(h.token, q2, 'key-conflict-01');
  expect(res.status).toBe(409);
  expect(code(res.body)).toBe('IDEMPOTENCY_CONFLICT');
  expect(await ordersForQuote(q2)).toBe(0);
  expect(await orderTotal()).toBe(baseOrders + 1);
});

test('concurrent same-key submits on separate connections make one order', async () => {
  const quoteId = await quote();
  const c1 = testDb();
  const c2 = testDb();
  try {
    const app1 = createApp({ db: c1.db, clock: clock.now, models: noModels() });
    const app2 = createApp({ db: c2.db, clock: clock.now, models: noModels() });
    const results = await Promise.all([
      submit(h.token, quoteId, 'key-concurrent-1', app1),
      submit(h.token, quoteId, 'key-concurrent-1', app2),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    const [a, b] = results.map((r) => orderDetailSchema.parse(r.body).id);
    expect(a).toBe(b);
    expect(await ordersForQuote(quoteId)).toBe(1);
    expect(await keyTotal()).toBe(baseKeys + 1);
  } finally {
    await Promise.all([c1.close(), c2.close()]);
  }
});

test('same key at two restaurants makes two orders', async () => {
  const hq = await quote(h);
  const sq = await quote(s);
  const hr = await submit(h.token, hq, 'key-shared-0001');
  const sr = await submit(s.token, sq, 'key-shared-0001');
  expect([hr.status, sr.status]).toEqual([201, 201]);
  expect(orderDetailSchema.parse(hr.body).id).not.toBe(orderDetailSchema.parse(sr.body).id);
  expect(await orderTotal()).toBe(baseOrders + 2);
  expect(await keyTotal()).toBe(baseKeys + 2);
});

test('second key on the same quote is rejected', async () => {
  const quoteId = await quote();
  expect((await submit(h.token, quoteId, 'key-first-00001')).status).toBe(201);
  const res = await submit(h.token, quoteId, 'key-second-0001');
  expect(res.status).toBe(409);
  expect(code(res.body)).toBe('QUOTE_ALREADY_USED');
  expect(await ordersForQuote(quoteId)).toBe(1);
  // The failed submit rolled back its key row.
  expect(await keyTotal()).toBe(baseKeys + 1);
});

test('price raised after quote requires review', async () => {
  const quoteId = await quote();
  await db.update(menuItems).set({ priceCents: 1200 }).where(eq(menuItems.id, h.items.margherita));
  const res = await submit(h.token, quoteId, 'key-price-00001');
  expect(res.status).toBe(409);
  const err = errorEnvelopeSchema.parse(res.body).error;
  expect(err.code).toBe('QUOTE_CHANGED');
  expect(err.details).toEqual({ subtotalCents: 2400, feeCents: 0, totalCents: 2400 });
  await expectNothingPersisted();
});

test('item made unavailable after quote', async () => {
  const quoteId = await quote();
  await db.update(menuItems).set({ available: false }).where(eq(menuItems.id, h.items.margherita));
  const res = await submit(h.token, quoteId, 'key-unavail-001');
  expect(res.status).toBe(422);
  const err = errorEnvelopeSchema.parse(res.body).error;
  expect(err.code).toBe('INELIGIBLE');
  expect(err.details).toMatchObject({ reasons: [{ code: 'ITEM_UNAVAILABLE', menuItemId: h.items.margherita }] });
  await expectNothingPersisted();
});

test('ordering disabled after quote', async () => {
  const quoteId = await quote();
  await db
    .update(restaurantSettings)
    .set({ acceptingOrders: false })
    .where(eq(restaurantSettings.restaurantId, h.restaurantId));
  const res = await submit(h.token, quoteId, 'key-disabled-01');
  expect(res.status).toBe(422);
  const err = errorEnvelopeSchema.parse(res.body).error;
  expect(err.code).toBe('INELIGIBLE');
  expect(err.details).toMatchObject({ reasons: [{ code: 'ORDERING_DISABLED' }] });
  await expectNothingPersisted();
});

test('expired quote', async () => {
  const quoteId = await quote();
  clock.set(new Date(Date.parse(OPEN_INSTANT) + QUOTE_TTL_MS + 60_000).toISOString());
  const res = await submit(h.token, quoteId, 'key-expired-001');
  expect(res.status).toBe(410);
  expect(code(res.body)).toBe('QUOTE_EXPIRED');
  await expectNothingPersisted();
});

test('a quote submitted exactly at QUOTE_TTL_MS is already expired', async () => {
  const quoteId = await quote();
  clock.set(new Date(Date.parse(OPEN_INSTANT) + QUOTE_TTL_MS).toISOString());
  const res = await submit(h.token, quoteId, 'key-boundary-01');
  expect(res.status).toBe(410);
  expect(code(res.body)).toBe('QUOTE_EXPIRED');
  await expectNothingPersisted();
});

test('the stored fulfillment time is now plus the preparation time', async () => {
  const prepMinutes = (await getSettings(db, { restaurantId: h.restaurantId })).prepMinutes;
  const res = await submit(h.token, await quote(), 'key-fulfil-0001');
  expect(res.status).toBe(201);
  const detail = orderDetailSchema.parse((await call(app, h.token, 'GET', `/orders/${orderDetailSchema.parse(res.body).id}`)).body);
  expect(detail.fulfillmentAt).toBe(new Date(Date.parse(OPEN_INSTANT) + prepMinutes * 60_000).toISOString());
});

test('toggling auto-accept through settings changes the status of the next order', async () => {
  const toggle = (expectedVersion: number, autoAccept: boolean) =>
    call(app, h.token, 'PATCH', '/settings', { expectedVersion, patch: { autoAccept } });
  expect((await toggle(1, true)).status).toBe(200);
  const accepted = orderDetailSchema.parse((await submit(h.token, await quote(), 'key-auto-on-001')).body);
  expect(accepted.status).toBe('accepted');
  expect((await toggle(2, false)).status).toBe(200);
  const pending = orderDetailSchema.parse((await submit(h.token, await quote(), 'key-auto-off-01')).body);
  expect(pending.status).toBe('pending');
});

test('closing the restaurant after the quote makes submit ineligible and persists nothing', async () => {
  const quoteId = await quote();
  expect((await call(app, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: { hours: [] } })).status).toBe(200);
  const res = await submit(h.token, quoteId, 'key-hours-0001');
  expect(res.status).toBe(422);
  const err = errorEnvelopeSchema.parse(res.body).error;
  expect(err.code).toBe('INELIGIBLE');
  expect(err.details).toEqual({ reasons: [{ code: 'CLOSED_AT_FULFILLMENT' }] });
  await expectNothingPersisted();
});

test('auto-accept decides initial status', async () => {
  const hr = orderDetailSchema.parse((await submit(h.token, await quote(h), 'key-auto-harbor')).body);
  const sr = orderDetailSchema.parse((await submit(s.token, await quote(s), 'key-auto-sakura')).body);
  expect(hr.status).toBe('pending');
  expect(sr.status).toBe('accepted');
  expect(hr.version).toBe(1);
  expect(hr.events).toEqual([{ fromStatus: null, toStatus: 'pending', actor: 'customer', proposalId: null, at: OPEN_INSTANT.replace('Z', '.000Z') }]);
  expect(sr.events).toMatchObject([{ fromStatus: null, toStatus: 'accepted', actor: 'customer' }]);
  const [row] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, sr.id));
  expect(row?.status).toBe('accepted');
});

test('snapshot survives menu edits', async () => {
  const created = orderDetailSchema.parse((await submit(h.token, await quote(), 'key-snapshot-01')).body);
  expect(created.lines).toEqual([
    { menuItemId: h.items.margherita, itemName: 'Margherita', unitPriceCents: 1100, quantity: 2, lineTotalCents: 2200 },
  ]);
  expect(created).toMatchObject({ subtotalCents: 2200, feeCents: 0, totalCents: 2200, mode: 'pickup', customerId: h.customers.anna });
  await db
    .update(menuItems)
    .set({ name: 'Renamed', priceCents: 9999 })
    .where(and(eq(menuItems.restaurantId, h.restaurantId), eq(menuItems.id, h.items.margherita)));
  const res = await call(app, h.token, 'GET', `/orders/${created.id}`);
  expect(res.status).toBe(200);
  const read = orderDetailSchema.parse(res.body);
  expect(read.lines).toEqual(created.lines);
  expect(read.totalCents).toBe(2200);
});

test('missing Idempotency-Key is 422', async () => {
  const quoteId = await quote();
  const res = await call(app, h.token, 'POST', '/orders', { quoteId });
  expect(res.status).toBe(422);
  expect(code(res.body)).toBe('VALIDATION_FAILED');
  const short = await submit(h.token, quoteId, 'short');
  expect(short.status).toBe(422);
  await expectNothingPersisted();
});

test('foreign order is 404 like a missing one', async () => {
  const foreign = await call(app, h.token, 'GET', `/orders/${s.orders.pending}`);
  const missing = await call(app, h.token, 'GET', '/orders/00000000-0000-4000-8000-999999999999');
  expect(foreign.status).toBe(404);
  expect(code(foreign.body)).toBe('NOT_FOUND');
  expect(foreign).toEqual(missing);
  // A sakura quote id submitted with the harbor token is also not found, and leaves no key behind.
  const sq = await quote(s);
  const res = await submit(h.token, sq, 'key-foreign-001');
  expect(res.status).toBe(404);
  expect(await ordersForQuote(sq)).toBe(0);
  expect(await keyTotal()).toBe(baseKeys);
});

test('order list is tenant-scoped and filters by status', async () => {
  const res = await call(app, h.token, 'GET', '/orders?status=pending');
  expect(res.status).toBe(200);
  const rows = orderSummarySchema.array().parse(res.body);
  expect(rows.map((o) => o.id)).toEqual([h.orders.pending]);
  expect(rows[0]).not.toHaveProperty('lines');
  const all = orderSummarySchema.array().parse((await call(app, h.token, 'GET', '/orders')).body);
  expect(all.map((o) => o.id).sort()).toEqual(Object.values(h.orders).sort());
  expect((await call(app, h.token, 'GET', '/orders?status=bogus')).status).toBe(422);
});

test('same key with upper-cased quote id replays', async () => {
  const quoteId = await quote();
  expect((await submit(h.token, quoteId, 'key-case-0001')).status).toBe(201);
  const again = await submit(h.token, quoteId.toUpperCase(), 'key-case-0001');
  expect(again.status).toBe(200);
  expect(again.replayed).toBe('true');
  expect(await ordersForQuote(quoteId)).toBe(1);
});

test('line price change with equal total requires review', async () => {
  const res = await call(app, h.token, 'POST', '/quotes', {
    customerId: h.customers.anna,
    mode: 'pickup',
    items: [
      { menuItemId: h.items.margherita, quantity: 1 },
      { menuItemId: h.items.pepperoni, quantity: 1 },
    ],
  });
  expect(res.status).toBe(201);
  const quoteId = quoteViewSchema.parse(res.body).id;
  await db.update(menuItems).set({ priceCents: 1300 }).where(eq(menuItems.id, h.items.margherita));
  await db.update(menuItems).set({ priceCents: 1100 }).where(eq(menuItems.id, h.items.pepperoni));
  const sub = await submit(h.token, quoteId, 'key-swap-00001');
  expect(sub.status).toBe(409);
  const err = errorEnvelopeSchema.parse(sub.body).error;
  expect(err.code).toBe('QUOTE_CHANGED');
  expect(err.details).toEqual({ subtotalCents: 2400, feeCents: 0, totalCents: 2400 });
  await expectNothingPersisted();
});

test('concurrent different keys on one quote make one order', async () => {
  const quoteId = await quote();
  const clients = Array.from({ length: 4 }, () => testDb());
  try {
    const results = await Promise.all(
      clients.map((c, i) => submit(h.token, quoteId, `key-race-000${String(i)}`, createApp({ db: c.db, clock: clock.now, models: noModels() }))),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    for (const r of results.filter((x) => x.status === 409)) expect(code(r.body)).toBe('QUOTE_ALREADY_USED');
    expect(await ordersForQuote(quoteId)).toBe(1);
    expect(await keyTotal()).toBe(baseKeys + 1);
  } finally {
    await Promise.all(clients.map((c) => c.close()));
  }
});

async function deliveryQuote(): Promise<{ id: string; subtotalCents: number; totalCents: number }> {
  const res = await call(app, h.token, 'POST', '/quotes', {
    customerId: h.customers.anna,
    mode: 'delivery',
    items: [{ menuItemId: h.items.margherita, quantity: 2 }],
  });
  expect(res.status).toBe(201);
  const view = quoteViewSchema.parse(res.body);
  return { id: view.id, subtotalCents: view.subtotalCents, totalCents: view.totalCents };
}

test('a delivery fee change after the quote requires review and persists nothing', async () => {
  const q = await deliveryQuote();
  expect(q.totalCents).toBe(2450);
  const patched = await call(app, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: { deliveryFeeCents: 350 } });
  expect(patched.status).toBe(200);
  const res = await submit(h.token, q.id, 'key-fee-change-1');
  expect(res.status).toBe(409);
  const err = errorEnvelopeSchema.parse(res.body).error;
  expect(err.code).toBe('QUOTE_CHANGED');
  expect(err.details).toEqual({ subtotalCents: q.subtotalCents, feeCents: 350, totalCents: q.subtotalCents + 350 });
  await expectNothingPersisted();
});

test('raising the delivery minimum above the subtotal after the quote is rejected as ineligible', async () => {
  const q = await deliveryQuote();
  const patched = await call(app, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: { deliveryMinCents: 3000 } });
  expect(patched.status).toBe(200);
  const res = await submit(h.token, q.id, 'key-min-change-1');
  expect(res.status).toBe(422);
  const err = errorEnvelopeSchema.parse(res.body).error;
  expect(err.code).toBe('INELIGIBLE');
  expect(err.details).toEqual({ reasons: [{ code: 'BELOW_MINIMUM', requiredCents: 3000, subtotalCents: q.subtotalCents }] });
  await expectNothingPersisted();
});
