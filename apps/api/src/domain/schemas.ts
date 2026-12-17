import { createInsertSchema, createSelectSchema } from 'drizzle-zod';
import { z } from 'zod';
import { MAX_LINES } from '../lib/cart-limits';
import {
  customers,
  idempotencyKeys,
  menuItems,
  openingHours,
  orderEvents,
  orderAction,
  orderLines,
  orders,
  proposals,
  quoteLines,
  quotes,
  restaurants,
  restaurantSettings,
} from '../db/schema';
import { nextStatus } from './lifecycle';

// Public projections and commands, all derived from db/schema.ts. No parallel shapes.

// Money inputs are capped so MAX_LINES lines x MAX_QUANTITY x max price + max fee stays inside int32 totals.
export const MAX_CENTS = 100_000;
const cappedCents = (s: z.ZodInt) => s.min(0).max(MAX_CENTS);
// Postgres text cannot hold NUL; reject it as a validation error instead of a 500.
const noNul = (s: z.ZodString) => s.refine((v) => !v.includes('\u0000'), { error: 'NUL bytes are not allowed' });

function isIanaTimezone(tz: string): boolean {
  // Intl accepts fixed offsets like +01:00; they ignore DST, so only named zones are allowed.
  if (/^[+-]/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The canonical spelling of a valid zone ('europe/london' -> 'Europe/London'). */
export function canonicalTimezone(tz: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
}

export const restaurantSchema = createSelectSchema(restaurants).pick({ id: true, name: true });

/** One opening window. 0 = Sunday. closesMin <= opensMin means it crosses midnight. */
export const dayWindowSchema = createSelectSchema(openingHours, {
  weekday: (s) => s.min(0).max(6),
  opensMin: (s) => s.min(0).max(1439),
  closesMin: (s) => s.min(1).max(1440),
})
  .pick({ weekday: true, opensMin: true, closesMin: true })
  .strict()
  .refine((w) => w.opensMin !== w.closesMin, { error: 'opensMin must differ from closesMin', path: ['closesMin'] });

export const hoursSchema = z
  .array(dayWindowSchema)
  .max(7)
  .refine((ws) => new Set(ws.map((w) => w.weekday)).size === ws.length, { error: 'weekday must be unique' });

const settingsRow = createSelectSchema(restaurantSettings, {
  timezone: (s) => s.refine(isIanaTimezone, { error: 'Invalid IANA timezone' }),
  prepMinutes: (s) => s.min(0).max(240),
  pickupMinCents: cappedCents,
  deliveryMinCents: cappedCents,
  deliveryFeeCents: cappedCents,
});

const writableSettingFields = {
  acceptingOrders: true,
  pickupEnabled: true,
  deliveryEnabled: true,
  timezone: true,
  prepMinutes: true,
  pickupMinCents: true,
  deliveryMinCents: true,
  deliveryFeeCents: true,
  autoAccept: true,
} as const;

/** The ten operator settings (nine columns plus the week of hours), without version. */
export const settingsWritableSchema = settingsRow
  .pick(writableSettingFields)
  .extend({ hours: hoursSchema })
  .strict();

export const settingsSchema = settingsRow
  .pick({ ...writableSettingFields, version: true })
  .extend({ hours: hoursSchema })
  .strict();

/** A strict, non-empty partial of the writable settings. hours, when present, replaces the whole week. */
export const settingsPatchSchema = settingsWritableSchema
  .partial()
  .strict()
  .refine((p) => Object.values(p).some((v) => v !== undefined), { error: 'patch must change at least one setting' });

export const settingsReceiptSchema = z.object({
  version: settingsRow.shape.version,
  changed: z.array(settingsWritableSchema.keyof()),
});

export const menuItemSchema = createSelectSchema(menuItems).pick({
  id: true,
  name: true,
  description: true,
  priceCents: true,
  available: true,
  version: true,
});

export const menuItemPatchSchema = createInsertSchema(menuItems, { priceCents: cappedCents })
  .pick({ priceCents: true, available: true })
  .partial()
  .strict()
  .refine((p) => p.priceCents !== undefined || p.available !== undefined, { error: 'patch must change at least one field' });

/** Public customer projection. Phone is deliberately absent. */
export const customerSchema = createSelectSchema(customers).pick({ id: true, name: true, notes: true });

export const createCustomerSchema = createInsertSchema(customers, {
  name: (s) => noNul(s.trim().min(1).max(200)),
  phone: (s) => noNul(s.trim().min(1).max(40)),
  notes: (s) => noNul(s.max(2000)),
})
  .pick({ name: true, phone: true, notes: true })
  .strict();

export const cartItemSchema = z.object({ menuItemId: z.uuid(), quantity: z.number() }).strict();

export const quoteInputSchema = createInsertSchema(quotes)
  .pick({ customerId: true, mode: true })
  .extend({
    items: z
      .array(cartItemSchema)
      .min(1)
      .max(MAX_LINES)
      .refine((items) => new Set(items.map((i) => i.menuItemId)).size === items.length, {
        error: 'Each menuItemId may appear once; combine quantities into one line',
      }),
  })
  .strict();

/** What the assistant may diagnose: a mode and, optionally, a cart in the quote's own item shape. */
export const diagnoseInputSchema = quoteInputSchema.pick({ mode: true, items: true }).partial({ items: true }).strict();

const isoInstant = () => z.iso.datetime();
export const quoteViewSchema = createSelectSchema(quotes, { fulfillmentAt: isoInstant, expiresAt: isoInstant })
  .pick({ id: true, mode: true, subtotalCents: true, feeCents: true, totalCents: true, fulfillmentAt: true, expiresAt: true })
  .extend({
    lines: z.array(
      createSelectSchema(quoteLines)
        .pick({ menuItemId: true, quantity: true, unitPriceCents: true })
        .extend({ name: menuItemSchema.shape.name, lineTotalCents: z.number().int() }),
    ),
  });

export const submitOrderSchema = createInsertSchema(orders).pick({ quoteId: true }).strict();

export const idempotencyKeySchema = createInsertSchema(idempotencyKeys, { key: (s) => noNul(s.min(8).max(128)) }).shape.key;

const orderRow = createSelectSchema(orders, { fulfillmentAt: isoInstant, createdAt: isoInstant });

export const orderStatusSchema = orderRow.shape.status;

export const orderActionSchema = createSelectSchema(orderAction);

/** The version the client last saw; a write succeeds only if it is still current. */
const expectedVersionSchema = orderRow.shape.version.min(1);

export const orderActionCommandSchema = z.object({ action: orderActionSchema, expectedVersion: expectedVersionSchema }).strict();
export const settingsPatchCommandSchema = z.object({ expectedVersion: expectedVersionSchema, patch: settingsPatchSchema }).strict();
export const menuItemPatchCommandSchema = z.object({ expectedVersion: expectedVersionSchema, patch: menuItemPatchSchema }).strict();

export const orderActionReceiptSchema = z.object({
  orderId: orderRow.shape.id,
  fromStatus: orderStatusSchema,
  toStatus: orderStatusSchema,
  version: orderRow.shape.version,
  eventId: createSelectSchema(orderEvents).shape.id,
});

export const settingsFieldSchema = settingsWritableSchema.keyof();

const proposalRow = createSelectSchema(proposals, { expiresAt: isoInstant });
export const proposalKindSchema = proposalRow.shape.kind;
export const proposalStatusSchema = proposalRow.shape.status;

const orderActionProposal = z
  .object({
    kind: proposalKindSchema.extract(['order_action']),
    orderId: orderRow.shape.id,
    action: orderActionSchema,
    fromStatus: orderStatusSchema,
    toStatus: orderStatusSchema,
  })
  .strict();

const definedKeys = (o: object) =>
  Object.entries(o)
    .filter(([, v]) => v !== undefined)
    .map(([k]) => k)
    .sort()
    .join(',');

/** What a proposal stores: the exact normalized change plus what the preview needs, so it never reads live data. */
export const proposalPayloadSchema = z.discriminatedUnion('kind', [
  z
    .object({
      kind: proposalKindSchema.extract(['settings_patch']),
      patch: settingsPatchSchema,
      // The current value of each changed field at propose time.
      before: settingsWritableSchema.partial().strict(),
    })
    .strict()
    .refine((p) => definedKeys(p.patch) === definedKeys(p.before), { error: 'before must hold exactly the patched fields', path: ['before'] }),
  orderActionProposal.refine((p) => nextStatus(p.fromStatus, p.action) === p.toStatus, {
    error: 'toStatus must follow from fromStatus and action',
    path: ['toStatus'],
  }),
]);

/** What the assistant may propose for an order. The version is read server-side, never supplied. */
export const proposeOrderActionSchema = z.object({ orderId: orderRow.shape.id, action: orderActionSchema }).strict();

/** What the assistant may inspect: one order by id. */
export const inspectOrderInputSchema = proposeOrderActionSchema.pick({ orderId: true }).strict();

const settingValueSchema = z.union([z.boolean(), z.number().int(), z.string(), z.array(dayWindowSchema)]);

export const proposalPreviewSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: proposalKindSchema.extract(['settings_patch']),
    changes: z.array(z.object({ field: settingsFieldSchema, before: settingValueSchema, after: settingValueSchema, display: z.string() })),
  }),
  orderActionProposal,
]);

