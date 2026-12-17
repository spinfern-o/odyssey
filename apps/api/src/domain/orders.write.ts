import { and, eq, sql } from 'drizzle-orm';
import { inTx } from '../db/client';
import type { Executor } from '../db/client';
import { orderEvents, orders } from '../db/schema';
import type { EventActor, OrderAction } from '../db/schema';
import type { Clock } from './clock';
import { DomainError } from './errors';
import { allowedActions, nextStatus } from './lifecycle';
import { getOrder } from './orders.read';
import type { OrderActionReceipt } from './schemas';
import type { TenantContext } from './tenant';

export interface OrderActionInput {
  orderId: string;
  action: OrderAction;
  expectedVersion: number;
  actor: EventActor;
  proposalId?: string;
}

/**
 * Version-checked transition. The status change and its event commit together. Runs in the caller's
 * transaction when given one, so a proposal confirm can wrap it in a savepoint.
 */
export function actOnOrder(
  exec: Executor,
  ctx: TenantContext,
  clock: Clock,
  input: OrderActionInput,
): Promise<OrderActionReceipt> {
  return inTx(exec, async (tx) => {
    const atVersion = and(
      eq(orders.restaurantId, ctx.restaurantId),
      eq(orders.id, input.orderId),
      eq(orders.version, input.expectedVersion),
    );
    // Postgres 17 has no RETURNING OLD, so read the from-status first; the UPDATE pins it with the version.
    const [seen] = await tx.select({ status: orders.status }).from(orders).where(atVersion);
    const toStatus = seen ? nextStatus(seen.status, input.action) : null;
    if (!seen || !toStatus) return conflict(tx, ctx, input);

    const [row] = await tx
      .update(orders)
      .set({ status: toStatus, version: sql`${orders.version} + 1` })
      .where(and(atVersion, eq(orders.status, seen.status)))
      .returning({ id: orders.id, version: orders.version });
    if (!row) return conflict(tx, ctx, input);

    const [event] = await tx
      .insert(orderEvents)
      .values({
        restaurantId: ctx.restaurantId,
        orderId: row.id,
        fromStatus: seen.status,
        toStatus,
        actor: input.actor,
        proposalId: input.proposalId ?? null,
        at: clock(),
      })
      .returning({ id: orderEvents.id });
    if (!event) throw new DomainError('INTERNAL', 'Order event insert returned no row');
    return { orderId: row.id, fromStatus: seen.status, toStatus, version: row.version, eventId: event.id };
  });
}

/** Explains why the conditional write matched nothing: missing, stale, or not allowed from this status. */
async function conflict(exec: Executor, ctx: TenantContext, input: OrderActionInput): Promise<never> {
  const current = await getOrder(exec, ctx, input.orderId);
  if (current.version !== input.expectedVersion) {
    throw new DomainError('STALE_VERSION', 'Order changed since it was last read', {
      currentVersion: current.version,
      current,
    });
  }
  throw new DomainError('INVALID_TRANSITION', `Cannot ${input.action} an order that is ${current.status}`, {
    status: current.status,
    allowedActions: allowedActions(current.status),
  });
}
