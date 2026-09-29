import type { FastifyInstance } from 'fastify';
import {
  createTenantSchema,
  createTenantUserSchema,
  issueLicenseSchema,
  renewLicenseSchema,
  resetTenantUserPasswordSchema,
  setTerminalEntitlementSchema,
  setUserSeatEntitlementSchema,
  setTenantActiveSchema,
  tenantListQuerySchema,
} from '@retail-pos/shared-validation';
import { z } from 'zod';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import {
  createTenant,
  getTenantDetail,
  issueLicense,
  listActivePlans,
  listTenants,
  renewLicense,
  revokeLicense,
  setTenantActive,
} from '../application/tenant-admin.service.js';
import {
  createTenantUser,
  listTenantActivity,
  listTenantPurchaseInvoices,
  listTenantSales,
  listTenantUsers,
  resetTenantUserPassword,
} from '../application/tenant-admin-ops.service.js';
import {
  getTenantTerminals,
  revokeTenantTerminal,
  setExtraTerminals,
} from '../application/terminal.service.js';
import { getTenantUserSeats, setExtraUserSeats } from '../application/user-seats.service.js';
import { hashPassword } from '../infrastructure/auth/password.js';
import { AppError } from '../shared/errors/app-error.js';
import { authorizeExact, createAuthenticateMiddleware } from '../shared/middleware/auth.middleware.js';
import { invalidateLicenseCache } from '../shared/middleware/license-guard.middleware.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';

const tenantIdParamSchema = z.object({ tenantId: z.string().min(1) });
const licenseIdParamSchema = z.object({ tenantId: z.string().min(1), licenseId: z.string().min(1) });
const tenantTerminalParamSchema = z.object({ tenantId: z.string().min(1), terminalId: z.string().min(1) });
const tenantUserIdParamSchema = z.object({ tenantId: z.string().min(1), userId: z.string().min(1) });

