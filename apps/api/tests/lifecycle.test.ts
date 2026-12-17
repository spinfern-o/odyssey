import { and, count, eq } from 'drizzle-orm';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../src/app';
import { orderEvents, orders, orderStatus, restaurantSettings } from '../src/db/schema';
import { orderDetailSchema } from '../src/domain/schemas';
import { SEED } from '../src/db/seed';
import { errorEnvelopeSchema } from '../src/domain/errors';
import { allowedActions, nextStatus } from '../src/domain/lifecycle';
import { call, fixedClock, OPEN_INSTANT, resetDb, testDb } from './helpers';
import { noModels } from './scripted-model';

const { db, close } = testDb();
afterAll(close);
const app = createApp({ db, clock: fixedClock(OPEN_INSTANT).now, models: noModels() });
const h = SEED.harbor;
const s = SEED.sakura;

beforeEach(async () => {
  await resetDb(db);
});

const err = (body: unknown) => errorEnvelopeSchema.parse(body).error;
const act = (orderId: string, body: unknown, token: string = h.token) =>
  call(app, token, 'POST', `/orders/${orderId}/actions`, body);
const orderRow = async (id: string) =>
  (await db.select({ status: orders.status, version: orders.version }).from(orders).where(eq(orders.id, id)))[0];
const eventCount = async (orderId: string) =>
  (await db.select({ n: count() }).from(orderEvents).where(eq(orderEvents.orderId, orderId)))[0]?.n ?? 0;

test('pending can accept, reject, cancel; accepted can complete, cancel; terminal none', () => {
  expect(allowedActions('pending').sort()).toEqual(['accept', 'cancel', 'reject']);
  expect(allowedActions('accepted').sort()).toEqual(['cancel', 'complete']);
  expect(allowedActions('completed')).toEqual([]);
  expect(allowedActions('cancelled')).toEqual([]);
  expect(allowedActions('rejected')).toEqual([]);
  expect(nextStatus('pending', 'accept')).toBe('accepted');
  expect(nextStatus('accepted', 'complete')).toBe('completed');
  expect(nextStatus('pending', 'complete')).toBeNull();
  expect(nextStatus('completed', 'cancel')).toBeNull();
});

test('cancel pending appends one event and bumps version', async () => {
  const id = h.orders.pending;
  const before = await eventCount(id);
  const res = await act(id, { action: 'cancel', expectedVersion: 1 });
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ orderId: id, fromStatus: 'pending', toStatus: 'cancelled', version: 2 });
  expect(await orderRow(id)).toEqual({ status: 'cancelled', version: 2 });
  expect(await eventCount(id)).toBe(before + 1);
  const [event] = await db
    .select({ id: orderEvents.id, fromStatus: orderEvents.fromStatus, toStatus: orderEvents.toStatus, actor: orderEvents.actor, proposalId: orderEvents.proposalId, at: orderEvents.at })
    .from(orderEvents)
    .where(and(eq(orderEvents.orderId, id), eq(orderEvents.toStatus, 'cancelled')));
  expect(event).toMatchObject({ fromStatus: 'pending', toStatus: 'cancelled', actor: 'operator', proposalId: null });
  expect(event?.at.toISOString()).toBe(new Date(OPEN_INSTANT).toISOString());
  expect(res.body).toMatchObject({ eventId: event?.id });
});

test('terminal order rejects actions', async () => {
  const id = h.orders.completed;
  const before = await eventCount(id);
  const res = await act(id, { action: 'cancel', expectedVersion: 3 });
  expect(res.status).toBe(409);
  expect(err(res.body)).toMatchObject({ code: 'INVALID_TRANSITION', details: { status: 'completed', allowedActions: [] } });
  expect(await orderRow(id)).toEqual({ status: 'completed', version: 3 });
  expect(await eventCount(id)).toBe(before);
});

test('client cannot send a status', async () => {
  const id = h.orders.pending;
  const res = await act(id, { status: 'completed', expectedVersion: 1 });
  expect(res.status).toBe(422);
  expect(err(res.body).code).toBe('VALIDATION_FAILED');
  const extra = await act(id, { action: 'accept', status: 'completed', expectedVersion: 1 });
  expect(extra.status).toBe(422);
  expect(await orderRow(id)).toEqual({ status: 'pending', version: 1 });
});

test('orders remain manageable while ordering is disabled', async () => {
  await db.update(restaurantSettings).set({ acceptingOrders: false }).where(eq(restaurantSettings.restaurantId, h.restaurantId));
  const res = await act(h.orders.accepted, { action: 'complete', expectedVersion: 2 });
  expect(res.status).toBe(200);
  expect(await orderRow(h.orders.accepted)).toEqual({ status: 'completed', version: 3 });
});

test('foreign order action is 404 and changes nothing', async () => {
  const id = s.orders.pending;
  const before = await eventCount(id);
  const foreign = await act(id, { action: 'cancel', expectedVersion: 1 });
  const absent = await act('00000000-0000-4000-8000-000000000999', { action: 'cancel', expectedVersion: 1 });
  expect([foreign.status, absent.status]).toEqual([404, 404]);
  expect(err(foreign.body)).toEqual(err(absent.body));
  expect(err(foreign.body).code).toBe('NOT_FOUND');
  expect(await orderRow(id)).toEqual({ status: 'pending', version: 1 });
  expect(await eventCount(id)).toBe(before);
});

test('stale order version returns current order', async () => {
  const id = h.orders.pending;
  expect((await act(id, { action: 'accept', expectedVersion: 1 })).status).toBe(200);
  const res = await act(id, { action: 'cancel', expectedVersion: 1 });
  expect(res.status).toBe(409);
  expect(err(res.body)).toMatchObject({
    code: 'STALE_VERSION',
    details: { currentVersion: 2, current: { id, status: 'accepted', version: 2 } },
  });
  expect(await orderRow(id)).toEqual({ status: 'accepted', version: 2 });
});

test('GET /orders/{id} returns exactly the lifecycle allowed actions, each accepted by the action route', async () => {
  for (const status of orderStatus.enumValues) {
    await resetDb(db);
    const id = h.orders[status];
    const detail = orderDetailSchema.parse((await call(app, h.token, 'GET', `/orders/${id}`)).body);
    expect(detail.allowedActions).toEqual(allowedActions(status));
    if (status === 'completed' || status === 'cancelled' || status === 'rejected') expect(detail.allowedActions).toEqual([]);
    for (const action of detail.allowedActions) {
      await resetDb(db);
      const res = await act(id, { action, expectedVersion: detail.version });
      expect(res.status, `${status}/${action}`).toBe(200);
    }
  }
});
