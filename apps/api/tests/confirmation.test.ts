import { and, count, eq } from 'drizzle-orm';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../src/app';
import { orderEvents, proposals, restaurantSettings } from '../src/db/schema';
import { SEED } from '../src/db/seed';
import { errorEnvelopeSchema } from '../src/domain/errors';
import { getOrder } from '../src/domain/orders.read';
import { proposeOrderAction, proposeSettingsChange } from '../src/domain/propose';
import { proposalPayloadSchema, proposalViewSchema } from '../src/domain/schemas';
import { getSettings } from '../src/domain/settings.read';
import { call, fixedClock, OPEN_INSTANT, resetDb, testDb } from './helpers';

const { db, close } = testDb();
afterAll(close);
const clock = fixedClock(OPEN_INSTANT);
const app = createApp({ db, clock: clock.now });
const h = SEED.harbor;
const ctx = { restaurantId: h.restaurantId };

beforeEach(async () => {
  clock.set(OPEN_INSTANT);
  await resetDb(db);
});

const err = (body: unknown) => errorEnvelopeSchema.parse(body).error;
const confirm = (id: string, token: string = h.token, body?: unknown) =>
  call(app, token, 'POST', `/proposals/${id}/confirm`, body);
const settings = () => getSettings(db, ctx);
const proposalRow = async (id: string) =>
  (await db.select({ status: proposals.status, payload: proposals.payload, resolvedAt: proposals.resolvedAt }).from(proposals).where(eq(proposals.id, id)))[0];
const proposalCount = async () => (await db.select({ n: count() }).from(proposals))[0]?.n ?? 0;
const proposalEvents = async (orderId: string, proposalId: string) =>
  db
    .select({ actor: orderEvents.actor, proposalId: orderEvents.proposalId, toStatus: orderEvents.toStatus })
    .from(orderEvents)
    .where(and(eq(orderEvents.orderId, orderId), eq(orderEvents.proposalId, proposalId)));
const proposeFee = () => proposeSettingsChange(db, ctx, clock.now, { deliveryMinCents: 2000, deliveryFeeCents: 350 });

test('unconfirmed proposal changes nothing', async () => {
  const before = await settings();
  const view = await proposeFee();
  expect(view).toMatchObject({ kind: 'settings_patch', status: 'pending' });
  expect(view.expiresAt).toBe(new Date(Date.parse(OPEN_INSTANT) + 10 * 60_000).toISOString());
  expect(await settings()).toEqual(before);
  expect(before.version).toBe(1);
});

test('confirm applies only the stated fields', async () => {
  const before = await settings();
  const view = await proposeFee();
  const res = await confirm(view.id);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ receipt: { version: 2, changed: ['deliveryMinCents', 'deliveryFeeCents'] } });
  const after = await settings();
  expect(after.deliveryMinCents).toBe(2000);
  expect(after.deliveryFeeCents).toBe(350);
  expect(after.pickupMinCents).toBe(before.pickupMinCents);
  expect(after).toEqual({ ...before, deliveryMinCents: 2000, deliveryFeeCents: 350, version: 2 });
  expect((await proposalRow(view.id))?.status).toBe('applied');
});

test('stored payload is exact cents', async () => {
  const view = await proposeFee();
  const payload = proposalPayloadSchema.parse((await proposalRow(view.id))?.payload);
  expect(payload).toEqual({
    kind: 'settings_patch',
    patch: { deliveryMinCents: 2000, deliveryFeeCents: 350 },
    before: { deliveryMinCents: 1500, deliveryFeeCents: 250 },
  });
});

test('preview renders from stored data', async () => {
  const view = await proposeFee();
  // Live settings drift after proposing; the preview must still show what was proposed against.
  await db.update(restaurantSettings).set({ deliveryFeeCents: 999 }).where(eq(restaurantSettings.restaurantId, h.restaurantId));
  const res = await call(app, h.token, 'GET', `/proposals/${view.id}`);
  expect(res.status).toBe(200);
  const fetched = proposalViewSchema.parse(res.body);
  expect(fetched).toEqual(view);
  if (fetched.preview.kind !== 'settings_patch') throw new Error('expected settings preview');
  const displays = fetched.preview.changes.map((c) => c.display);
  expect(displays.some((d) => d.includes('€3.50'))).toBe(true);
  expect(fetched.preview.changes).toEqual([
    { field: 'deliveryMinCents', before: 1500, after: 2000, display: 'Delivery minimum: €15.00 → €20.00' },
    { field: 'deliveryFeeCents', before: 250, after: 350, display: 'Delivery fee: €2.50 → €3.50' },
  ]);
});

test('confirm twice returns the same receipt once', async () => {
  const view = await proposeFee();
  const first = await confirm(view.id);
  const second = await confirm(view.id);
  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect(second.body).toEqual(first.body);
  expect((await settings()).version).toBe(2);
});

