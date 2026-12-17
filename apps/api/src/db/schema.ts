import { MAX_QUANTITY } from '../lib/cart-limits';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

// Every tenant table carries restaurant_id. Referenced tables expose unique(restaurant_id, id)
// and every FK between tenant tables is composite, so a cross-tenant reference cannot exist.

export const fulfillmentMode = pgEnum('fulfillment_mode', ['pickup', 'delivery']);
export const orderStatus = pgEnum('order_status', ['pending', 'accepted', 'completed', 'cancelled', 'rejected']);
export const orderAction = pgEnum('order_action', ['accept', 'reject', 'cancel', 'complete']);
export const eventActor = pgEnum('event_actor', ['customer', 'operator', 'system']);
export const proposalKind = pgEnum('proposal_kind', ['settings_patch', 'order_action']);
export const proposalStatus = pgEnum('proposal_status', ['pending', 'applied', 'conflicted', 'expired']);

export type FulfillmentMode = (typeof fulfillmentMode.enumValues)[number];
export type OrderStatus = (typeof orderStatus.enumValues)[number];
export type OrderAction = (typeof orderAction.enumValues)[number];
export type EventActor = (typeof eventActor.enumValues)[number];
export type ProposalKind = (typeof proposalKind.enumValues)[number];
export type ProposalStatus = (typeof proposalStatus.enumValues)[number];

const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const restaurantId = () =>
  uuid('restaurant_id')
    .notNull()
    .references(() => restaurants.id);

export const restaurants = pgTable('restaurants', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
});

export const restaurantSettings = pgTable(
  'restaurant_settings',
  {
    restaurantId: uuid('restaurant_id')
      .primaryKey()
      .references(() => restaurants.id),
    acceptingOrders: boolean('accepting_orders').notNull(),
    pickupEnabled: boolean('pickup_enabled').notNull(),
    deliveryEnabled: boolean('delivery_enabled').notNull(),
    timezone: text('timezone').notNull(),
    prepMinutes: integer('prep_minutes').notNull(),
    pickupMinCents: integer('pickup_min_cents').notNull(),
    deliveryMinCents: integer('delivery_min_cents').notNull(),
    deliveryFeeCents: integer('delivery_fee_cents').notNull(),
    autoAccept: boolean('auto_accept').notNull(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    check('prep_minutes_range', sql`${t.prepMinutes} between 0 and 240`),
    check('pickup_min_cents_nonneg', sql`${t.pickupMinCents} >= 0`),
    check('delivery_min_cents_nonneg', sql`${t.deliveryMinCents} >= 0`),
    check('delivery_fee_cents_nonneg', sql`${t.deliveryFeeCents} >= 0`),
    check('settings_version_positive', sql`${t.version} >= 1`),
  ],
);

// A missing weekday row means closed. closes_min <= opens_min means the window crosses midnight.
export const openingHours = pgTable(
  'opening_hours',
  {
    restaurantId: restaurantId(),
    weekday: integer('weekday').notNull(),
    opensMin: integer('opens_min').notNull(),
    closesMin: integer('closes_min').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.restaurantId, t.weekday] }),
    check('weekday_range', sql`${t.weekday} between 0 and 6`),
    check('opens_min_range', sql`${t.opensMin} between 0 and 1439`),
    check('closes_min_range', sql`${t.closesMin} between 1 and 1440`),
    check('opens_ne_closes', sql`${t.opensMin} <> ${t.closesMin}`),
  ],
);

export const apiTokens = pgTable(
  'api_tokens',
  {
    tokenSha256: text('token_sha256').primaryKey(),
    restaurantId: restaurantId(),
  },
  (t) => [check('token_sha256_hex', sql`${t.tokenSha256} ~ '^[0-9a-f]{64}$'`)],
);

export const menuItems = pgTable(
  'menu_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    restaurantId: restaurantId(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    priceCents: integer('price_cents').notNull(),
    available: boolean('available').notNull(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('menu_items_restaurant_id_id').on(t.restaurantId, t.id),
    check('price_cents_nonneg', sql`${t.priceCents} >= 0`),
    check('menu_item_version_positive', sql`${t.version} >= 1`),
  ],
);

export const customers = pgTable(
  'customers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    restaurantId: restaurantId(),
    name: text('name').notNull(),
    phone: text('phone'),
    notes: text('notes').notNull().default(''),
  },
  (t) => [unique('customers_restaurant_id_id').on(t.restaurantId, t.id)],
);

export const quotes = pgTable(
  'quotes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    restaurantId: restaurantId(),
    customerId: uuid('customer_id').notNull(),
    mode: fulfillmentMode('mode').notNull(),
    subtotalCents: integer('subtotal_cents').notNull(),
    feeCents: integer('fee_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    fulfillmentAt: tstz('fulfillment_at').notNull(),
    createdAt: tstz('created_at').notNull(),
    expiresAt: tstz('expires_at').notNull(),
  },
  (t) => [
    unique('quotes_restaurant_id_id').on(t.restaurantId, t.id),
    // Lets orders pin (quote, customer) together, so an order's customer is its quote's customer.
    unique('quotes_restaurant_id_id_customer_id').on(t.restaurantId, t.id, t.customerId),
    foreignKey({
      name: 'quotes_customer_fk',
      columns: [t.restaurantId, t.customerId],
      foreignColumns: [customers.restaurantId, customers.id],
    }),
    check('quote_subtotal_nonneg', sql`${t.subtotalCents} >= 0`),
    check('quote_fee_nonneg', sql`${t.feeCents} >= 0`),
    check('quote_total_sum', sql`${t.totalCents} = ${t.subtotalCents} + ${t.feeCents}`),
  ],
);

