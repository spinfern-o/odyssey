import { defineMiddleware } from 'hono/handler';
import type { Db } from '../db/client';
import { DomainError } from '../domain/errors';
import { resolveTenant } from '../domain/tenant';
import type { TenantContext } from '../domain/tenant';

export interface TenantEnv {
  Variables: { tenant: TenantContext };
}

// Auth scheme names are case-insensitive (RFC 7235).
const BEARER = /^Bearer ([\x21-\x7e]{1,512})$/i;

/** Missing, malformed and unknown tokens all get the same 401, so none is distinguishable. */
export function requireTenant(db: Db) {
  return defineMiddleware<TenantEnv>(async (c, next) => {
    const token = BEARER.exec(c.req.header('Authorization') ?? '')?.[1];
    const tenant = token === undefined ? null : await resolveTenant(db, token);
    if (!tenant) throw new DomainError('UNAUTHORIZED', 'Missing or invalid bearer token');
    c.set('tenant', tenant);
    await next();
  });
}
