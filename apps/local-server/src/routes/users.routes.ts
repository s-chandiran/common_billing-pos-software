import type { FastifyInstance } from 'fastify';
import { createShopUserSchema, resetShopUserPasswordSchema } from '@retail-pos/shared-validation';
import { z } from 'zod';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import { hashPassword } from '../infrastructure/auth/password.js';
import { createShopUser, listShopUsers, resetShopUserPassword } from '../application/user-seats.service.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

const userIdParamSchema = z.object({ userId: z.string().min(1) });

/** Self-service user management for a pharmacy's own SUPER_ADMIN — create/list additional
 *  cashier or inventory-manager logins for their own shop, and reset their passwords.
 *  Capped by the tenant's paid user-seat entitlement (user-seats.service.ts); the vendor's
 *  cross-tenant view and the ability to raise that entitlement live in admin.routes.ts. */
export async function registerUsersRoutes(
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
  const requireManage = authorize('users.manage');

  app.get(
    '/v1/users',
    { preHandler: [...protectedPreHandlers, requireManage] },
    async (request, reply) => {
      const shopId = requireShopId(request);
      const data = await listShopUsers(db.db, shopId);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  app.post(
    '/v1/users',
    { preHandler: [...protectedPreHandlers, requireManage] },
    async (request, reply) => {
      const shopId = requireShopId(request);
      const body = createShopUserSchema.parse(request.body);
      const user = await createShopUser(db.pool, shopId, body);
      reply.status(201).send({ success: true, data: user, requestId: request.id });
    },
  );

  app.post(
    '/v1/users/:userId/reset-password',
    { preHandler: [...protectedPreHandlers, requireManage] },
    async (request, reply) => {
      const shopId = requireShopId(request);
      const { userId } = userIdParamSchema.parse(request.params);
      const body = resetShopUserPasswordSchema.parse(request.body);
      const passwordHash = await hashPassword(body.newPassword);
      await resetShopUserPassword(db.db, shopId, userId, passwordHash);
      // Returned once, in this response only — never logged, never persisted elsewhere.
      reply.status(200).send({ success: true, data: { newPassword: body.newPassword }, requestId: request.id });
    },
  );
}
