import type { FastifyInstance } from 'fastify';
import {
  createTenantSchema,
  createTenantUserSchema,
  issueLicenseSchema,
  rejectRenewalRequestSchema,
  renewLicenseSchema,
  renewalRequestListQuerySchema,
  resetTenantUserPasswordSchema,
  setTerminalEntitlementSchema,
  setUserSeatEntitlementSchema,
  setTenantActiveSchema,
  sendTestNotificationSchema,
  tenantListQuerySchema,
  updateNotificationCredentialsSchema,
  updateNotificationSettingsSchema,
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
  approveRenewalRequest,
  countPendingRenewalRequests,
  listRenewalRequests,
  rejectRenewalRequest,
} from '../application/renewal-requests.service.js';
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
import {
  buildSignupNotifier,
  getSettings as getNotificationSettings,
  getStatus as getNotificationStatus,
  updateSettings as updateNotificationSettings,
} from '../application/platform-notification-settings.service.js';
import {
  clearCredentials,
  getCredentialsView,
  isCredentialProvider,
  updateCredentials,
} from '../application/platform-notification-credentials.service.js';
import { normalizeTarget } from '../application/signup-verification.service.js';
import type { ServerConfig } from '../config/index.js';
import { runInTransaction } from '../infrastructure/database/connection.js';
import { hashPassword } from '../infrastructure/auth/password.js';
import { AppError } from '../shared/errors/app-error.js';
import { authorizeExact, createAuthenticateMiddleware } from '../shared/middleware/auth.middleware.js';
import { openProof } from '../infrastructure/renewal-proof.js';
import { notifyPharmacyOfDecision } from '../application/renewal-notifications.js';
import { createRenewalMailer } from '../infrastructure/notifications/renewal-mailer.js';
import { invalidateLicenseCache } from '../shared/middleware/license-guard.middleware.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';

const tenantIdParamSchema = z.object({ tenantId: z.string().min(1) });
const requestIdParamSchema = z.object({ requestId: z.string().min(1) });
const licenseIdParamSchema = z.object({ tenantId: z.string().min(1), licenseId: z.string().min(1) });
const tenantTerminalParamSchema = z.object({ tenantId: z.string().min(1), terminalId: z.string().min(1) });
const tenantUserIdParamSchema = z.object({ tenantId: z.string().min(1), userId: z.string().min(1) });

