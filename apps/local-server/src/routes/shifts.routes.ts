import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  closeShiftSchema,
  forceCloseShiftSchema,
  openShiftSchema,
  shiftMovementSchema,
} from '@retail-pos/shared-validation';
import { hasPermission } from '@retail-pos/domain-core';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import {
  closeShift,
  forceCloseShift,
  getCurrentShift,
  getShiftById,
  listShiftHistory,
  openShift,
  recordShiftMovement,
} from '../application/shift.service.js';
import { AppError } from '../shared/errors/app-error.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
  requireTerminalId,
} from '../shared/middleware/auth.middleware.js';

const shiftIdParamSchema = z.object({ id: z.string().min(1) });

const optionalText = z.preprocess(
  (value) => (value == null || value === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);

const optionalPage = (fallback: number, max?: number) =>
  z.preprocess(
    (value) => (value == null || value === '' ? undefined : value),
    z.coerce
      .number()
      .int()
      .min(1)
      .max(max ?? Number.MAX_SAFE_INTEGER)
      .default(fallback),
  );

const historyQuerySchema = z.object({
  terminalId: optionalText,
  from: optionalText,
  to: optionalText,
  mine: z.preprocess(
    (value) => (value == null || value === '' ? undefined : value),
    z.enum(['1', 'true']).optional(),
  ),
  page: optionalPage(1),
  pageSize: optionalPage(20, 100),
});

/** Cash-drawer shifts for the terminal bound to the access token. A cashier's own
 *  actions reuse `sales.create`. `shifts.view` sees every terminal in the shop and
 *  can force-close a shift left open. The client never supplies a terminal id. */
export async function registerShiftsRoutes(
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
  const requireSales = authorize('sales.create');
  const requireView = authorize('shifts.view');

  const userId = (request: { auth?: { sub: string } }) => {
    const id = request.auth?.sub;
    if (!id) throw new AppError('UNAUTHORIZED', 'Authentication required', 401);
    return id;
  };
  const canViewAll = (request: { auth?: { permissions: string[] } }) =>
    hasPermission(request.auth?.permissions ?? [], 'shifts.view');

  app.post(
    '/v1/shifts/open',
    { preHandler: [...protectedPreHandlers, requireSales] },
    async (request, reply) => {
      const body = openShiftSchema.parse(request.body ?? {});
      const data = await openShift(db.pool, {
        shopId: requireShopId(request),
        terminalId: requireTerminalId(request),
        userId: userId(request),
        openingFloatPaise: body.openingFloatPaise,
      });
      reply.status(201).send({ success: true, data, requestId: request.id });
    },
  );

  app.get(
    '/v1/shifts/current',
    { preHandler: [...protectedPreHandlers, requireSales] },
    async (request, reply) => {
      const data = await getCurrentShift(db.db, {
        shopId: requireShopId(request),
        terminalId: requireTerminalId(request),
      });
      reply.send({ success: true, data, requestId: request.id });
    },
  );

  app.post(
    '/v1/shifts/current/movements',
    { preHandler: [...protectedPreHandlers, requireSales] },
    async (request, reply) => {
      const body = shiftMovementSchema.parse(request.body ?? {});
      const data = await recordShiftMovement(db.pool, {
        shopId: requireShopId(request),
        terminalId: requireTerminalId(request),
        userId: userId(request),
        type: body.type,
        amountPaise: body.amountPaise,
        reason: body.reason,
      });
      reply.status(201).send({ success: true, data, requestId: request.id });
    },
  );

  app.post(
    '/v1/shifts/current/close',
    { preHandler: [...protectedPreHandlers, requireSales] },
    async (request, reply) => {
      const body = closeShiftSchema.parse(request.body ?? {});
      const data = await closeShift(db.pool, {
        shopId: requireShopId(request),
        terminalId: requireTerminalId(request),
        userId: userId(request),
        countedCashPaise: body.countedCashPaise,
        ...(body.closingNote != null && body.closingNote !== ''
          ? { closingNote: body.closingNote }
          : {}),
      });
      reply.send({ success: true, data, requestId: request.id });
    },
  );

  app.get(
    '/v1/shifts/history',
    { preHandler: [...protectedPreHandlers, requireSales] },
    async (request, reply) => {
      const query = historyQuerySchema.parse(request.query);
      const data = await listShiftHistory(db.db, {
        shopId: requireShopId(request),
        userId: userId(request),
        canViewAll: canViewAll(request),
        ...(query.mine != null ? { mine: true } : {}),
        ...(query.terminalId != null ? { terminalId: query.terminalId } : {}),
        ...(query.from != null ? { from: query.from } : {}),
        ...(query.to != null ? { to: query.to } : {}),
        page: query.page,
        pageSize: query.pageSize,
      });
      reply.send({ success: true, data, requestId: request.id });
    },
  );

  app.get(
    '/v1/shifts/:id',
    { preHandler: [...protectedPreHandlers, requireSales] },
    async (request, reply) => {
      const { id } = shiftIdParamSchema.parse(request.params);
      const data = await getShiftById(db.db, {
        shopId: requireShopId(request),
        shiftId: id,
        userId: userId(request),
        canViewAll: canViewAll(request),
      });
      reply.send({ success: true, data, requestId: request.id });
    },
  );

  app.post(
    '/v1/shifts/:id/force-close',
    { preHandler: [...protectedPreHandlers, requireView] },
    async (request, reply) => {
      const { id } = shiftIdParamSchema.parse(request.params);
      const body = forceCloseShiftSchema.parse(request.body ?? {});
      const data = await forceCloseShift(db.pool, {
        shopId: requireShopId(request),
        shiftId: id,
        adminUserId: userId(request),
        ...(body.countedCashPaise != null ? { countedCashPaise: body.countedCashPaise } : {}),
        ...(body.closingNote != null && body.closingNote !== ''
          ? { closingNote: body.closingNote }
          : {}),
      });
      reply.send({ success: true, data, requestId: request.id });
    },
  );
}
