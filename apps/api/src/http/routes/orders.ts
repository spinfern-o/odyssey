import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../app';
import { getOrder, listOrders } from '../../domain/orders.read';
import {
  idempotencyKeySchema,
  orderDetailSchema,
  orderFilterSchema,
  orderSummarySchema,
  submitOrderSchema,
} from '../../domain/schemas';
import { submitOrder } from '../../domain/submit';
import { requireTenant } from '../auth';
import { errorEnvelope } from '../errors';

const json = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});
const unauthorized = { 401: json('Missing or invalid bearer token', errorEnvelope) };

export function registerOrders(app: OpenAPIHono<AppEnv>, deps: AppDeps): void {
  const tenant = requireTenant(deps.db);
  const security = [{ bearerAuth: [] }];
  const orderDetail = orderDetailSchema.openapi('OrderDetail');

  app.openapi(
    createRoute({
      method: 'post',
      path: '/orders',
      security,
      middleware: [tenant] as const,
      request: {
        // Hono lowercases header names before validation.
        headers: z.object({ 'idempotency-key': idempotencyKeySchema }),
        body: { required: true, content: { 'application/json': { schema: submitOrderSchema.openapi('SubmitOrder') } } },
      },
      responses: {
        201: json('Order created from the quote', orderDetail),
        200: {
          ...json('Replay of the order already created with this Idempotency-Key', orderDetail),
          headers: z.object({ 'Idempotent-Replayed': z.literal('true') }),
        },
        ...unauthorized,
        404: json('Quote not found', errorEnvelope),
        409: json('Idempotency conflict, quote already used, or quote changed', errorEnvelope),
        410: json('Quote expired', errorEnvelope),
        422: json('Validation failed or cart ineligible', errorEnvelope),
      },
    }),
    async (c) => {
      const { quoteId } = c.req.valid('json');
      const idempotencyKey = c.req.valid('header')['idempotency-key'];
      const { order, replayed } = await submitOrder(deps.db, c.var.tenant, deps.clock, { quoteId, idempotencyKey });
      return replayed ? c.json(order, 200, { 'Idempotent-Replayed': 'true' }) : c.json(order, 201);
    },
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/orders',
      security,
      middleware: [tenant] as const,
      request: { query: orderFilterSchema },
      responses: {
        200: json('Orders, newest first', z.array(orderSummarySchema.openapi('OrderSummary'))),
        ...unauthorized,
        422: json('Validation failed', errorEnvelope),
      },
    }),
    async (c) => c.json(await listOrders(deps.db, c.var.tenant, c.req.valid('query')), 200),
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/orders/{id}',
      security,
      middleware: [tenant] as const,
      request: { params: z.object({ id: z.uuid() }).strict() },
      responses: {
        200: json('Order with lines and events', orderDetail),
        ...unauthorized,
        404: json('Order not found', errorEnvelope),
        422: json('Validation failed', errorEnvelope),
      },
    }),
    async (c) => c.json(await getOrder(deps.db, c.var.tenant, c.req.valid('param').id), 200),
  );
}