export const quoteLines = pgTable(
  'quote_lines',
  {
    restaurantId: restaurantId(),
    quoteId: uuid('quote_id').notNull(),
    lineNo: integer('line_no').notNull(),
    menuItemId: uuid('menu_item_id').notNull(),
    quantity: integer('quantity').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.restaurantId, t.quoteId, t.lineNo] }),
    foreignKey({
      name: 'quote_lines_quote_fk',
      columns: [t.restaurantId, t.quoteId],
      foreignColumns: [quotes.restaurantId, quotes.id],
    }),
    foreignKey({
      name: 'quote_lines_menu_item_fk',
      columns: [t.restaurantId, t.menuItemId],
      foreignColumns: [menuItems.restaurantId, menuItems.id],
    }),
    check('quote_line_quantity_range', sql`${t.quantity} between 1 and ${sql.raw(String(MAX_QUANTITY))}`),
    check('quote_line_unit_price_nonneg', sql`${t.unitPriceCents} >= 0`),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    restaurantId: restaurantId(),
    quoteId: uuid('quote_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    mode: fulfillmentMode('mode').notNull(),
    status: orderStatus('status').notNull(),
    subtotalCents: integer('subtotal_cents').notNull(),
    feeCents: integer('fee_cents').notNull(),
    totalCents: integer('total_cents').notNull(),
    fulfillmentAt: tstz('fulfillment_at').notNull(),
    createdAt: tstz('created_at').notNull(),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    unique('orders_restaurant_id_id').on(t.restaurantId, t.id),
    unique('orders_restaurant_id_quote_id').on(t.restaurantId, t.quoteId),
    foreignKey({
      name: 'orders_quote_customer_fk',
      columns: [t.restaurantId, t.quoteId, t.customerId],
      foreignColumns: [quotes.restaurantId, quotes.id, quotes.customerId],
    }),
    foreignKey({
      name: 'orders_customer_fk',
      columns: [t.restaurantId, t.customerId],
      foreignColumns: [customers.restaurantId, customers.id],
    }),
    check('order_subtotal_nonneg', sql`${t.subtotalCents} >= 0`),
    check('order_fee_nonneg', sql`${t.feeCents} >= 0`),
    check('order_total_sum', sql`${t.totalCents} = ${t.subtotalCents} + ${t.feeCents}`),
    check('order_version_positive', sql`${t.version} >= 1`),
  ],
);

export const orderLines = pgTable(
  'order_lines',
  {
    restaurantId: restaurantId(),
    orderId: uuid('order_id').notNull(),
    lineNo: integer('line_no').notNull(),
    menuItemId: uuid('menu_item_id').notNull(),
    itemName: text('item_name').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
    quantity: integer('quantity').notNull(),
    lineTotalCents: integer('line_total_cents').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.restaurantId, t.orderId, t.lineNo] }),
    foreignKey({
      name: 'order_lines_order_fk',
      columns: [t.restaurantId, t.orderId],
      foreignColumns: [orders.restaurantId, orders.id],
    }),
    foreignKey({
      name: 'order_lines_menu_item_fk',
      columns: [t.restaurantId, t.menuItemId],
      foreignColumns: [menuItems.restaurantId, menuItems.id],
    }),
    check('order_line_quantity_range', sql`${t.quantity} between 1 and ${sql.raw(String(MAX_QUANTITY))}`),
    check('order_line_unit_price_nonneg', sql`${t.unitPriceCents} >= 0`),
    check('order_line_total', sql`${t.lineTotalCents} = ${t.unitPriceCents} * ${t.quantity}`),
  ],
);

export const proposals = pgTable(
  'proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    restaurantId: restaurantId(),
    kind: proposalKind('kind').notNull(),
    targetOrderId: uuid('target_order_id'),
    payload: jsonb('payload').notNull(),
    observedVersion: integer('observed_version').notNull(),
    status: proposalStatus('status').notNull().default('pending'),
    outcome: jsonb('outcome'),
    createdAt: tstz('created_at').notNull(),
    expiresAt: tstz('expires_at').notNull(),
    resolvedAt: tstz('resolved_at'),
  },
  (t) => [
    unique('proposals_restaurant_id_id').on(t.restaurantId, t.id),
    foreignKey({
      name: 'proposals_target_order_fk',
      columns: [t.restaurantId, t.targetOrderId],
      foreignColumns: [orders.restaurantId, orders.id],
    }),
  ],
);

export const orderEvents = pgTable(
  'order_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    restaurantId: restaurantId(),
    orderId: uuid('order_id').notNull(),
    fromStatus: orderStatus('from_status'),
    toStatus: orderStatus('to_status').notNull(),
    actor: eventActor('actor').notNull(),
    proposalId: uuid('proposal_id'),
    at: tstz('at').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'order_events_order_fk',
      columns: [t.restaurantId, t.orderId],
      foreignColumns: [orders.restaurantId, orders.id],
    }),
    foreignKey({
      name: 'order_events_proposal_fk',
      columns: [t.restaurantId, t.proposalId],
      foreignColumns: [proposals.restaurantId, proposals.id],
    }),
  ],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    restaurantId: restaurantId(),
    key: text('key').notNull(),
    fingerprint: text('fingerprint').notNull(),
    orderId: uuid('order_id'),
  },
  (t) => [
    primaryKey({ columns: [t.restaurantId, t.key] }),
    foreignKey({
      name: 'idempotency_keys_order_fk',
      columns: [t.restaurantId, t.orderId],
      foreignColumns: [orders.restaurantId, orders.id],
    }),
  ],
);
