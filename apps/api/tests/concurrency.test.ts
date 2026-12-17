import { and, asc, count, eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../src/app';
import { menuItems, openingHours, orderEvents, orders, restaurantSettings } from '../src/db/schema';
import { SEED } from '../src/db/seed';
import { errorEnvelopeSchema } from '../src/domain/errors';
import { patchMenuItem } from '../src/domain/menu.write';
import { MAX_CENTS, menuItemSchema, quoteViewSchema } from '../src/domain/schemas';
import { getSettings } from '../src/domain/settings.read';
import { call, fixedClock, OPEN_INSTANT, resetDb, testDb } from './helpers';
import { noModels } from './scripted-model';

const { db, close } = testDb();
afterAll(close);
const clock = fixedClock(OPEN_INSTANT);
const app = createApp({ db, clock: clock.now, models: noModels() });
const h = SEED.harbor;
const ctx = { restaurantId: h.restaurantId };

beforeEach(async () => {
  clock.set(OPEN_INSTANT);
  await resetDb(db);
});

const err = (body: unknown) => errorEnvelopeSchema.parse(body).error;
const eventCount = async (orderId: string) =>
  (await db.select({ n: count() }).from(orderEvents).where(eq(orderEvents.orderId, orderId)))[0]?.n ?? 0;
const menuRow = async (id: string) =>
  (await db.select({ priceCents: menuItems.priceCents, available: menuItems.available, version: menuItems.version }).from(menuItems).where(eq(menuItems.id, id)))[0];

/** Two apps on two separate connection pools, closed afterwards. */
async function withTwoClients(fn: (a: ReturnType<typeof createApp>, b: ReturnType<typeof createApp>) => Promise<void>) {
  const c1 = testDb();
  const c2 = testDb();
  try {
    await fn(createApp({ db: c1.db, clock: clock.now, models: noModels() }), createApp({ db: c2.db, clock: clock.now, models: noModels() }));
  } finally {
    await Promise.all([c1.close(), c2.close()]);
  }
}

test('racing order actions: one wins, one conflicts', async () => {
  const id = h.orders.pending;
  const before = await eventCount(id);
  await withTwoClients(async (a, b) => {
    const results = await Promise.all([
      call(a, h.token, 'POST', `/orders/${id}/actions`, { action: 'accept', expectedVersion: 1 }),
      call(b, h.token, 'POST', `/orders/${id}/actions`, { action: 'cancel', expectedVersion: 1 }),
    ]);
    const racingStatuses = results.map((r) => r.status);
    expect(racingStatuses.sort()).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409);
    expect(err(loser?.body)).toMatchObject({ code: 'STALE_VERSION', details: { currentVersion: 2 } });
    const winner = results.find((r) => r.status === 200);
    const [row] = await db.select({ status: orders.status, version: orders.version }).from(orders).where(eq(orders.id, id));
    expect(winner?.body).toMatchObject({ toStatus: row?.status, version: 2 });
    expect(row?.version).toBe(2);
    const [event] = await db
      .select({ fromStatus: orderEvents.fromStatus, toStatus: orderEvents.toStatus })
      .from(orderEvents)
      .where(and(eq(orderEvents.orderId, id), eq(orderEvents.fromStatus, 'pending')));
    expect(event).toEqual({ fromStatus: 'pending', toStatus: row?.status });
    expect(row?.status).toBe(results[0].status === 200 ? 'accepted' : 'cancelled');
  });
  expect(await eventCount(id)).toBe(before + 1);
});

test('racing settings patches: one wins', async () => {
  const before = await getSettings(db, ctx);
  const patches = [{ deliveryFeeCents: 400 }, { deliveryFeeCents: 500, deliveryMinCents: 3000 }];
  await withTwoClients(async (a, b) => {
    const results = await Promise.all([
      call(a, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: patches[0] }),
      call(b, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: patches[1] }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winnerPatch = patches[results.findIndex((r) => r.status === 200)];
    expect(await getSettings(db, ctx)).toEqual({ ...before, ...winnerPatch, version: 2 });
  });
});

test('stale settings version returns current state', async () => {
  expect((await call(app, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: { deliveryFeeCents: 300 } })).status).toBe(200);
  const res = await call(app, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: { deliveryFeeCents: 999 } });
  expect(res.status).toBe(409);
  const e = err(res.body);
  expect(e).toMatchObject({ code: 'STALE_VERSION', details: { currentVersion: 2, current: { deliveryFeeCents: 300, version: 2 } } });
  expect(await getSettings(db, ctx)).toMatchObject({ deliveryFeeCents: 300, version: 2 });
});

