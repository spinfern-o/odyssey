import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { proposals } from '../db/schema';
import type { ProposalStatus } from '../db/schema';
import { isExpired } from './clock';
import type { Clock } from './clock';
import { DomainError } from './errors';
import type { DomainErrorCode } from './errors';
import { actOnOrder } from './orders.write';
import { decodeStoredProposal } from './propose';
import { proposalReceiptSchema } from './schemas';
import type { ProposalReceipt } from './schemas';
import { patchSettings } from './settings.write';
import type { TenantContext } from './tenant';

// Operator-only: reached from the authenticated HTTP route, never from agent/** (eslint zone).

export type ConfirmResult =
  | { status: Extract<ProposalStatus, 'applied'>; receipt: ProposalReceipt }
  | { status: Extract<ProposalStatus, 'conflicted' | 'expired'> };

/** The write refused because the world moved since the proposal. Anything else is a real error. */
const CONFLICTS: ReadonlySet<DomainErrorCode> = new Set(['STALE_VERSION', 'INVALID_TRANSITION', 'VALIDATION_FAILED']);

/**
 * Applies exactly the stored change, once. Returns rather than throws for applied, conflicted and
 * expired so the proposal's status change commits.
 */
export function confirmProposal(db: Db, ctx: TenantContext, clock: Clock, proposalId: string): Promise<ConfirmResult> {
  return db.transaction(async (tx) => {
    const scoped = and(eq(proposals.restaurantId, ctx.restaurantId), eq(proposals.id, proposalId));
    // Lock-order exception: lock the proposal row first, then the write; no other path locks proposals.
    const [row] = await tx
      .select({
        kind: proposals.kind,
        targetOrderId: proposals.targetOrderId,
        status: proposals.status,
        payload: proposals.payload,
        observedVersion: proposals.observedVersion,
        outcome: proposals.outcome,
        expiresAt: proposals.expiresAt,
      })
      .from(proposals)
      .where(scoped)
      .for('update');
    if (!row) throw new DomainError('NOT_FOUND', 'Proposal not found');
    if (row.status === 'applied') {
      // Already applied once; an unreadable stored receipt is reported, never re-applied or rewritten.
      const stored = proposalReceiptSchema.safeParse(row.outcome);
      return stored.success ? { status: row.status, receipt: stored.data } : { status: 'conflicted' };
    }
    if (row.status !== 'pending') return { status: row.status };

    const now = clock();
    const resolve = (set: { status: ProposalStatus; outcome?: ProposalReceipt }) =>
      tx.update(proposals).set({ ...set, resolvedAt: now }).where(scoped);
    if (isExpired(row.expiresAt, now)) {
      await resolve({ status: 'expired' });
      return { status: 'expired' };
    }

    const payload = decodeStoredProposal(row);
    // Untrustworthy stored data never drives a write; record why it can no longer be applied.
    if (!payload) {
      await resolve({ status: 'conflicted' });
      return { status: 'conflicted' };
    }
    const expectedVersion = row.observedVersion;
    let receipt: ProposalReceipt;
    try {
      // tx.transaction is a savepoint (inTx on a Tx is not): a refused write rolls back alone.
      receipt = await tx.transaction<ProposalReceipt>(async (inner) => {
        if (payload.kind === 'settings_patch') return patchSettings(inner, ctx, { expectedVersion, patch: payload.patch });
        const applied = await actOnOrder(inner, ctx, clock, { orderId: payload.orderId, action: payload.action, expectedVersion, actor: 'operator', proposalId });
        // The operator approved fromStatus -> toStatus; a different live transition rolls the savepoint back.
        if (applied.fromStatus !== payload.fromStatus || applied.toStatus !== payload.toStatus) {
          throw new DomainError('INVALID_TRANSITION', 'The order is not in the status this proposal was made for');
        }
        return applied;
      });
    } catch (e) {
      if (!(e instanceof DomainError) || !CONFLICTS.has(e.code)) throw e;
      await resolve({ status: 'conflicted' });
      return { status: 'conflicted' };
    }
    await resolve({ status: 'applied', outcome: receipt });
    return { status: 'applied', receipt };
  });
}
