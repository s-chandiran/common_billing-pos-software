import type { FastifyInstance } from 'fastify';
import { CatalogService, DomainError } from '@retail-pos/domain-core';
import { validateBatchExpiryDate } from '@retail-pos/domain-pharmacy';
import {
  createBatchSchema,
  createCategorySchema,
  createProductSchema,
  pharmacyImportSchema,
  assignLabelBarcodesSchema,
  productListQuerySchema,
  productSearchSchema,
  updateBatchSchema,
  updateProductSchema,
} from '@retail-pos/shared-validation';
import { saleRateAboveMrp, toPaise, unitFromPack } from '@retail-pos/shared-utils';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqliteCatalogRepository } from '../infrastructure/database/repositories/catalog.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import { parseProductPdf } from '../application/product-pdf-import.js';
import { AppError } from '../shared/errors/app-error.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

// "10 TABLET" -> unitsPerPack=15 -> "15 TABLET". Keeps whatever unit word the pharmacy already
// typed (TAB, TABLET, ML, CAP, ...) and only swaps the leading count, so changing a batch's
// Units per pack keeps the catalog's Pack label text in step instead of going stale. A label with
// no leading number, or no label at all, is left to the existing fallback below the call site.
function deriveUpdatedPackLabel(existingPackSize: string | null, unitsPerPack: number): string | null {
  if (!existingPackSize) return null;
  const match = existingPackSize.match(/^(\d+(?:\.\d+)?)\s*(.*)$/);
  if (!match) return existingPackSize;
  const [, , unitWord] = match;
  return unitWord ? `${unitsPerPack} ${unitWord}` : String(unitsPerPack);
}

