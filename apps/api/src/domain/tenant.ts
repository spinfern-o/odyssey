import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { apiTokens } from '../db/schema';
import { sha256Hex } from '../lib/hash';

/** The only source of restaurant identity. Every domain function takes it and filters by it. */
export interface TenantContext {
  readonly restaurantId: string;
}

export async function resolveTenant(db: Db, bearer: string): Promise<TenantContext | null> {
  const [row] = await db
    .select({ restaurantId: apiTokens.restaurantId })
    .from(apiTokens)
    .where(eq(apiTokens.tokenSha256, await sha256Hex(bearer)));
  return row ? { restaurantId: row.restaurantId } : null;
}
