import type { FastifyInstance } from 'fastify';
import {
  createTenantSchema,
  issueLicenseSchema,
  renewLicenseSchema,
  setTenantActiveSchema,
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
import { AppError } from '../shared/errors/app-error.js';
import { authorizeExact, createAuthenticateMiddleware } from '../shared/middleware/auth.middleware.js';
import { invalidateLicenseCache } from '../shared/middleware/license-guard.middleware.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';

const tenantIdParamSchema = z.object({ tenantId: z.string().min(1) });
const licenseIdParamSchema = z.object({ tenantId: z.string().min(1), licenseId: z.string().min(1) });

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
}
