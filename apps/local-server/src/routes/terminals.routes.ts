import type { FastifyInstance } from 'fastify';
import { registerTerminalSchema } from '@retail-pos/shared-validation';
import { z } from 'zod';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import {
  createPairing,
  listTerminals,
  registerTerminal,
  revokeTerminal,
} from '../application/terminal.service.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

const terminalIdParamSchema = z.object({ id: z.string().min(1) });

/** Pharmacy-side terminal management. None of these need X-Terminal-Key (an owner on a
 *  laptop must be able to administer terminals without consuming one). Every operation is
 *  scoped to `requireShopId(request)`; the vendor's cross-tenant view lives in admin.routes.ts. */
export async function registerTerminalRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  licenseEnforcementDisabled = false,
): Promise<void> {
  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
    licenseEnforcementDisabled,
  );
  const requireManage = authorize('terminals.manage');

  app.get(
    '/v1/terminals',
    { preHandler: [...protectedPreHandlers, requireManage] },
    async (request, reply) => {
      const data = await listTerminals(db.db, requireShopId(request));
      reply.send({ success: true, data, requestId: request.id });
    },
  );

  // Any authenticated user may claim a pairing code (a cashier at the new counter PC);
  // taking a free slot directly (no code) is an admin action, checked below.
  app.post(
    '/v1/terminals/register',
    {
      preHandler: [...protectedPreHandlers],
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '15 minutes',
          hook: 'preHandler',
          keyGenerator: (request) => `${request.ip}:${request.auth?.sub ?? ''}`,
        },
      },
    },
    async (request, reply) => {
      const body = registerTerminalSchema.parse(request.body ?? {});
      if (!body.pairingCode) {
        await requireManage(request, reply);
      }
      const result = await registerTerminal(db.pool, {
        shopId: requireShopId(request),
        userId: request.auth?.sub ?? null,
        name: body.name,
        pairingCode: body.pairingCode,
      });
      reply.status(201).send({ success: true, data: result, requestId: request.id });
    },
  );

  app.post(
    '/v1/terminals/pairing',
    { preHandler: [...protectedPreHandlers, requireManage] },
    async (request, reply) => {
      const data = await createPairing(db.pool, {
        shopId: requireShopId(request),
        userId: request.auth?.sub ?? null,
      });
      reply.status(201).send({ success: true, data, requestId: request.id });
    },
  );

  app.post(
    '/v1/terminals/:id/revoke',
    { preHandler: [...protectedPreHandlers, requireManage] },
    async (request, reply) => {
      const { id } = terminalIdParamSchema.parse(request.params);
      const data = await revokeTerminal(db.pool, {
        shopId: requireShopId(request),
        terminalId: id,
        userId: request.auth?.sub ?? null,
      });
      reply.send({ success: true, data, requestId: request.id });
    },
  );
}
