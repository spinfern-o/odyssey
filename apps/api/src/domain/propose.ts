import { and, eq } from 'drizzle-orm';
import type { Executor } from '../db/client';
import { proposals } from '../db/schema';
import { isExpired } from './clock';
import type { Clock } from './clock';
import { DomainError } from './errors';
import { WEEKDAY_NAMES } from './hours';
import { allowedActions, nextStatus } from './lifecycle';
import { getOrder } from './orders.read';
import { proposalPayloadSchema, proposeOrderActionSchema, settingsFieldSchema, settingsPatchSchema } from './schemas';
import type { DayWindow, ProposalPayload, ProposalPreview, ProposalView, ProposeOrderAction, SettingsField, SettingsPatch, SettingsWritable } from './schemas';
import { diffSettingsPatch, mergeSettings } from './settings.merge';
import { getSettings } from './settings.read';
import type { TenantContext } from './tenant';

// Propose only records a pending change; it never writes settings or orders. Confirmation lives in confirm.ts.

export const PROPOSAL_TTL_MS = 10 * 60_000;

const LABELS: Record<SettingsField, string> = {
  acceptingOrders: 'Accepting orders',
  pickupEnabled: 'Pickup',
  deliveryEnabled: 'Delivery',
  timezone: 'Timezone',
  prepMinutes: 'Prep time (minutes)',
  pickupMinCents: 'Pickup minimum',
  deliveryMinCents: 'Delivery minimum',
  deliveryFeeCents: 'Delivery fee',
  autoAccept: 'Auto-accept',
  hours: 'Opening hours',
};
const MONEY: ReadonlySet<SettingsField> = new Set(settingsFieldSchema.options.filter((f) => f.endsWith('Cents')));

/** Integer arithmetic, no locale: 350 -> "€3.50". */
// Mirrored in apps/web/src/format.ts (euros, HH:MM); keep in step.
const euros = (cents: number) => `€${String(Math.trunc(cents / 100))}.${String(cents % 100).padStart(2, '0')}`;

type SettingValue = SettingsWritable[SettingsField];

