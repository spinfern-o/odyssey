import { createRoute, z } from '@hono/zod-openapi';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppDeps, AppEnv } from '../../app';
import { confirmProposal } from '../../domain/confirm';
import { DomainError } from '../../domain/errors';
import { getProposal } from '../../domain/propose';
import { proposalReceiptSchema, proposalViewSchema } from '../../domain/schemas';
import { requireTenant } from '../auth';
import { errorEnvelope } from '../errors';

const json = <T extends z.ZodType>(description: string, schema: T) => ({
  description,
  content: { 'application/json': { schema } },
});
const idParam = z.object({ id: z.uuid() }).strict();
/** The one OpenAPI ProposalView; the assistant route reuses it so web gets a single type. */
export const proposalView = proposalViewSchema.openapi('ProposalView');

/** Operator reads and confirms proposals. Nothing here creates one: only the assistant's tools propose. */
export function registerProposals(app: OpenAPIHono<AppEnv>, deps: AppDeps): void {
  const tenant = requireTenant(deps.db);
  const security = [{ bearerAuth: [] }];
  const common = {
    401: json('Missing or invalid bearer token', errorEnvelope),
    404: json('Proposal not found', errorEnvelope),
    422: json('Validation failed', errorEnvelope),
  };

  app.openapi(
    createRoute({
      method: 'get',
      path: '/proposals/{id}',
      security,
      middleware: [tenant] as const,
      request: { params: idParam },
      responses: {
        200: json('Proposal with its preview', proposalView),
        ...common,
        409: json('The stored proposal is inconsistent and can never be applied', errorEnvelope),
      },
    }),
    async (c) => c.json(await getProposal(deps.db, c.var.tenant, deps.clock, c.req.valid('param').id), 200),
  );

  app.openapi(
    createRoute({
      method: 'post',
      path: '/proposals/{id}/confirm',
      security,
      middleware: [tenant] as const,
      // No body: confirmation applies only what the proposal stored. Any body sent is never read.
      request: { params: idParam },
      responses: {
        200: json('Applied (or already applied) with the write receipt', z.object({ receipt: proposalReceiptSchema.openapi('ProposalReceipt') }).openapi('ProposalConfirmation')),
        ...common,
        409: json('The state changed since the proposal; it is now conflicted', errorEnvelope),
        410: json('The proposal expired', errorEnvelope),
      },
    }),
    async (c) => {
      const result = await confirmProposal(deps.db, c.var.tenant, deps.clock, c.req.valid('param').id);
      if (result.status === 'applied') return c.json({ receipt: result.receipt }, 200);
      // Thrown after confirmProposal committed the new status.
      if (result.status === 'conflicted') throw new DomainError('PROPOSAL_CONFLICT', 'The state changed since this was proposed; ask again');
      throw new DomainError('PROPOSAL_EXPIRED', 'This proposal expired; ask again');
    },
  );
}
