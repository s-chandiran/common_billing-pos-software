import type { FastifyInstance, FastifyRequest } from 'fastify';
import { DomainError } from '@retail-pos/domain-core';
import { confirmPurchaseUploadSchema, updatePurchaseInvoiceItemsSchema } from '@retail-pos/shared-validation';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { PurchasesRepository } from '../infrastructure/database/repositories/purchases.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { PurchasesService } from '../application/purchases.service.js';
import {
  buildSample,
  SAMPLE_CONTENT_TYPES,
  SAMPLE_FORMATS,
  type SampleFormat,
} from '../infrastructure/invoice-file/invoice-samples.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import { AppError } from '../shared/errors/app-error.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

function mapDomainError(err: unknown): never {
  if (err instanceof DomainError) throw err;
  // purchases.repository.ts throws plain Errors with one of these three prefixes instead of a
  // DomainError. Every prefix must be handled here, or the unmatched ones fall through to
  // Fastify's generic error handler, which turns them into an opaque "An unexpected error
  // occurred" 500 — exactly what happened in production for a VALIDATION_ERROR: barcode
  // collision and a NOT_FOUND: invoice, neither of which was mapped before this fix.
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.startsWith('CONFLICT:')) {
    throw AppError.conflict(msg.slice('CONFLICT:'.length).trim());
  }
  if (msg.startsWith('NOT_FOUND:')) {
    throw AppError.notFound(msg.slice('NOT_FOUND:'.length).trim());
  }
  if (msg.startsWith('VALIDATION_ERROR:')) {
    throw AppError.validation(msg.slice('VALIDATION_ERROR:'.length).trim());
  }
  throw err;
}

export async function registerPurchasesRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  uploadDir: string,
  licenseEnforcementDisabled = false,
): Promise<void> {
  const repo = new PurchasesRepository(db.db, db.pool);
  const service = new PurchasesService(repo, uploadDir);

  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
    licenseEnforcementDisabled,
  );

  const shopId = requireShopId;
  const userId = (request: { auth?: { sub: string } }) => request.auth?.sub ?? '';

  app.post(
    '/v1/purchases/import/upload',
    { preHandler: [...protectedPreHandlers, authorize('purchases.create')] },
    async (request, reply) => {
      // Read every part so the optional `qr` text field works whichever order the client sends it.
      let buffer: Buffer | null = null;
      let fileName = '';
      let mimeType = '';
      let qrText: string | null = null;
      for await (const part of request.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file') {
            part.file.resume();
            continue;
          }
          try {
            buffer = await part.toBuffer();
          } catch {
            throw AppError.validation('The file must be 10MB or smaller');
          }
          fileName = part.filename;
          mimeType = part.mimetype;
        } else if (part.fieldname === 'qr') {
          // Advisory only: an oversized value is dropped by the parser, never an error.
          qrText = String(part.value ?? '').slice(0, 8192);
        }
      }
      if (!buffer) {
        throw AppError.validation('Invoice file is required (multipart field "file")');
      }

      try {
        const result = await service.upload({
          shopId: shopId(request),
          fileName,
          mimeType,
          buffer,
          qrText,
        });
        reply.status(201).send({ success: true, data: result, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  app.get(
    '/v1/purchases/import/samples/:format',
    { preHandler: [...protectedPreHandlers, authorize('purchases.create')] },
    async (request, reply) => {
      const { format } = request.params as { format: string };
      if (!(SAMPLE_FORMATS as string[]).includes(format)) {
        throw AppError.notFound('Sample not found');
      }
      const sampleFormat = format as SampleFormat;
      const file = await buildSample(sampleFormat);
      reply
        .header('Content-Type', SAMPLE_CONTENT_TYPES[sampleFormat])
        .header('Content-Disposition', `attachment; filename="sample-purchase-invoice.${sampleFormat}"`)
        .header('Cache-Control', 'no-store')
        .send(file);
    },
  );

  app.post(
    '/v1/purchases/import/confirm',
    { preHandler: [...protectedPreHandlers, authorize('purchases.create')] },
    async (request, reply) => {
      const uploaded = await readConfirmUpload(request);
      const body = confirmPurchaseUploadSchema.parse(uploaded.payload);
      try {
        const result = await service.confirmUpload({
          shopId: shopId(request),
          userId: userId(request),
          fileName: uploaded.fileName,
          mimeType: uploaded.mimeType,
          buffer: uploaded.buffer,
          body,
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

async function readConfirmUpload(request: FastifyRequest): Promise<{
  buffer: Buffer;
  fileName: string;
  mimeType: string;
  payload: unknown;
}> {
  let buffer: Buffer | null = null;
  let fileName = '';
  let mimeType = '';
  let payloadRaw: string | null = null;

  for await (const part of request.parts()) {
    if (part.type === 'file') {
      if (part.fieldname !== 'file') {
        part.file.resume();
        continue;
      }
      try {
        buffer = await part.toBuffer();
      } catch {
        throw AppError.validation('The file must be 10MB or smaller');
      }
      fileName = part.filename;
      mimeType = part.mimetype;
    } else if (part.fieldname === 'payload') {
      payloadRaw = String(part.value ?? '');
    }
  }

  if (!buffer) {
    throw AppError.validation('Invoice file is required (multipart field "file")');
  }
  if (!payloadRaw) {
    throw AppError.validation('Reviewed invoice is required (multipart field "payload")');
  }
  let payload: unknown;
  try {
    payload = JSON.parse(payloadRaw) as unknown;
  } catch {
    throw AppError.validation('Reviewed invoice payload is not valid JSON');
  }
  return { buffer, fileName, mimeType, payload };
}