export async function registerAdminRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  platform: Pick<ServerConfig, 'platformMail' | 'platformWhatsapp'> = {
    platformMail: null,
    platformWhatsapp: null,
  },
  renewalProofDir = './data/renewal-proofs',
): Promise<void> {
  const tokenSigner = createTokenSigner(jwtSecret);
  const authenticate = createAuthenticateMiddleware(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
  );
  const requireTenantManage = authorizeExact('tenant.manage');

  // Platform notification control layer: state only. Credentials are never read from or written
  // to these routes — `status.configured` is a boolean computed from the server environment.
  app.get(
    '/v1/admin/notification-settings',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const [settings, status] = await Promise.all([
        getNotificationSettings(db.db),
        getNotificationStatus(db.db, platform),
      ]);
      reply.status(200).send({ success: true, data: { settings, status }, requestId: request.id });
    },
  );

  app.patch(
    '/v1/admin/notification-settings',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const body = updateNotificationSettingsSchema.parse(request.body);
      const auth = request.auth!;
      await runInTransaction(db.pool, (tx) =>
        updateNotificationSettings(tx, body.settings, auth.sub, auth.shopId),
      );
      const [settings, status] = await Promise.all([
        getNotificationSettings(db.db),
        getNotificationStatus(db.db, platform),
      ]);
      reply.status(200).send({ success: true, data: { settings, status }, requestId: request.id });
    },
  );

  // Runtime provider connection details. Secrets are encrypted before storage and are NEVER
  // returned — the view carries `configured: boolean` for them. Plain fields (host, username,
  // template names…) are returned so the form can show what is set.
  app.get(
    '/v1/admin/notification-credentials',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const data = await getCredentialsView(db.db, platform);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  app.put(
    '/v1/admin/notification-credentials/:provider',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { provider } = z.object({ provider: z.string() }).parse(request.params);
      if (!isCredentialProvider(provider)) throw AppError.notFound('Unknown provider');
      const body = updateNotificationCredentialsSchema.parse(request.body);
      const auth = request.auth!;
      await runInTransaction(db.pool, (tx) => updateCredentials(tx, provider, body.fields, auth.sub, auth.shopId));
      const data = await getCredentialsView(db.db, platform);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  // Drops every stored value for the provider, so it falls back to the SMTP_* / WA_PLATFORM_* env.
  app.delete(
    '/v1/admin/notification-credentials/:provider',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { provider } = z.object({ provider: z.string() }).parse(request.params);
      if (!isCredentialProvider(provider)) throw AppError.notFound('Unknown provider');
      const auth = request.auth!;
      await runInTransaction(db.pool, (tx) => clearCredentials(tx, provider, auth.sub, auth.shopId));
      const data = await getCredentialsView(db.db, platform);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  // Sends one message through the SAME gate and provider path as a real signup, so a passing test
  // means production works. The target is used for this request only and never stored.
  app.post(
    '/v1/admin/notification-settings/test',
    {
      preHandler: [authenticate, requireTenantManage],
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '15 minutes',
          keyGenerator: (request) => request.ip,
          errorResponseBuilder: (request) => ({
            success: false,
            error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many test messages. Please wait.' },
            requestId: request.id,
          }),
        },
      },
    },
    async (request, reply) => {
      const body = sendTestNotificationSchema.parse(request.body);
      const target = normalizeTarget(body.channel === 'email' ? 'email' : 'phone', body.target);
      const result = await buildSignupNotifier(db.db, platform, request.log).sendTest(body.channel, target);
      reply.status(200).send({
        success: true,
        data: { sent: result.send, reason: result.reason ?? null },
        requestId: request.id,
      });
    },
  );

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

  // Renewal requests a pharmacy paid by UPI. The vendor verifies the money in the bank, then approves
  // (extends the license atomically) or rejects. Pharmacy-side create/cancel arrive in slice 2.
  app.get(
    '/v1/admin/renewal-requests',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { status } = renewalRequestListQuerySchema.parse(request.query);
      const [items, pendingCount] = await Promise.all([
        listRenewalRequests(db.db, status),
        countPendingRenewalRequests(db.db),
      ]);
      reply.status(200).send({ success: true, data: { items, pendingCount }, requestId: request.id });
    },
  );

  // The pharmacy's payment screenshot. Authenticated like everything else here, so the portal
  // fetches it with its Bearer token and shows it from a blob URL.
  app.get(
    '/v1/admin/renewal-requests/:requestId/proof',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { requestId } = requestIdParamSchema.parse(request.params);
      const row = await db.db.get<{ proof_path: string | null }>(
        'SELECT proof_path FROM license_renewal_requests WHERE id = ?',
        requestId,
      );
      const proof = row?.proof_path ? openProof(renewalProofDir, row.proof_path) : null;
      if (!proof) throw AppError.notFound('No proof was attached to this request');
      reply
        .header('Content-Type', proof.mime)
        .header('Content-Disposition', 'inline')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, no-store');
      return reply.send(proof.stream);
    },
  );

  app.post(
    '/v1/admin/renewal-requests/:requestId/approve',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { requestId } = requestIdParamSchema.parse(request.params);
      const result = await approveRenewalRequest(db.pool, requestId, request.auth!.sub);
      // Post-commit, same as the direct renew above.
      invalidateLicenseCache(result.tenantId);
      void notifyPharmacyOfDecision(db.db, createRenewalMailer(db.db, platform, request.log), result.tenantId, {
        status: 'APPROVED',
      }).catch((error: unknown) => request.log.error({ err: error }, 'Renewal approval notification failed'));
      reply.status(200).send({ success: true, data: result, requestId: request.id });
    },
  );

  app.post(
    '/v1/admin/renewal-requests/:requestId/reject',
    { preHandler: [authenticate, requireTenantManage] },
    async (request, reply) => {
      const { requestId } = requestIdParamSchema.parse(request.params);
      const body = rejectRenewalRequestSchema.parse(request.body);
      const rejected = await rejectRenewalRequest(db.pool, requestId, request.auth!.sub, body.reason);
      void notifyPharmacyOfDecision(db.db, createRenewalMailer(db.db, platform, request.log), rejected.tenantId, {
        status: 'REJECTED',
        reason: body.reason,
      }).catch((error: unknown) => request.log.error({ err: error }, 'Renewal rejection notification failed'));
      reply.status(200).send({ success: true, data: { id: requestId }, requestId: request.id });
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
