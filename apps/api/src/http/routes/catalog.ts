import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../app';
import { createCustomer, getRestaurant, listCustomers, listMenu } from '../../domain/catalog';
import {
  createCustomerSchema,
  customerSchema,
  menuItemSchema,
  restaurantSchema,
  settingsSchema,
} from '../../domain/schemas';
import { getSettings } from '../../domain/settings.read';
import { requireTenant } from '../auth';
import { errorEnvelope } from '../errors';

const json = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});
const unauthorized = { 401: json('Missing or invalid bearer token', errorEnvelope) };

export function registerCatalog(app: OpenAPIHono<AppEnv>, deps: AppDeps): void {
  const tenant = requireTenant(deps.db);
  const security = [{ bearerAuth: [] }];

  app.openapi(
    createRoute({
      method: 'get',
      path: '/restaurant',
      security,
      middleware: [tenant] as const,
      responses: { 200: json('The calling restaurant', restaurantSchema.openapi('Restaurant')), ...unauthorized },
    }),
    async (c) => c.json(await getRestaurant(deps.db, c.var.tenant), 200),
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/settings',
      security,
      middleware: [tenant] as const,
      responses: { 200: json('Current settings and hours', settingsSchema.openapi('Settings')), ...unauthorized },
    }),
    async (c) => c.json(await getSettings(deps.db, c.var.tenant), 200),
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/menu',
      security,
      middleware: [tenant] as const,
      responses: { 200: json('Menu items', z.array(menuItemSchema.openapi('MenuItem'))), ...unauthorized },
    }),
    async (c) => c.json(await listMenu(deps.db, c.var.tenant), 200),
  );

  app.openapi(
    createRoute({
      method: 'get',
      path: '/customers',
      security,
      middleware: [tenant] as const,
      responses: { 200: json('Customers (no phone)', z.array(customerSchema.openapi('Customer'))), ...unauthorized },
    }),
    async (c) => c.json(await listCustomers(deps.db, c.var.tenant), 200),
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/customers',
      security,
      middleware: [tenant] as const,
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: createCustomerSchema.openapi('CreateCustomer') } },
        },
      },
      responses: {
        201: json('Created customer', customerSchema.openapi('Customer')),
        ...unauthorized,
        422: json('Validation failed', errorEnvelope),
      },
    }),
    async (c) => c.json(await createCustomer(deps.db, c.var.tenant, c.req.valid('json')), 201),
  );
}