export async function registerAdminRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
): Promise<void> {
  const tokenSigner = createTokenSigner(jwtSecret);
  const authenticate = createAuthenticateMiddleware(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
  );
  const requireTenantManage = authorizeExact('tenant.manage');

  app.get(
    '/v1/admin/tenants',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const tenants = await listTenants(db.db);
      reply.status(200).send({ success: true, data: tenants, requestId: request.id });
    },
  );

  app.post(
    '/v1/admin/tenants',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const body = createTenantSchema.parse(request.body);
      const tenant = await createTenant(db.pool, body);
      reply.status(201).send({ success: true, data: tenant, requestId: request.id });
    },
  );

  app.get(
    '/v1/admin/tenants/:tenantId',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const tenant = await getTenantDetail(db.db, tenantId);
      if (!tenant) throw AppError.notFound('Tenant not found');
      reply.status(200).send({ success: true, data: tenant, requestId: request.id });
    },
  );

  app.patch(
    '/v1/admin/tenants/:tenantId',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const body = setTenantActiveSchema.parse(request.body);
      const tenant = await setTenantActive(db.db, tenantId, body.isActive);
      reply.status(200).send({ success: true, data: tenant, requestId: request.id });
    },
  );

  app.post(
    '/v1/admin/tenants/:tenantId/license',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const body = issueLicenseSchema.parse(request.body);
      const tenant = await issueLicense(db.pool, tenantId, body);
      reply.status(201).send({ success: true, data: tenant, requestId: request.id });
    },
  );

  app.get(
    '/v1/admin/plans',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const plans = await listActivePlans(db.db);
      reply.status(200).send({ success: true, data: plans, requestId: request.id });
    },
  );

  app.post(
    '/v1/admin/tenants/:tenantId/renew',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const body = renewLicenseSchema.parse(request.body);
      const tenant = await renewLicense(db.pool, tenantId, body);
      // Post-commit only: renewLicense() has already returned, so the
      // transaction is committed and the cache can't go stale on rollback.
      invalidateLicenseCache(tenantId);
      reply.status(201).send({ success: true, data: tenant, requestId: request.id });
    },
  );

  app.post(
    '/v1/admin/tenants/:tenantId/licenses/:licenseId/revoke',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId, licenseId } = licenseIdParamSchema.parse(request.params);
      const tenant = await revokeLicense(db.db, tenantId, licenseId);
      invalidateLicenseCache(tenantId);
      reply.status(200).send({ success: true, data: tenant, requestId: request.id });
    },
  );

  app.get(
    '/v1/admin/tenants/:tenantId/users',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const users = await listTenantUsers(db.db, tenantId);
      reply.status(200).send({ success: true, data: users, requestId: request.id });
    },
  );

  app.post(
    '/v1/admin/tenants/:tenantId/users',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const body = createTenantUserSchema.parse(request.body);
      const user = await createTenantUser(db.pool, tenantId, body);
      reply.status(201).send({ success: true, data: user, requestId: request.id });
    },
  );

  app.post(
    '/v1/admin/tenants/:tenantId/users/:userId/reset-password',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId, userId } = tenantUserIdParamSchema.parse(request.params);
      const body = resetTenantUserPasswordSchema.parse(request.body);
      const passwordHash = await hashPassword(body.newPassword);
      await resetTenantUserPassword(db.db, tenantId, userId, passwordHash);
      // Returned once, in this response only — never logged, never persisted elsewhere.
      reply.status(200).send({ success: true, data: { newPassword: body.newPassword }, requestId: request.id });
    },
  );

  app.get(
    '/v1/admin/tenants/:tenantId/sales',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const { page, pageSize } = tenantListQuerySchema.parse(request.query);
      const result = await listTenantSales(db.db, tenantId, page, pageSize);
      reply.status(200).send({
        success: true,
        data: result.items,
        meta: { page: result.page, pageSize: result.pageSize, total: result.total },
        requestId: request.id,
      });
    },
  );

  app.get(
    '/v1/admin/tenants/:tenantId/purchase-invoices',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const { page, pageSize } = tenantListQuerySchema.parse(request.query);
      const result = await listTenantPurchaseInvoices(db.db, tenantId, page, pageSize);
      reply.status(200).send({
        success: true,
        data: result.items,
        meta: { page: result.page, pageSize: result.pageSize, total: result.total },
        requestId: request.id,
      });
    },
  );

  app.get(
    '/v1/admin/tenants/:tenantId/activity',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const { page, pageSize } = tenantListQuerySchema.parse(request.query);
      const result = await listTenantActivity(db.db, tenantId, page, pageSize);
      reply.status(200).send({
        success: true,
        data: result.items,
        meta: { page: result.page, pageSize: result.pageSize, total: result.total },
        requestId: request.id,
      });
    },
  );

  app.get(
    '/v1/admin/tenants/:tenantId/terminals',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const data = await getTenantTerminals(db.db, tenantId);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  app.patch(
    '/v1/admin/tenants/:tenantId/terminal-entitlement',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const body = setTerminalEntitlementSchema.parse(request.body);
      const data = await setExtraTerminals(db.pool, tenantId, body.extraTerminals);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  app.post(
    '/v1/admin/tenants/:tenantId/terminals/:terminalId/revoke',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId, terminalId } = tenantTerminalParamSchema.parse(request.params);
      const data = await revokeTenantTerminal(db.pool, tenantId, terminalId);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  app.get(
    '/v1/admin/tenants/:tenantId/user-seats',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const data = await getTenantUserSeats(db.db, tenantId);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  app.patch(
    '/v1/admin/tenants/:tenantId/user-seats',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { tenantId } = tenantIdParamSchema.parse(request.params);
      const body = setUserSeatEntitlementSchema.parse(request.body);
      const data = await setExtraUserSeats(db.pool, tenantId, body.extraUserSeats);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );
}