export const proposalViewSchema = proposalRow
  .pick({ id: true, kind: true, status: true, expiresAt: true })
  .extend({ preview: proposalPreviewSchema });

/** A proposal's stored outcome is the receipt of the write it applied. */
export const proposalReceiptSchema = z.union([settingsReceiptSchema, orderActionReceiptSchema]);

export const orderFilterSchema = z.object({ status: orderStatusSchema.optional() }).strict();

export const orderSummarySchema = orderRow.pick({
  id: true,
  status: true,
  mode: true,
  customerId: true,
  version: true,
  subtotalCents: true,
  feeCents: true,
  totalCents: true,
  fulfillmentAt: true,
  createdAt: true,
});

export const orderDetailSchema = orderSummarySchema.extend({
  lines: z.array(
    createSelectSchema(orderLines).pick({
      menuItemId: true,
      itemName: true,
      unitPriceCents: true,
      quantity: true,
      lineTotalCents: true,
    }),
  ),
  // Derived from domain/lifecycle in getOrder; clients render these and never keep a transition table.
  allowedActions: z.array(orderActionSchema),
  events: z.array(
    createSelectSchema(orderEvents, { at: isoInstant }).pick({
      fromStatus: true,
      toStatus: true,
      actor: true,
      proposalId: true,
      at: true,
    }),
  ),
});

