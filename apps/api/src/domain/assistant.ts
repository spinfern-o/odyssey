import type { Db } from '../db/client';
import type { Clock } from './clock';
import { evaluate, fulfillmentAt } from './eligibility';
import { getCustomer, listMenu } from './catalog';
import { loadCart } from './cart.read';
import { isOpenAt } from './hours';
import { allowedActions } from './lifecycle';
import { getOrder, listOrders } from './orders.read';
import { getProposal, proposeOrderAction, proposeSettingsChange } from './propose';
import type { DiagnoseInput, OrderFilter, ProposeOrderAction, SettingsPatch } from './schemas';
import { getSettings } from './settings.read';
import type { TenantContext } from './tenant';

// The single module the agent may import. It binds one tenant and exposes reads and proposals only:
// no write, submit, quote or confirm function is reachable from here. Free text that customers or
// operators typed (customer name and notes, item descriptions) is returned only under `untrusted`.

export type { Clock, Db, TenantContext };
export interface AssistantDeps {
  db: Db;
  ctx: TenantContext;
  clock: Clock;
}

export function assistantFor({ db, ctx, clock }: AssistantDeps) {
  return {
    /** Real settings, hours and menu through the same evaluate() that quotes and submit use. */
    diagnose: async (input: DiagnoseInput) => {
      const now = clock();
      const settings = await getSettings(db, ctx);
      const cart = await loadCart(db, ctx, input.items ?? []);
      const menu = await listMenu(db, ctx);
      return {
        reasons: evaluate({ settings, mode: input.mode, now, cart }),
        now: now.toISOString(),
        openNow: isOpenAt(settings.hours, settings.timezone, now),
        fulfillmentAt: fulfillmentAt(settings, now).toISOString(),
        settings,
        menu: menu.map(({ description, ...item }) => ({ ...item, untrusted: { description } })),
      };
    },

    listOrders: (filter: OrderFilter) => listOrders(db, ctx, filter),

    inspectOrder: async (orderId: string) => {
      const order = await getOrder(db, ctx, orderId);
      const { id, name, notes } = await getCustomer(db, ctx, order.customerId);
      return { order, allowedActions: allowedActions(order.status), customer: { id, untrusted: { name, notes } } };
    },

    proposeSettingsChange: (patch: SettingsPatch) => proposeSettingsChange(db, ctx, clock, patch),
    proposeOrderAction: (input: ProposeOrderAction) => proposeOrderAction(db, ctx, clock, input),
    getProposal: (id: string) => getProposal(db, ctx, clock, id),
  };
}