const MONDAY_FIRST = WEEKDAY_NAMES.map((name, day) => ({ name, day })).sort((a, b) => ((a.day + 6) % 7) - ((b.day + 6) % 7));
const hhmm = (min: number) => `${String(Math.trunc(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Per weekday, Monday first: only the days whose window changes, closed spelled out, 1440 as 24:00. */
function hoursDisplay(before: readonly DayWindow[], after: readonly DayWindow[]): string {
  if (after.length === 0) return `${LABELS.hours}: closed every day`;
  const show = (ws: readonly DayWindow[], day: number) => {
    const w = ws.find((x) => x.weekday === day);
    return w ? `${hhmm(w.opensMin)}–${hhmm(w.closesMin)}` : 'closed';
  };
  const changed = MONDAY_FIRST.flatMap(({ name, day }) => {
    const was = show(before, day);
    const next = show(after, day);
    return was === next ? [] : [`${name} ${was} → ${next}`];
  });
  return `${LABELS.hours}: ${changed.join('; ')}`;
}

function display(field: SettingsField, before: SettingValue, after: SettingValue): string {
  const show = (v: string | number | boolean): string => {
    if (typeof v === 'boolean') return v ? 'on' : 'off';
    if (typeof v === 'number') return MONEY.has(field) ? euros(v) : String(v);
    return v;
  };
  if (Array.isArray(before) && Array.isArray(after)) return hoursDisplay(before, after);
  if (Array.isArray(before) || Array.isArray(after)) throw new DomainError('INTERNAL', 'Only hours hold a list');
  return `${LABELS[field]}: ${show(before)} → ${show(after)}`;
}

/** Built only from the stored payload, so it shows what will be applied regardless of later changes. */
function preview(payload: ProposalPayload): ProposalPreview {
  if (payload.kind === 'order_action') return payload;
  const changes = settingsFieldSchema.options.flatMap((field) => {
    const after = payload.patch[field];
    const before = payload.before[field];
    if (after === undefined) return [];
    if (before === undefined) throw new DomainError('INTERNAL', 'Proposal payload has no before value');
    return [{ field, before, after, display: display(field, before, after) }];
  });
  return { kind: payload.kind, changes };
}

const viewColumns = {
  id: proposals.id,
  kind: proposals.kind,
  targetOrderId: proposals.targetOrderId,
  status: proposals.status,
  expiresAt: proposals.expiresAt,
  payload: proposals.payload,
};

/**
 * The one decoder for stored proposals, used by reads and by confirm: the payload must parse and agree
 * with the row's kind and target. null means the row cannot be trusted to drive a preview or a write.
 */
type ProposalRow = typeof proposals.$inferSelect;

export function decodeStoredProposal(row: Pick<ProposalRow, 'kind' | 'targetOrderId' | 'payload'>): ProposalPayload | null {
  const parsed = proposalPayloadSchema.safeParse(row.payload);
  if (!parsed.success || parsed.data.kind !== row.kind) return null;
  const target = parsed.data.kind === 'order_action' ? parsed.data.orderId : null;
  return target === row.targetOrderId ? parsed.data : null;
}

type ViewRow = Pick<ProposalRow, keyof typeof viewColumns>;

function toView(row: ViewRow, now: Date): ProposalView {
  const payload = decodeStoredProposal(row);
  if (!payload) throw new DomainError('PROPOSAL_CONFLICT', 'This proposal is inconsistent and cannot be applied; ask again');
  // Derived, not written: confirm persists 'expired' when it is attempted.
  const status = row.status === 'pending' && isExpired(row.expiresAt, now) ? 'expired' : row.status;
  return { id: row.id, kind: payload.kind, status, expiresAt: row.expiresAt.toISOString(), preview: preview(payload) };
}

async function insertProposal(
  db: Executor,
  ctx: TenantContext,
  clock: Clock,
  input: { payload: ProposalPayload; observedVersion: number; targetOrderId: string | null },
): Promise<ProposalView> {
  const now = clock();
  const [row] = await db
    .insert(proposals)
    .values({
      restaurantId: ctx.restaurantId,
      kind: input.payload.kind,
      targetOrderId: input.targetOrderId,
      payload: input.payload,
      observedVersion: input.observedVersion,
      createdAt: now,
      expiresAt: new Date(now.getTime() + PROPOSAL_TTL_MS),
    })
    .returning(viewColumns);
  if (!row) throw new DomainError('INTERNAL', 'Proposal insert returned no row');
  return toView(row, now);
}

/** Stores only the fields that differ from current settings, against the current version. */
export async function proposeSettingsChange(
  db: Executor,
  ctx: TenantContext,
  clock: Clock,
  patch: SettingsPatch,
): Promise<ProposalView> {
  const parsed = settingsPatchSchema.safeParse(patch);
  if (!parsed.success) throw new DomainError('VALIDATION_FAILED', 'Settings patch is invalid', parsed.error.issues);
  const current = await getSettings(db, ctx);
  mergeSettings(current, parsed.data);
  const diff = diffSettingsPatch(current, parsed.data);
  const fields = settingsFieldSchema.options.filter((f) => diff[f] !== undefined);
  if (fields.length === 0) throw new DomainError('VALIDATION_FAILED', 'No change: every field already has that value');
  const payload = proposalPayloadSchema.parse({
    kind: 'settings_patch',
    patch: diff,
    before: Object.fromEntries(fields.map((f) => [f, current[f]])),
  });
  return insertProposal(db, ctx, clock, { payload, observedVersion: current.version, targetOrderId: null });
}

/** Stores the action against the order's current version; refuses one the order's status does not allow. */
export async function proposeOrderAction(
  db: Executor,
  ctx: TenantContext,
  clock: Clock,
  input: ProposeOrderAction,
): Promise<ProposalView> {
  const parsed = proposeOrderActionSchema.safeParse(input);
  if (!parsed.success) throw new DomainError('VALIDATION_FAILED', 'Order action is invalid', parsed.error.issues);
  const { orderId, action } = parsed.data;
  const order = await getOrder(db, ctx, orderId);
  const toStatus = nextStatus(order.status, action);
  if (!toStatus) {
    throw new DomainError('INVALID_TRANSITION', `Cannot ${action} an order that is ${order.status}`, {
      status: order.status,
      allowedActions: allowedActions(order.status),
    });
  }
  const payload: ProposalPayload = { kind: 'order_action', orderId, action, fromStatus: order.status, toStatus };
  return insertProposal(db, ctx, clock, { payload, observedVersion: order.version, targetOrderId: orderId });
}

/** Tenant-scoped: another restaurant's proposal is NOT_FOUND, same as a missing one. */
export async function getProposal(db: Executor, ctx: TenantContext, clock: Clock, id: string): Promise<ProposalView> {
  const [row] = await db
    .select(viewColumns)
    .from(proposals)
    .where(and(eq(proposals.restaurantId, ctx.restaurantId), eq(proposals.id, id)));
  if (!row) throw new DomainError('NOT_FOUND', 'Proposal not found');
  return toView(row, clock());
}
