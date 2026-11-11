import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import QRCode from 'qrcode';
import type { ServerConfig } from '../config/index.js';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { SqliteCatalogRepository } from '../infrastructure/database/repositories/catalog.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import {
  createScanSession,
  touchSessionForPhone,
  recordScan,
  pollEvents,
  closeSession,
} from '../application/phone-scan.service.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

const sessionIdParamSchema = z.object({ id: z.string().min(1) });
const tokenQuerySchema = z.object({ t: z.string().min(1) });
// 512 to match productSearchSchema.barcode: a product-QR link is ~375 chars; recordScan compacts it
// to <= 255 before it is stored.
const scanBodySchema = z.object({ code: z.string().trim().min(1).max(512) });
const eventsQuerySchema = z.object({ afterId: z.coerce.number().int().min(0).default(0) });

/** Same "phone opens a QR" origin rule as qr.routes.ts's qrBaseUrl() — PUBLIC_BASE_URL
 *  wins, never config.host (a bind address; see that file for the full SEC-05 story). */
function scanBaseUrl(config: ServerConfig, request: FastifyRequest): string {
  if (config.publicBaseUrl) return config.publicBaseUrl;
  return `${request.protocol}://${request.host}`;
}

export async function registerPhoneScanRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  config: ServerConfig,
  jwtSecret: string,
): Promise<void> {
  const catalogRepo = new SqliteCatalogRepository(db.db, db.pool);
  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
    config.licenseEnforcementDisabled,
  );
  // Same gate as searching a product for the cart (catalog.routes.ts) — this is part of
  // building a bill, not a standing admin feature, so no new permission was added.
  const requireSalesCreate = authorize('sales.create');

  app.post(
    '/v1/scanner/sessions',
    { preHandler: [...protectedPreHandlers, requireSalesCreate] },
    async (request, reply) => {
      const shopId = requireShopId(request);
      const result = await createScanSession(db.pool, {
        shopId,
        terminalId: request.auth?.terminalId ?? null,
        userId: request.auth?.sub ?? null,
      });
      const phoneUrl = `${scanBaseUrl(config, request)}/scan/${result.id}?t=${encodeURIComponent(result.token)}`;
      const qrDataUrl = await QRCode.toDataURL(phoneUrl);
      reply.status(201).send({
        success: true,
        data: { id: result.id, expiresAt: result.expiresAt, phoneUrl, qrDataUrl },
        requestId: request.id,
      });
    },
  );

  // Public: no JWT. The `t` query token is the credential — same trust model as the
  // product qr-view page in qr.routes.ts. Rate-limited per session id so a leaked/guessed
  // link can't be hammered.
  app.get(
    '/v1/scanner/sessions/:id/phone-info',
    {
      config: {
        rateLimit: {
          max: 30,
          timeWindow: '1 minute',
          keyGenerator: (request) => `${request.ip}:${(request.params as { id?: string }).id ?? ''}`,
        },
      },
    },
    async (request, reply) => {
      const { id } = sessionIdParamSchema.parse(request.params);
      const { t } = tokenQuerySchema.parse(request.query);
      const info = await touchSessionForPhone(db.db, { id, token: t });
      reply.send({ success: true, data: info, requestId: request.id });
    },
  );

  // Public: every code the phone's camera decodes, or types manually and sends.
  app.post(
    '/v1/scanner/sessions/:id/scan',
    {
      config: {
        rateLimit: {
          max: 60,
          timeWindow: '1 minute',
          // Body isn't parsed yet at the default 'onRequest' hook, but the keyGenerator
          // here only reads params (already resolved from the URL) — no preHandler needed.
          keyGenerator: (request) => `${request.ip}:${(request.params as { id?: string }).id ?? ''}`,
        },
      },
    },
    async (request, reply) => {
      const { id } = sessionIdParamSchema.parse(request.params);
      const { t } = tokenQuerySchema.parse(request.query);
      const { code } = scanBodySchema.parse(request.body ?? {});
      const result = await recordScan(db.pool, catalogRepo, { id, token: t, code });
      reply.send({ success: true, data: result, requestId: request.id });
    },
  );

  app.get(
    '/v1/scanner/sessions/:id/events',
    { preHandler: [...protectedPreHandlers, requireSalesCreate] },
    async (request, reply) => {
      const { id } = sessionIdParamSchema.parse(request.params);
      const { afterId } = eventsQuerySchema.parse(request.query);
      const result = await pollEvents(db.db, { id, shopId: requireShopId(request), afterId });
      reply.send({ success: true, data: result, requestId: request.id });
    },
  );

  app.post(
    '/v1/scanner/sessions/:id/close',
    { preHandler: [...protectedPreHandlers, requireSalesCreate] },
    async (request, reply) => {
      const { id } = sessionIdParamSchema.parse(request.params);
      await closeSession(db.db, { id, shopId: requireShopId(request) });
      reply.send({ success: true, data: { closed: true }, requestId: request.id });
    },
  );
}
