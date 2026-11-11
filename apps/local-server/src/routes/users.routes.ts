import type { FastifyInstance } from 'fastify';
import {
  createShopUserSchema,
  resetShopUserPasswordSchema,
  updateShopUserSchema,
} from '@retail-pos/shared-validation';
import { z } from 'zod';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import { hashPassword } from '../infrastructure/auth/password.js';
import {
  createShopUser,
  forceLogoutShopUser,
  listShopUsers,
  resetShopUserPassword,
  setShopUserActive,
  updateShopUser,
} from '../application/user-seats.service.js';
import { AppError } from '../shared/errors/app-error.js';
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

  app.patch(
    '/v1/users/:userId',
    { preHandler: [...protectedPreHandlers, requireManage] },
    async (request, reply) => {
      const shopId = requireShopId(request);
      const { userId } = userIdParamSchema.parse(request.params);
      const body = updateShopUserSchema.parse(request.body);
      const actorId = request.auth?.sub;
      if (!actorId) throw new AppError('UNAUTHORIZED', 'Authentication required', 401);
      const data = await updateShopUser(db.pool, shopId, actorId, userId, body);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  // "Delete" is a deactivation: the user keeps their history (bills, audit), loses access and frees the seat.
  for (const [path, active] of [
    ['deactivate', false],
    ['reactivate', true],
  ] as const) {
    app.post(
      `/v1/users/:userId/${path}`,
      { preHandler: [...protectedPreHandlers, requireManage] },
      async (request, reply) => {
        const shopId = requireShopId(request);
        const { userId } = userIdParamSchema.parse(request.params);
        const actorId = request.auth?.sub;
        if (!actorId) throw new AppError('UNAUTHORIZED', 'Authentication required', 401);
        const data = await setShopUserActive(db.pool, shopId, actorId, userId, active);
        reply.status(200).send({ success: true, data, requestId: request.id });
      },
    );
  }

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

  // Recovery for 409 ALREADY_LOGGED_IN (crashed till, tab closed without Log out): ends every
  // live session of a user in the caller's own shop. Audited as USER_FORCE_LOGOUT.
  app.post(
    '/v1/users/:userId/force-logout',
    { preHandler: [...protectedPreHandlers, requireManage] },
    async (request, reply) => {
      const shopId = requireShopId(request);
      const { userId } = userIdParamSchema.parse(request.params);
      const actorId = request.auth?.sub;
      if (!actorId) throw new AppError('UNAUTHORIZED', 'Authentication required', 401);
      const data = await forceLogoutShopUser(db.pool, shopId, actorId, userId);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );
}
