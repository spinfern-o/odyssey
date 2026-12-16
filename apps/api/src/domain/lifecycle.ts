import { orderAction } from '../db/schema';
import type { OrderAction, OrderStatus } from '../db/schema';

// Pure: no DB access and no write paths, so the agent may import it.

export const TRANSITIONS: Record<OrderStatus, Partial<Record<OrderAction, OrderStatus>>> = {
  pending: { accept: 'accepted', reject: 'rejected', cancel: 'cancelled' },
  accepted: { complete: 'completed', cancel: 'cancelled' },
  completed: {},
  cancelled: {},
  rejected: {},
};

export function allowedActions(status: OrderStatus): OrderAction[] {
  return orderAction.enumValues.filter((a) => TRANSITIONS[status][a] !== undefined);
}

export function nextStatus(status: OrderStatus, action: OrderAction): OrderStatus | null {
  return TRANSITIONS[status][action] ?? null;
}

