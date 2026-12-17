import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../app';
import { patchMenuItem } from '../../domain/menu.write';
import { actOnOrder } from '../../domain/orders.write';
import {
  menuItemPatchCommandSchema,
  menuItemSchema,
  orderActionCommandSchema,
  orderActionReceiptSchema,
  settingsPatchCommandSchema,
  settingsReceiptSchema,
} from '../../domain/schemas';
import { patchSettings } from '../../domain/settings.write';
import { requireTenant } from '../auth';
import { errorEnvelope } from '../errors';

const json = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});
const body = <T extends z.ZodType>(schema: T) => ({ required: true, content: { 'application/json': { schema } } });
const errors = (notFound: string, conflict: string) => ({
  401: json('Missing or invalid bearer token', errorEnvelope),
  404: json(notFound, errorEnvelope),
  409: json(conflict, errorEnvelope),
  422: json('Validation failed', errorEnvelope),
});
const idParam = z.object({ id: z.uuid() }).strict();

/** Operator writes. Each is conditional on expectedVersion; a lost race is a 409 with the current state. */
export function registerWrites(app: OpenAPIHono<AppEnv>, deps: AppDeps): void {
  const tenant = requireTenant(deps.db);
  const security = [{ bearerAuth: [] }];

  app.openapi(
    createRoute({
      method: 'post',
      path: '/orders/{id}/actions',
      security,
      middleware: [tenant] as const,
      request: { params: idParam, body: body(orderActionCommandSchema.openapi('OrderActionCommand')) },
      responses: {
        200: json('Transition applied', orderActionReceiptSchema.openapi('OrderActionReceipt')),
        ...errors('Order not found', 'Stale version (details carry the current order) or action not allowed from its status'),
      },
    }),
    async (c) => {
      const { action, expectedVersion } = c.req.valid('json');
      const receipt = await actOnOrder(deps.db, c.var.tenant, deps.clock, {
        orderId: c.req.valid('param').id,
        action,
        expectedVersion,
        actor: 'operator',
      });
      return c.json(receipt, 200);
    },
  );

  app.openapi(
    createRoute({
      method: 'patch',
      path: '/settings',
      security,
      middleware: [tenant] as const,
      request: { body: body(settingsPatchCommandSchema.openapi('SettingsPatchCommand')) },
      responses: {
        200: json('Settings updated', settingsReceiptSchema.openapi('SettingsReceipt')),
        ...errors('Settings not found', 'Stale version (details carry the current settings)'),
      },
    }),
    async (c) => c.json(await patchSettings(deps.db, c.var.tenant, c.req.valid('json')), 200),
  );

  app.openapi(
    createRoute({
      method: 'patch',
      path: '/menu-items/{id}',
      security,
      middleware: [tenant] as const,
      request: { params: idParam, body: body(menuItemPatchCommandSchema.openapi('MenuItemPatchCommand')) },
      responses: {
        200: json('Menu item updated', menuItemSchema.openapi('MenuItem')),
        ...errors('Menu item not found', 'Stale version (details carry the current menu item)'),
      },
    }),
    async (c) => {
      const { expectedVersion, patch } = c.req.valid('json');
      const item = await patchMenuItem(deps.db, c.var.tenant, { menuItemId: c.req.valid('param').id, expectedVersion, patch });
      return c.json(item, 200);
    },
  );
}
