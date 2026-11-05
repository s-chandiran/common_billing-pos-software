import type { FastifyInstance } from 'fastify';
import { InventoryService } from '@retail-pos/domain-core';
import { adjustmentSchema, openingStockSchema, writeOffSchema } from '@retail-pos/shared-validation';
import { z } from 'zod';
import { StockWriteOffService } from '../application/stock-write-off.service.js';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqliteInventoryRepository } from '../infrastructure/database/repositories/inventory.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

export async function registerInventoryRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  licenseEnforcementDisabled = false,
): Promise<void> {
  const inventoryRepo = new SqliteInventoryRepository(db.db, db.pool);
  const inventoryService = new InventoryService({ inventoryRepo });
  const writeOffService = new StockWriteOffService(db.pool);

  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
    licenseEnforcementDisabled,
  );

  const shopId = requireShopId;
  const userId = (request: { auth?: { sub: string } }) => request.auth?.sub ?? null;

  app.get(
    '/v1/inventory/stock',
    { preHandler: [...protectedPreHandlers, authorize('inventory.view')] },
    async (request, reply) => {
      const stock = await inventoryService.listStock(shopId(request));
      reply.send({ success: true, data: stock, requestId: request.id });
    },
  );

  app.get(
    '/v1/inventory/products/:productId/movements',
    { preHandler: [...protectedPreHandlers, authorize('inventory.view')] },
    async (request, reply) => {
      const { productId } = request.params as { productId: string };
      const movements = await inventoryService.listMovements(shopId(request), productId);
      reply.send({ success: true, data: movements, requestId: request.id });
    },
  );

  app.post(
    '/v1/inventory/opening-stock',
    { preHandler: [...protectedPreHandlers, authorize('inventory.adjust')] },
    async (request, reply) => {
      const body = openingStockSchema.parse(request.body);
      const movement = await inventoryService.addOpeningStock({
        shopId: shopId(request),
        productId: body.productId,
        quantity: body.quantity,
        batchId: body.batchId ?? null,
        notes: body.notes ?? null,
        createdBy: userId(request),
      });
      reply.status(201).send({ success: true, data: movement, requestId: request.id });
    },
  );

  app.post(
    '/v1/inventory/adjustments',
    { preHandler: [...protectedPreHandlers, authorize('inventory.adjust')] },
    async (request, reply) => {
      const body = adjustmentSchema.parse(request.body);
      const movement = await inventoryService.adjustStock({
        shopId: shopId(request),
        productId: body.productId,
        direction: body.direction,
        quantity: body.quantity,
        batchId: body.batchId ?? null,
        notes: body.notes ?? null,
        createdBy: userId(request),
      });
      reply.status(201).send({ success: true, data: movement, requestId: request.id });
    },
  );

  // Expiry / damage write-off (docs/domain/batch-integrity.md section 10.1). Idempotent by
  // clientRequestId: a repeat answers 200 with the first record and deducts nothing more.
  app.post(
    '/v1/inventory/batches/:batchId/write-off',
    { preHandler: [...protectedPreHandlers, authorize('inventory.adjust')] },
    async (request, reply) => {
      const { batchId } = z.object({ batchId: z.string().min(1).max(64) }).parse(request.params);
      const body = writeOffSchema.parse(request.body);
      const result = await writeOffService.writeOff({
        shopId: shopId(request),
        batchId,
        quantity: body.quantity,
        reasonCode: body.reasonCode,
        notes: body.notes ?? null,
        clientRequestId: body.clientRequestId,
        createdBy: userId(request),
      });
      reply
        .status(result.replayed ? 200 : 201)
        .send({ success: true, data: result.record, requestId: request.id });
    },
  );

  app.get(
    '/v1/inventory/write-offs',
    { preHandler: [...protectedPreHandlers, authorize('inventory.view')] },
    async (request, reply) => {
      const q = z
        .object({
          batchId: z.string().min(1).max(64).optional(),
          productId: z.string().min(1).max(64).optional(),
          page: z.coerce.number().int().min(1).default(1),
          pageSize: z.coerce.number().int().min(1).max(100).default(25),
        })
        .parse(request.query);
      const result = await writeOffService.list(shopId(request), q);
      reply.send({
        success: true,
        data: result.items,
        meta: { page: q.page, pageSize: q.pageSize, total: result.total },
        requestId: request.id,
      });
    },
  );

  // Internal reconciliation endpoint — admin only via wildcard permission
  app.get(
    '/v1/inventory/products/:productId/reconcile',
    { preHandler: [...protectedPreHandlers, authorize('inventory.view')] },
    async (request, reply) => {
      const { productId } = request.params as { productId: string };
      const result = await inventoryService.reconcileProduct(shopId(request), productId);
      reply.send({ success: true, data: result, requestId: request.id });
    },
  );
}