export type Restaurant = z.infer<typeof restaurantSchema>;
export type DayWindow = z.infer<typeof dayWindowSchema>;
export type Settings = z.infer<typeof settingsSchema>;
export type SettingsWritable = z.infer<typeof settingsWritableSchema>;
export type SettingsPatch = z.infer<typeof settingsPatchSchema>;
export type SettingsReceipt = z.infer<typeof settingsReceiptSchema>;
export type MenuItem = z.infer<typeof menuItemSchema>;
export type MenuItemPatch = z.infer<typeof menuItemPatchSchema>;
export type Customer = z.infer<typeof customerSchema>;
export type CreateCustomer = z.infer<typeof createCustomerSchema>;
export type CartItem = z.infer<typeof cartItemSchema>;
export type QuoteInput = z.infer<typeof quoteInputSchema>;
export type DiagnoseInput = z.infer<typeof diagnoseInputSchema>;
export type QuoteView = z.infer<typeof quoteViewSchema>;
export type SubmitOrder = z.infer<typeof submitOrderSchema>;
export type OrderFilter = z.infer<typeof orderFilterSchema>;
export type OrderSummary = z.infer<typeof orderSummarySchema>;
export type OrderDetail = z.infer<typeof orderDetailSchema>;
export type OrderActionReceipt = z.infer<typeof orderActionReceiptSchema>;
export type SettingsField = z.infer<typeof settingsFieldSchema>;
export type ProposeOrderAction = z.infer<typeof proposeOrderActionSchema>;
export type ProposalPayload = z.infer<typeof proposalPayloadSchema>;
export type ProposalPreview = z.infer<typeof proposalPreviewSchema>;
export type ProposalView = z.infer<typeof proposalViewSchema>;
export type ProposalReceipt = z.infer<typeof proposalReceiptSchema>;