/** Resolves once another session's statement matching the fragment is blocked on a lock: a known point mid-transaction. */
async function lockWaiter(queryFragment: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    const rows = await db.execute(
      sql`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pid <> pg_backend_pid() AND position(${queryFragment} in query) > 0`,
    );
    if (rows.length > 0) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`no session blocked on a lock while running ${queryFragment}`);
}

test('settings read sees settings and hours from one snapshot', async () => {
  const a = testDb();
  const b = testDb();
  try {
    let read: ReturnType<typeof getSettings> | undefined;
    await b.db.transaction(async (tx) => {
      // Holding the hours table makes the reader stop mid-read; then commit a change to both tables.
      await tx.execute(sql`LOCK TABLE opening_hours IN ACCESS EXCLUSIVE MODE`);
      read = getSettings(a.db, ctx);
      await lockWaiter('opening_hours');
      await tx.update(restaurantSettings).set({ deliveryFeeCents: 999, version: 2 }).where(eq(restaurantSettings.restaurantId, h.restaurantId));
      await tx
        .update(openingHours)
        .set({ opensMin: 18 * 60 })
        .where(and(eq(openingHours.restaurantId, h.restaurantId), eq(openingHours.weekday, 5)));
    });
    const seen = await read;
    expect({ version: seen?.version, fee: seen?.deliveryFeeCents, friday: seen?.hours.find((w) => w.weekday === 5)?.opensMin }).toEqual({
      version: 2,
      fee: 999,
      friday: 18 * 60,
    });
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
});

test('settings patch waits for in-flight submit', async () => {
  const q = await call(app, h.token, 'POST', '/quotes', {
    customerId: h.customers.anna,
    mode: 'delivery',
    items: [{ menuItemId: h.items.margherita, quantity: 2 }],
  });
  expect(q.status).toBe(201);
  const quoteId = quoteViewSchema.parse(q.body).id;

  const [a, b, c] = [testDb(), testDb(), testDb()];
  const finished: string[] = [];
  try {
    let submit: Promise<{ status: number; body: unknown }> | undefined;
    let patch: Promise<{ status: number; body: unknown }> | undefined;
    // Client C holds the menu row, so A's real submitOrder stops after its settings FOR SHARE, at the menu lock.
    const holder = c.db.transaction(async (tx) => {
      await tx.select({ id: menuItems.id }).from(menuItems).where(eq(menuItems.id, h.items.margherita)).for('update');
      submit = call(createApp({ db: a.db, clock: clock.now, models: noModels() }), h.token, 'POST', '/orders', { quoteId }, { 'Idempotency-Key': 'key-inflight-01' }).then((r) => {
        finished.push('submit');
        return r;
      });
      await lockWaiter('"menu_items"');
      // Client B raises the fee mid-submit. It must queue behind A's settings lock, not slip in.
      patch = call(createApp({ db: b.db, clock: clock.now, models: noModels() }), h.token, 'PATCH', '/settings', {
        expectedVersion: 1,
        patch: { deliveryFeeCents: 450, deliveryMinCents: 3000 },
      }).then((r) => {
        finished.push('patch');
        return r;
      });
      await lockWaiter('update "restaurant_settings"');
    }); // commits, releasing the menu row: A finishes, then B
    await holder;
    const [submitted, patched] = await Promise.all([submit, patch]);
    expect(submitted?.status).toBe(201);
    expect(patched?.status).toBe(200);
    expect(finished).toEqual(['submit', 'patch']);
    // The order is wholly the old configuration: old fee, and it passed the old 15.00 minimum.
    const [order] = await db.select({ feeCents: orders.feeCents, totalCents: orders.totalCents }).from(orders).where(eq(orders.quoteId, quoteId));
    expect(order).toEqual({ feeCents: 250, totalCents: 2450 });
    expect(await getSettings(db, ctx)).toMatchObject({ deliveryFeeCents: 450, deliveryMinCents: 3000, version: 2 });
  } finally {
    await Promise.all([a.close(), b.close(), c.close()]);
  }
});

test('menu price change via API makes submit require review', async () => {
  const q = await call(app, h.token, 'POST', '/quotes', {
    customerId: h.customers.anna,
    mode: 'pickup',
    items: [{ menuItemId: h.items.margherita, quantity: 2 }],
  });
  expect(q.status).toBe(201);
  const quoteId = quoteViewSchema.parse(q.body).id;
  const p = await call(app, h.token, 'PATCH', `/menu-items/${h.items.margherita}`, { expectedVersion: 1, patch: { priceCents: 1200 } });
  expect(p.status).toBe(200);
  expect(menuItemSchema.parse(p.body)).toMatchObject({ id: h.items.margherita, priceCents: 1200, available: true, version: 2 });
  const res = await call(app, h.token, 'POST', '/orders', { quoteId }, { 'Idempotency-Key': 'key-menu-patch-01' });
  expect(res.status).toBe(409);
  expect(err(res.body).code).toBe('QUOTE_CHANGED');
});

test('racing menu patches: one wins', async () => {
  const id = h.items.pepperoni;
  const patches = [{ priceCents: 1400 }, { priceCents: 1500, available: false }];
  await withTwoClients(async (a, b) => {
    const results = await Promise.all([
      call(a, h.token, 'PATCH', `/menu-items/${id}`, { expectedVersion: 1, patch: patches[0] }),
      call(b, h.token, 'PATCH', `/menu-items/${id}`, { expectedVersion: 1, patch: patches[1] }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409);
    expect(err(loser?.body)).toMatchObject({ code: 'STALE_VERSION', details: { currentVersion: 2, current: { id, version: 2 } } });
    const winnerPatch = patches[results.findIndex((r) => r.status === 200)];
    expect(await menuRow(id)).toEqual({ priceCents: 1300, available: true, ...winnerPatch, version: 2 });
  });
});

test('menu patch validates price cap, emptiness and tenant', async () => {
  const id = h.items.cola;
  const patch = (itemId: string, body: unknown) => call(app, h.token, 'PATCH', `/menu-items/${itemId}`, body);
  const over = await patch(id, { expectedVersion: 1, patch: { priceCents: MAX_CENTS + 1 } });
  const empty = await patch(id, { expectedVersion: 1, patch: {} });
  const unknown = await patch(id, { expectedVersion: 1, patch: { name: 'Pepsi' } });
  expect([over.status, empty.status, unknown.status]).toEqual([422, 422, 422]);
  expect(await menuRow(id)).toEqual({ priceCents: 300, available: true, version: 1 });

  const foreign = await patch(SEED.sakura.items.gyoza, { expectedVersion: 1, patch: { available: false } });
  const absent = await patch('00000000-0000-4000-8000-000000000999', { expectedVersion: 1, patch: { available: false } });
  expect([foreign.status, absent.status]).toEqual([404, 404]);
  expect(err(foreign.body)).toEqual(err(absent.body));
  expect(await menuRow(SEED.sakura.items.gyoza)).toMatchObject({ available: true, version: 1 });

  const max = await patch(id, { expectedVersion: 1, patch: { priceCents: MAX_CENTS, available: false } });
  expect(max.status).toBe(200);
  expect(await menuRow(id)).toEqual({ priceCents: MAX_CENTS, available: false, version: 2 });
  const zero = await patch(id, { expectedVersion: 2, patch: { priceCents: 0 } });
  expect(zero.status).toBe(200);
  expect(await menuRow(id)).toEqual({ priceCents: 0, available: false, version: 3 });
});

test('racing hours patches: one week wins whole', async () => {
  const weeks = [
    [{ weekday: 1, opensMin: 600, closesMin: 1200 }, { weekday: 2, opensMin: 600, closesMin: 1200 }],
    [{ weekday: 3, opensMin: 700, closesMin: 1300 }, { weekday: 4, opensMin: 700, closesMin: 1300 }, { weekday: 5, opensMin: 700, closesMin: 1300 }],
  ];
  await withTwoClients(async (a, b) => {
    const results = await Promise.all([
      call(a, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: { hours: weeks[0] } }),
      call(b, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: { hours: weeks[1] } }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = weeks[results.findIndex((r) => r.status === 200)];
    const stored = await db
      .select({ weekday: openingHours.weekday, opensMin: openingHours.opensMin, closesMin: openingHours.closesMin })
      .from(openingHours)
      .where(eq(openingHours.restaurantId, h.restaurantId))
      .orderBy(asc(openingHours.weekday));
    expect(stored).toEqual(winner);
  });
});

test('domain enforces the menu price cap', async () => {
  const id = h.items.cola;
  await expect(
    patchMenuItem(db, ctx, { menuItemId: id, expectedVersion: 1, patch: { priceCents: MAX_CENTS + 1 } }),
  ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(await menuRow(id)).toEqual({ priceCents: 300, available: true, version: 1 });
});