test('concurrent confirms make one mutation', async () => {
  const settingsView = await proposeFee();
  const orderId = h.orders.pending;
  const orderView = await proposeOrderAction(db, ctx, clock.now, { orderId, action: 'accept' });
  const c1 = testDb();
  const c2 = testDb();
  try {
    const a = createApp({ db: c1.db, clock: clock.now });
    const b = createApp({ db: c2.db, clock: clock.now });
    for (const id of [settingsView.id, orderView.id]) {
      const [r1, r2] = await Promise.all([
        call(a, h.token, 'POST', `/proposals/${id}/confirm`),
        call(b, h.token, 'POST', `/proposals/${id}/confirm`),
      ]);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r1.body).toEqual(r2.body);
    }
  } finally {
    await Promise.all([c1.close(), c2.close()]);
  }
  expect((await settings()).version).toBe(2);
  expect(await proposalEvents(orderId, orderView.id)).toHaveLength(1);
  expect(await getOrder(db, ctx, orderId)).toMatchObject({ status: 'accepted', version: 2 });
});

test('forged body is ignored', async () => {
  const before = await settings();
  const view = await proposeFee();
  const res = await confirm(view.id, h.token, { patch: { pickupMinCents: 5000, deliveryFeeCents: 1 }, approved: true, expectedVersion: 1 });
  expect(res.status).toBe(200);
  expect(await settings()).toEqual({ ...before, deliveryMinCents: 2000, deliveryFeeCents: 350, version: 2 });
});

test('foreign token cannot read or confirm', async () => {
  const view = await proposeFee();
  const read = await call(app, SEED.sakura.token, 'GET', `/proposals/${view.id}`);
  expect(read.status).toBe(404);
  expect(err(read.body).code).toBe('NOT_FOUND');
  const res = await confirm(view.id, SEED.sakura.token);
  expect(res.status).toBe(404);
  expect(err(res.body).code).toBe('NOT_FOUND');
  // Foreign and absent look the same.
  const absent = await confirm('00000000-0000-4000-8000-000000000000');
  expect(absent.status).toBe(404);
  expect(err(absent.body)).toEqual(err(res.body));
  expect((await proposalRow(view.id))?.status).toBe('pending');
  expect((await settings()).version).toBe(1);
});

test('stale proposal conflicts and is recorded', async () => {
  const view = await proposeFee();
  const patched = await call(app, h.token, 'PATCH', '/settings', { expectedVersion: 1, patch: { prepMinutes: 35 } });
  expect(patched.status).toBe(200);
  const res = await confirm(view.id);
  expect(res.status).toBe(409);
  expect(err(res.body).code).toBe('PROPOSAL_CONFLICT');
  const row = await proposalRow(view.id);
  expect(row?.status).toBe('conflicted');
  expect(row?.resolvedAt?.toISOString()).toBe(new Date(OPEN_INSTANT).toISOString());
  expect(await settings()).toMatchObject({ prepMinutes: 35, deliveryMinCents: 1500, deliveryFeeCents: 250, version: 2 });
  // Conflicted is final.
  expect((await confirm(view.id)).status).toBe(409);
});

test('expired proposal', async () => {
  const view = await proposeFee();
  clock.set(new Date(Date.parse(OPEN_INSTANT) + 11 * 60_000).toISOString());
  const res = await confirm(view.id);
  expect(res.status).toBe(410);
  expect(err(res.body).code).toBe('PROPOSAL_EXPIRED');
  expect((await proposalRow(view.id))?.status).toBe('expired');
  expect((await settings()).version).toBe(1);
  // Expired is final even if the clock goes back.
  clock.set(OPEN_INSTANT);
  expect((await confirm(view.id)).status).toBe(410);
});

test('order action proposal cancels with proposal id on event', async () => {
  const orderId = h.orders.pending;
  const view = await proposeOrderAction(db, ctx, clock.now, { orderId, action: 'cancel' });
  expect(view.preview).toEqual({ kind: 'order_action', orderId, action: 'cancel', fromStatus: 'pending', toStatus: 'cancelled' });
  expect((await getOrder(db, ctx, orderId)).status).toBe('pending');
  const res = await confirm(view.id);
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ receipt: { orderId, fromStatus: 'pending', toStatus: 'cancelled', version: 2 } });
  expect(await proposalEvents(orderId, view.id)).toEqual([{ actor: 'operator', proposalId: view.id, toStatus: 'cancelled' }]);
});

test('no-op proposal rejected', async () => {
  await expect(proposeSettingsChange(db, ctx, clock.now, { deliveryMinCents: 1500, timezone: 'europe/amsterdam' })).rejects.toMatchObject({
    code: 'VALIDATION_FAILED',
  });
  await expect(proposeSettingsChange(db, ctx, clock.now, { prepMinutes: 9999 })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  expect(await proposalCount()).toBe(0);
});

test('invalid transition rejected at propose time', async () => {
  await expect(proposeOrderAction(db, ctx, clock.now, { orderId: h.orders.completed, action: 'cancel' })).rejects.toMatchObject({
    code: 'INVALID_TRANSITION',
    details: { status: 'completed', allowedActions: [] },
  });
  await expect(proposeOrderAction(db, ctx, clock.now, { orderId: SEED.sakura.orders.pending, action: 'cancel' })).rejects.toMatchObject({
    code: 'NOT_FOUND',
  });
  expect(await proposalCount()).toBe(0);
});
