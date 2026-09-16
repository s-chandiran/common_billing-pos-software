import type { FastifyInstance } from 'fastify';
import { DomainError } from '@retail-pos/domain-core';
import { updatePurchaseInvoiceItemsSchema } from '@retail-pos/shared-validation';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { PurchasesRepository } from '../infrastructure/database/repositories/purchases.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { PurchasesService } from '../application/purchases.service.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import { AppError } from '../shared/errors/app-error.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

function mapDomainError(err: unknown): never {
  if (err instanceof DomainError) throw err;
  const msg = String(err);
  if (msg.includes('CONFLICT:')) {
    throw AppError.conflict(msg.replace('CONFLICT:', '').trim());
  }
  throw err;
}

export async function registerPurchasesRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  uploadDir: string,
): Promise<void> {
  const repo = new PurchasesRepository(db.db, db.pool);
  const service = new PurchasesService(repo, uploadDir);

  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
  );

  const shopId = requireShopId;
  const userId = (request: { auth?: { sub: string } }) => request.auth?.sub ?? '';

  app.post(
    '/v1/purchases/import/upload',
    { preHandler: [...protectedPreHandlers, authorize('purchases.create')] },
    async (request, reply) => {
      const file = await request.file();
      if (!file) {
        throw AppError.validation('PDF file is required (multipart field "file")');
      }

      let buffer: Buffer;
      try {
        buffer = await file.toBuffer();
      } catch {
        throw AppError.validation('PDF must be 10MB or smaller');
      }

      try {
        const result = await service.upload({
          shopId: shopId(request),
          userId: userId(request),
          fileName: file.filename,
          mimeType: file.mimetype,
          buffer,
        });
        reply.status(201).send({ success: true, data: result, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  app.get(
    '/v1/purchases/import',
    { preHandler: [...protectedPreHandlers, authorize('purchases.create')] },
    async (request, reply) => {
      const query = request.query as { page?: string; pageSize?: string };
      const page = Number.parseInt(query.page ?? '1', 10) || 1;
      const pageSize = Number.parseInt(query.pageSize ?? '10', 10) || 10;
      const result = await service.listInvoices(shopId(request), page, pageSize);
      reply.send({ success: true, data: result, requestId: request.id });
    },
  );

  app.get(
    '/v1/purchases/import/:id',
    { preHandler: [...protectedPreHandlers, authorize('purchases.create')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      try {
        const result = await service.getInvoice(shopId(request), id);
        reply.send({ success: true, data: result, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  app.put(
    '/v1/purchases/import/:id/items',
    { preHandler: [...protectedPreHandlers, authorize('purchases.create')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = updatePurchaseInvoiceItemsSchema.parse(request.body);
      try {
        const result = await service.updateItems(shopId(request), id, body);
        reply.send({ success: true, data: result, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  app.post(
    '/v1/purchases/import/:id/confirm',
    { preHandler: [...protectedPreHandlers, authorize('purchases.create')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      try {
        const result = await service.confirm(shopId(request), id, userId(request));
        reply.send({ success: true, data: result, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );
}