function mapDomainError(err: unknown): never {
  if (err instanceof DomainError) throw err;
  // Mirrors purchases.routes.ts's mapDomainError: a repository throwing a plain Error with one
  // of these three prefixes must have all three handled here, or an unmatched prefix falls
  // through to Fastify's generic handler as an opaque 500 instead of the real message/status.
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

export async function registerCatalogRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  licenseEnforcementDisabled = false,
): Promise<void> {
  const catalogRepo = new SqliteCatalogRepository(db.db, db.pool);
  const catalogService = new CatalogService({
    catalogRepo,
    validateExpiryDate: validateBatchExpiryDate,
  });

  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
    licenseEnforcementDisabled,
  );

  const shopId = requireShopId;

  // --- Categories ---
  app.get(
    '/v1/categories',
    { preHandler: [...protectedPreHandlers, authorize('products.view')] },
    async (request, reply) => {
      const categories = await catalogService.listCategories(shopId(request));
      reply.send({ success: true, data: categories, requestId: request.id });
    },
  );

  app.post(
    '/v1/categories',
    { preHandler: [...protectedPreHandlers, authorize('products.create')] },
    async (request, reply) => {
      const body = createCategorySchema.parse(request.body);
      try {
        const category = await catalogService.createCategory({
          shopId: shopId(request),
          name: body.name,
          parentId: body.parentId ?? null,
        });
        reply.status(201).send({ success: true, data: category, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  // --- Products ---
  app.get(
    '/v1/products',
    { preHandler: [...protectedPreHandlers, authorize('products.view')] },
    async (request, reply) => {
      const query = productListQuerySchema.parse(request.query);
      const page = query.page;
      const pageSize = query.pageSize;
      const { products, total } = await catalogService.listProducts(shopId(request), {
        limit: pageSize,
        offset: (page - 1) * pageSize,
        ...(query.q ? { q: query.q } : {}),
      });
      reply.send({
        success: true,
        data: { items: products, page, pageSize, total },
        requestId: request.id,
      });
    },
  );

  app.get(
    '/v1/products/label-batches',
    { preHandler: [...protectedPreHandlers, authorize('products.view')] },
    async (request, reply) => {
      const batches = await catalogRepo.listLabelBatches(shopId(request));
      reply.send({ success: true, data: batches, requestId: request.id });
    },
  );

  app.post(
    '/v1/products/label-batches',
    { preHandler: [...protectedPreHandlers, authorize('products.view')] },
    async (request, reply) => {
      const body = assignLabelBarcodesSchema.parse(request.body);
      try {
        const assigned = await catalogRepo.assignLabelBarcodes(shopId(request), body.batchIds);
        reply.send({ success: true, data: assigned, requestId: request.id });
      } catch (err) {
        if (String(err).includes('NOT_FOUND:')) throw AppError.notFound('Batch not found');
        mapDomainError(err);
      }
    },
  );

  app.get(
    '/v1/products/search',
    { preHandler: [...protectedPreHandlers, authorize('sales.create')] },
    async (request, reply) => {
      const query = productSearchSchema.parse(request.query);
      if (!query.q && !query.barcode) {
        throw AppError.validation('Provide q or barcode query parameter');
      }
      try {
        // matchMode rides in `meta`, never in `data` — callers that only read the product
        // array (searchByBarcode, tests) keep working unchanged.
        const { products, matchMode } = await catalogService.searchProducts(shopId(request), {
          ...(query.q ? { q: query.q } : {}),
          ...(query.barcode ? { barcode: query.barcode } : {}),
          ...(query.limit ? { limit: query.limit } : {}),
        });
        reply.send({ success: true, data: products, meta: { matchMode }, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  app.get(
    '/v1/products/:id',
    { preHandler: [...protectedPreHandlers, authorize('products.view')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      try {
        const product = await catalogService.getProduct(shopId(request), id);
        reply.send({ success: true, data: product, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  app.post(
    '/v1/products/import/pdf',
    { preHandler: [...protectedPreHandlers, authorize('products.create')] },
    async (request, reply) => {
      const file = await request.file();
      if (!file) {
        throw AppError.validation('PDF file is required (multipart field "file")');
      }

      const isPdf =
        file.mimetype === 'application/pdf' || file.filename.toLowerCase().endsWith('.pdf');
      if (!isPdf) {
        throw AppError.validation('Only PDF invoices can be imported');
      }

      let buffer: Buffer;
      try {
        buffer = await file.toBuffer();
      } catch {
        throw AppError.validation('PDF must be 10MB or smaller');
      }

      try {
        const parsed = await parseProductPdf(buffer);
        const summary = await catalogService.importPharmacyLines(shopId(request), parsed.lines);
        reply.status(201).send({
          success: true,
          data: {
            ...summary,
            parseWarnings: parsed.warnings,
            linesSkipped: parsed.linesSkipped,
            linesFound: parsed.linesFound,
          },
          requestId: request.id,
        });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  app.post(
    '/v1/products/import',
    { preHandler: [...protectedPreHandlers, authorize('products.create')] },
    async (request, reply) => {
      const lines = pharmacyImportSchema.parse(request.body);
      try {
        const summary = await catalogService.importPharmacyLines(
          shopId(request),
          lines.map((line) => ({
            name: line.name,
            batchNumber: line.batchNumber,
            expiryDate: line.expiryDate,
            mrpPaise: toPaise(line.mrp),
            purchasePricePaise: toPaise(line.saleRate),
            sellingPricePaise: toPaise(line.sellingPrice ?? line.mrp),
            quantity: line.quantity,
            ...(line.freeQuantity ? { freeQuantity: line.freeQuantity } : {}),
            ...(line.hsnCode ? { hsnCode: line.hsnCode } : {}),
            ...(line.packSize ? { packSize: line.packSize } : {}),
            ...(line.unitsPerPack !== undefined ? { unitsPerPack: line.unitsPerPack } : {}),
            ...(line.gstRatePercent !== undefined ? { gstRatePercent: line.gstRatePercent } : {}),
          })),
        );
        reply.status(201).send({ success: true, data: summary, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  app.post(
    '/v1/products',
    { preHandler: [...protectedPreHandlers, authorize('products.create')] },
    async (request, reply) => {
      const body = createProductSchema.parse(request.body);
      try {
        const product = await catalogService.createProduct({
          shopId: shopId(request),
          categoryId: body.categoryId ?? null,
          name: body.name,
          sku: body.sku ?? null,
          sellingPricePaise: body.sellingPricePaise,
          ...(body.barcodes ? { barcodes: body.barcodes } : {}),
          ...(body.isPharmacy !== undefined ? { isPharmacy: body.isPharmacy } : {}),
          ...(body.gstRatePercent !== undefined ? { gstRatePercent: body.gstRatePercent } : {}),
          ...(body.hsnCode !== undefined ? { hsnCode: body.hsnCode } : {}),
          ...(body.packSize !== undefined ? { packSize: body.packSize } : {}),
          ...(body.medicine
            ? {
                medicine: {
                  genericName: body.medicine.genericName ?? null,
                  manufacturer: body.medicine.manufacturer ?? null,
                  composition: body.medicine.composition ?? null,
                  prescriptionRequired: body.medicine.prescriptionRequired ?? false,
                  drugSchedule: body.medicine.drugSchedule ?? 'NONE',
                },
              }
            : {}),
        });
        reply.status(201).send({ success: true, data: product, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  app.delete(
    '/v1/products/:id',
    { preHandler: [...protectedPreHandlers, authorize('products.update')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      try {
        const deleted = await catalogRepo.deleteProduct(shopId(request), id);
        if (!deleted) throw new DomainError('NOT_FOUND', 'Product not found');
        reply.send({ success: true, data: { id }, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  app.patch(
    '/v1/products/:id',
    { preHandler: [...protectedPreHandlers, authorize('products.update')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = updateProductSchema.parse(request.body);
      const updatedAt = new Date().toISOString();
      try {
        const patch: Parameters<typeof catalogRepo.updateProduct>[2] = {};
        if (body.name !== undefined) patch.name = body.name;
        if (body.sku !== undefined) patch.sku = body.sku;
        if (body.categoryId !== undefined) patch.categoryId = body.categoryId;
        if (body.sellingPricePaise !== undefined) patch.sellingPricePaise = body.sellingPricePaise;
        // TODO: no web UI exists yet to edit gstRatePercent from the catalog admin screen —
        // API-level support is complete and correct, wiring a form is future work.
        if (body.gstRatePercent !== undefined) patch.gstRatePercent = body.gstRatePercent;
        if (body.hsnCode !== undefined) patch.hsnCode = body.hsnCode;
        if (body.packSize !== undefined) patch.packSize = body.packSize;
        if (body.isActive !== undefined) patch.isActive = body.isActive;

        const product = await catalogRepo.updateProduct(shopId(request), id, patch, updatedAt);
        if (!product) throw new DomainError('NOT_FOUND', 'Product not found');
        reply.send({ success: true, data: product, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  // --- Batches ---
  // POS batch picker: the product's sellable batches (unexpired, in stock), FEFO order, each pinned
  // like a shelf-sticker scan. Gated like the rest of billing (sales.create), not products.view, so
  // a cashier can use it. A foreign product id is a 404 via getProduct(shopId, …).
  app.get(
    '/v1/products/:productId/sellable-batches',
    { preHandler: [...protectedPreHandlers, authorize('sales.create')] },
    async (request, reply) => {
      const { productId } = request.params as { productId: string };
      await catalogService.getProduct(shopId(request), productId);
      const products = await catalogRepo.listSellableBatchProducts(shopId(request), productId);
      reply.send({ success: true, data: products, requestId: request.id });
    },
  );

  app.get(
    '/v1/products/:productId/batches',
    { preHandler: [...protectedPreHandlers, authorize('products.view')] },
    async (request, reply) => {
      const { productId } = request.params as { productId: string };
      await catalogService.getProduct(shopId(request), productId);
      const batches = await catalogService.listBatches(productId);
      reply.send({ success: true, data: batches, requestId: request.id });
    },
  );

  app.post(
    '/v1/products/:productId/batches',
    { preHandler: [...protectedPreHandlers, authorize('products.create')] },
    async (request, reply) => {
      const { productId } = request.params as { productId: string };
      const body = createBatchSchema.parse(request.body);

      await catalogService.getProduct(shopId(request), productId);

      try {
        const batch = await catalogService.createBatch({
          productId,
          batchNumber: body.batchNumber,
          expiryDate: body.expiryDate,
          purchasePricePaise: body.purchasePricePaise,
          sellingPricePaise: body.sellingPricePaise,
          mrpPaise: body.mrpPaise,
          quantity: body.quantity,
        });
        reply.status(201).send({ success: true, data: batch, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );

  app.patch(
    '/v1/products/:productId/batches/:batchId',
    { preHandler: [...protectedPreHandlers, authorize('products.update')] },
    async (request, reply) => {
      const { productId, batchId } = request.params as { productId: string; batchId: string };
      const body = updateBatchSchema.parse(request.body);

      const product = await catalogService.getProduct(shopId(request), productId);

      try {
        const existing = await catalogRepo.findBatch(batchId);
        if (!existing || existing.productId !== productId) {
          throw new DomainError('NOT_FOUND', 'Batch not found');
        }
        // The per-tablet price is always the current strip price ÷ tablets per strip. A client
        // that still sends the old ÷10 figure after the pack was changed to 12 must not win,
        // and changing the pack size must not rewrite sellingPricePaise.
        const resolvedUnitsPerPack =
          body.unitsPerPack !== undefined ? body.unitsPerPack : existing.unitsPerPack;

        const resolvedSellingPrice = body.sellingPricePaise ?? existing.sellingPricePaise;
        // sellingPricePaise is the ex-GST batch price (docs/domain/gst-on-top-pricing.md) — GST is
        // added and capped at MRP at sale time (addGstCapped()), so there is no ceiling to enforce
        // here: a high ex-GST price simply charges at MRP with a thinner margin.

        const resolvedUnitSellingPrice =
          resolvedUnitsPerPack == null || resolvedUnitsPerPack < 1
            ? null
            : unitFromPack(resolvedSellingPrice, resolvedUnitsPerPack);

        // MRP (docs/domain/pricing-engine.md D3/R6). mrp_pack_paise is the exact strip MRP; the
        // per-tablet mrp_paise the sale path reads is always derived from it here, so the two can
        // never disagree. A strip MRP sent by the client wins; a per-tablet-only edit (older
        // clients) makes the stored strip figure stale, so it is cleared; a tablets-per-strip change
        // re-derives the per-tablet figure from the stored strip MRP, keeping the strip exact.
        const packUnits = resolvedUnitsPerPack != null && resolvedUnitsPerPack >= 1 ? resolvedUnitsPerPack : 1;
        let mrpPatch: { mrpPaise?: number; mrpPackPaise?: number | null } = {};
        if (body.mrpPackPaise !== undefined) {
          mrpPatch = { mrpPackPaise: body.mrpPackPaise, mrpPaise: unitFromPack(body.mrpPackPaise, packUnits) };
        } else if (body.mrpPaise !== undefined) {
          mrpPatch = { mrpPaise: body.mrpPaise, mrpPackPaise: null };
        } else if (body.unitsPerPack !== undefined && existing.mrpPackPaise != null) {
          mrpPatch = { mrpPaise: unitFromPack(existing.mrpPackPaise, packUnits) };
        }

        // R4a (pricing-engine.md): reject a strip sale rate above the strip MRP. Checked only when
        // this save touches the price, MRP or pack size, so an unrelated edit (expiry) on an older
        // batch is never blocked by data it did not change.
        if (body.sellingPricePaise !== undefined || body.mrpPaise !== undefined || body.mrpPackPaise !== undefined || body.unitsPerPack !== undefined) {
          const stripMrpPaise =
            mrpPatch.mrpPackPaise ??
            (mrpPatch.mrpPackPaise === null ? null : existing.mrpPackPaise) ??
            (mrpPatch.mrpPaise ?? existing.mrpPaise) * packUnits;
          if (saleRateAboveMrp(resolvedSellingPrice, stripMrpPaise)) {
            throw new DomainError('VALIDATION_ERROR', 'Sale rate cannot be above MRP. Lower the sale rate or correct the MRP.');
          }
        }

        const updatedAt = new Date().toISOString();
        const batchPatch = {
          ...(body.batchNumber !== undefined ? { batchNumber: body.batchNumber } : {}),
          ...(body.expiryDate !== undefined ? { expiryDate: body.expiryDate } : {}),
          ...(body.purchasePricePaise !== undefined
            ? { purchasePricePaise: body.purchasePricePaise }
            : {}),
          ...(body.sellingPricePaise !== undefined
            ? { sellingPricePaise: body.sellingPricePaise }
            : {}),
          ...mrpPatch,
          unitsPerPack: resolvedUnitsPerPack,
          unitSellingPricePaise: resolvedUnitSellingPrice,
        };
        // Mirror this batch's pricing onto the product row, same as purchases.repository.ts
        // confirm() already does for a MATCHED import line — otherwise the catalog list's
        // Price column (bound to products.selling_price_paise) goes stale the moment a batch
        // is edited directly from this screen. Both writes share one transaction.
        const batch =
          body.sellingPricePaise !== undefined || body.unitsPerPack !== undefined
            ? await catalogRepo.updateBatchAndMirrorProduct(
                shopId(request),
                productId,
                batchId,
                batchPatch,
                {
                  sellingPricePaise: resolvedSellingPrice,
                  unitsPerPack: resolvedUnitsPerPack,
                  unitSellingPricePaise: resolvedUnitSellingPrice,
                  // Pack label is free text (e.g. "10 TABLET"), not read from unitsPerPack — but
                  // leaving its number stale right after the reviewer just changed the real count
                  // reads as "didn't save" on the Products screen. Only touch it when units-per-pack
                  // itself changed, and only swap the leading number.
                  ...(body.unitsPerPack !== undefined && resolvedUnitsPerPack != null
                    ? { packSize: deriveUpdatedPackLabel(product.packSize, resolvedUnitsPerPack) }
                    : {}),
                },
                updatedAt,
              )
            : await catalogRepo.updateBatch(
                shopId(request),
                productId,
                batchId,
                batchPatch,
                updatedAt,
              );
        if (!batch) throw new DomainError('NOT_FOUND', 'Batch not found');

        reply.send({ success: true, data: batch, requestId: request.id });
      } catch (err) {
        mapDomainError(err);
      }
    },
  );
}
