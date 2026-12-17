import { and, count, eq } from 'drizzle-orm';
import { afterAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../src/app';
import { orderEvents, proposals, restaurantSettings } from '../src/db/schema';
import { SEED } from '../src/db/seed';
import { errorEnvelopeSchema } from '../src/domain/errors';
import { getOrder } from '../src/domain/orders.read';
import { PROPOSAL_TTL_MS, proposeOrderAction, proposeSettingsChange } from '../src/domain/propose';
import { MAX_CENTS, proposalPayloadSchema, proposalViewSchema } from '../src/domain/schemas';
import type { ProposalView } from '../src/domain/schemas';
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
  expect(view.expiresAt).toBe(new Date(Date.parse(OPEN_INSTANT) + PROPOSAL_TTL_MS).toISOString());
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
    const a = createApp({ db: c1.db, clock: clock.now, models: noModels() });
    const b = createApp({ db: c2.db, clock: clock.now, models: noModels() });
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

test('a proposal confirmed exactly at PROPOSAL_TTL_MS is already expired', async () => {
  const view = await proposeFee();
  clock.set(at(PROPOSAL_TTL_MS).toISOString());
  const res = await confirm(view.id);
  expect(res.status).toBe(410);
  expect(err(res.body).code).toBe('PROPOSAL_EXPIRED');
  expect((await settings()).version).toBe(1);
});

test('expired proposal', async () => {
  const view = await proposeFee();
  clock.set(pastExpiry().toISOString());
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

test('confirming a cancel twice returns identical bodies, one event and one version bump', async () => {
  const orderId = h.orders.pending;
  const view = await proposeOrderAction(db, ctx, clock.now, { orderId, action: 'cancel' });
  const first = await confirm(view.id);
  const second = await confirm(view.id);
  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect(second.body).toEqual(first.body);
  expect(await proposalEvents(orderId, view.id)).toHaveLength(1);
  expect((await getOrder(db, ctx, orderId)).version).toBe(2);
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

const displaysOf = (view: ProposalView) => (view.preview.kind === 'settings_patch' ? view.preview.changes.map((c) => c.display) : []);
const at = (ms: number) => new Date(Date.parse(OPEN_INSTANT) + ms);
const pastExpiry = () => at(PROPOSAL_TTL_MS + 60_000);
async function rawProposal(
  kind: 'settings_patch' | 'order_action',
  payload: unknown,
  targetOrderId: string | null = null,
  extra: { status?: 'applied'; outcome?: unknown } = {},
): Promise<string> {
  const [row] = await db
    .insert(proposals)
    .values({ restaurantId: h.restaurantId, kind, targetOrderId, payload, observedVersion: 1, createdAt: at(0), expiresAt: at(PROPOSAL_TTL_MS), ...extra })
    .returning({ id: proposals.id });
  if (!row) throw new Error('insert failed');
  return row.id;
}
const targets = async () => ({
  settings: await settings(),
  pending: await getOrder(db, ctx, h.orders.pending),
  accepted: await getOrder(db, ctx, h.orders.accepted),
});
/** 409 PROPOSAL_CONFLICT, the row persisted as conflicted, and settings and orders keep state and version. */
async function expectConflictedUntouched(id: string): Promise<void> {
  const before = await targets();
  const res = await confirm(id);
  expect(res.status).toBe(409);
  expect(err(res.body).code).toBe('PROPOSAL_CONFLICT');
  const row = await proposalRow(id);
  expect(row?.status).toBe('conflicted');
  expect(row?.resolvedAt?.toISOString()).toBe(new Date(OPEN_INSTANT).toISOString());
  expect(await targets()).toEqual(before);
}
const cancelPending = { kind: 'order_action', orderId: h.orders.pending, action: 'cancel', fromStatus: 'pending', toStatus: 'cancelled' } as const;

test('euro formatting is exact', async () => {
  const view = await proposeSettingsChange(db, ctx, clock.now, { deliveryFeeCents: 0, deliveryMinCents: 5, pickupMinCents: MAX_CENTS });
  expect(displaysOf(view)).toEqual([
    'Pickup minimum: €0.00 → €1000.00',
    'Delivery minimum: €15.00 → €0.05',
    'Delivery fee: €2.50 → €0.00',
  ]);
});

test('closing every day is stated explicitly', async () => {
  const view = await proposeSettingsChange(db, ctx, clock.now, { hours: [] });
  expect(displaysOf(view)).toHaveLength(1);
  expect(displaysOf(view)[0]).toMatch(/closed every day/i);
});

test('hours preview lists only the changed days', async () => {
  const { hours } = await settings();
  const view = await proposeSettingsChange(db, ctx, clock.now, {
    hours: hours.map((w) => (w.weekday === 5 ? { ...w, opensMin: 18 * 60 } : w)),
  });
  const [line] = displaysOf(view);
  expect(line).toBe('Opening hours: Fri 17:00–02:00 → 18:00–02:00');
  expect(line).not.toMatch(/Mon|Tue|Wed|Thu|Sat|Sun/);
});

test('hours preview shows closed days and 24:00', async () => {
  const { hours } = await settings();
  const view = await proposeSettingsChange(db, ctx, clock.now, {
    hours: hours.filter((w) => w.weekday !== 1).map((w) => (w.weekday === 2 ? { ...w, closesMin: 1440 } : w)),
  });
  expect(displaysOf(view)).toEqual(['Opening hours: Mon 11:00–22:00 → closed; Tue 11:00–22:00 → 11:00–24:00']);
});

test('payload whose before and patch fields differ is never applied', async () => {
  const payload = { kind: 'settings_patch', patch: { deliveryFeeCents: 1 }, before: {} };
  expect(proposalPayloadSchema.safeParse(payload).success).toBe(false);
  await expectConflictedUntouched(await rawProposal('settings_patch', payload));
});

test('payload whose toStatus does not follow from the action is never applied', async () => {
  const payload = { ...cancelPending, toStatus: 'completed' };
  expect(proposalPayloadSchema.safeParse(payload).success).toBe(false);
  await expectConflictedUntouched(await rawProposal('order_action', payload, h.orders.pending));
});

test('settings payload on an order_action row is never applied', async () => {
  const payload = { kind: 'settings_patch', patch: { deliveryFeeCents: 1 }, before: { deliveryFeeCents: 250 } };
  await expectConflictedUntouched(await rawProposal('order_action', payload, h.orders.pending));
});

test('order action whose row targets another order is never applied', async () => {
  await expectConflictedUntouched(await rawProposal('order_action', cancelPending, h.orders.accepted));
});

test('corrupt settings payload conflicts instead of failing', async () => {
  const id = await rawProposal('settings_patch', { kind: 'settings_patch', patch: { deliveryFeeCents: MAX_CENTS + 1 }, before: { deliveryFeeCents: 250 } });
  const read = await call(app, h.token, 'GET', `/proposals/${id}`);
  expect(read.status).toBe(409);
  expect(err(read.body).code).toBe('PROPOSAL_CONFLICT');
  await expectConflictedUntouched(id);
});

test('corrupt order_action payload conflicts instead of failing', async () => {
  const id = await rawProposal('order_action', { ...cancelPending, action: 'refund' }, h.orders.pending);
  expect((await call(app, h.token, 'GET', `/proposals/${id}`)).status).toBe(409);
  await expectConflictedUntouched(id);
});

test('order action recorded against a different live status is never applied', async () => {
  // Self-consistent (accepted --cancel--> cancelled) at the order's version, but the order is pending.
  const id = await rawProposal('order_action', { ...cancelPending, fromStatus: 'accepted' }, h.orders.pending);
  await expectConflictedUntouched(id);
});

test('replaying an applied proposal with an unreadable outcome is a conflict, not a crash', async () => {
  const id = await rawProposal('settings_patch', { kind: 'settings_patch', patch: { deliveryFeeCents: 1 }, before: { deliveryFeeCents: 250 } }, null, {
    status: 'applied',
    outcome: { version: 'two' },
  });
  const before = await targets();
  const res = await confirm(id);
  expect(res.status).toBe(409);
  expect(err(res.body).code).toBe('PROPOSAL_CONFLICT');
  // It was applied once; the record stays applied and nothing is applied again.
  expect((await proposalRow(id))?.status).toBe('applied');
  expect(await targets()).toEqual(before);
});

test('read reports expired past expiresAt without writing', async () => {
  const view = await proposeFee();
  clock.set(pastExpiry().toISOString());
  const res = await call(app, h.token, 'GET', `/proposals/${view.id}`);
  expect(res.status).toBe(200);
  expect(proposalViewSchema.parse(res.body).status).toBe('expired');
  expect((await proposalRow(view.id))?.status).toBe('pending');
});
