import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { apiTokens } from '../db/schema';

/** The only source of restaurant identity. Every domain function takes it and filters by it. */
export interface TenantContext {
  readonly restaurantId: string;
}

/** Lowercase hex SHA-256 via Web Crypto, so it runs in Workers and Node alike. */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function resolveTenant(db: Db, bearer: string): Promise<TenantContext | null> {
  const [row] = await db
    .select({ restaurantId: apiTokens.restaurantId })
    .from(apiTokens)
    .where(eq(apiTokens.tokenSha256, await sha256Hex(bearer)));
  return row ? { restaurantId: row.restaurantId } : null;
}
