import { and, asc, desc, eq } from 'drizzle-orm';
import type { Executor } from '../db/client';
import { orderEvents, orderLines, orders } from '../db/schema';
import { DomainError } from './errors';
import { allowedActions } from './lifecycle';
import type { OrderDetail, OrderFilter, OrderSummary } from './schemas';
import type { TenantContext } from './tenant';

const summaryColumns = {
  id: orders.id,
  status: orders.status,
  mode: orders.mode,
  customerId: orders.customerId,
  version: orders.version,
  subtotalCents: orders.subtotalCents,
  feeCents: orders.feeCents,
  totalCents: orders.totalCents,
  fulfillmentAt: orders.fulfillmentAt,
  createdAt: orders.createdAt,
};

function toSummary(row: { fulfillmentAt: Date; createdAt: Date } & Omit<OrderSummary, 'fulfillmentAt' | 'createdAt'>): OrderSummary {
  return { ...row, fulfillmentAt: row.fulfillmentAt.toISOString(), createdAt: row.createdAt.toISOString() };
}

/** Tenant-scoped: another restaurant's order is NOT_FOUND, same as a missing one. */
export async function getOrder(db: Executor, ctx: TenantContext, orderId: string): Promise<OrderDetail> {
  const [row] = await db
    .select(summaryColumns)
    .from(orders)
    .where(and(eq(orders.restaurantId, ctx.restaurantId), eq(orders.id, orderId)));
  if (!row) throw new DomainError('NOT_FOUND', 'Order not found');

  const lines = await db
    .select({
      menuItemId: orderLines.menuItemId,
      itemName: orderLines.itemName,
      unitPriceCents: orderLines.unitPriceCents,
      quantity: orderLines.quantity,
      lineTotalCents: orderLines.lineTotalCents,
    })
    .from(orderLines)
    .where(and(eq(orderLines.restaurantId, ctx.restaurantId), eq(orderLines.orderId, orderId)))
    .orderBy(asc(orderLines.lineNo));

  const events = await db
    .select({
      fromStatus: orderEvents.fromStatus,
      toStatus: orderEvents.toStatus,
      actor: orderEvents.actor,
      proposalId: orderEvents.proposalId,
      at: orderEvents.at,
    })
    .from(orderEvents)
    .where(and(eq(orderEvents.restaurantId, ctx.restaurantId), eq(orderEvents.orderId, orderId)))
    .orderBy(asc(orderEvents.at), asc(orderEvents.id));

  return { ...toSummary(row), lines, allowedActions: allowedActions(row.status), events: events.map((e) => ({ ...e, at: e.at.toISOString() })) };
}

export async function listOrders(db: Executor, ctx: TenantContext, filter: OrderFilter): Promise<OrderSummary[]> {
  const rows = await db
    .select(summaryColumns)
    .from(orders)
    .where(
      and(
        eq(orders.restaurantId, ctx.restaurantId),
        filter.status === undefined ? undefined : eq(orders.status, filter.status),
      ),
    )
    .orderBy(desc(orders.createdAt), asc(orders.id));
  return rows.map(toSummary);
}
