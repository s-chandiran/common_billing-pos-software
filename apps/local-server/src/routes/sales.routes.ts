import type { FastifyInstance } from 'fastify';
import { SalesService } from '@retail-pos/domain-core';
import { allocateFefo } from '@retail-pos/domain-pharmacy';
import {
  createReturnSchema,
  createSaleSchema,
  saleSearchSchema,
  voidSaleSchema,
} from '@retail-pos/shared-validation';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqliteSalesRepository } from '../infrastructure/database/repositories/sales.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { SqliteCatalogRepository } from '../infrastructure/database/repositories/catalog.repository.js';
import { buildReorderPreview } from '../application/sale-reorder.service.js';
import { hashReturnRequest, hashSaleRequest, hashVoidRequest } from '../infrastructure/sales/request-hash.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import { loadInvoiceView as loadInvoiceViewFor } from '../application/invoice-view.service.js';
import { kick as kickNotifications } from '../application/notification-dispatcher.js';
import { AppError } from '../shared/errors/app-error.js';
import { buildInvoicePdf } from '../infrastructure/pdf/invoice-pdf.js';
import { buildInvoiceHtml } from '../infrastructure/receipt/invoice-html.js';
import { buildReceiptHtml } from '../infrastructure/receipt/receipt-html.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';
import { createRequireRegisteredTerminal } from '../shared/middleware/terminal-key.middleware.js';

export async function registerSalesRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  shopLogoDir: string,
  licenseEnforcementDisabled = false,
): Promise<void> {
  const salesRepo = new SqliteSalesRepository(db.db, db.pool);
  const catalogRepo = new SqliteCatalogRepository(db.db, db.pool);
  const salesService = new SalesService({
    salesRepo,
    allocateFefo: (batches, requestedQty, today) =>
      allocateFefo(
        batches.map((b) => ({
          id: b.id,
          productId: b.productId,
          batchNumber: b.batchNumber,
          expiryDate: b.expiryDate,
          quantity: b.quantity,
          sellingPricePaise: b.sellingPricePaise,
        })),
        requestedQty,
        today,
      ),
  });

  const requireRegisteredTerminal = createRequireRegisteredTerminal(db.db);
  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
    licenseEnforcementDisabled,
  );

  // Every renderer of a bill — the A4 PDF, its HTML twin, the 80mm slip, and the
  // PDF the notification dispatcher attaches to a WhatsApp message — goes through
  // one loader, so they cannot drift apart on totals or patient fields. It lives in
  // application/invoice-view.service.ts because the dispatcher needs it too and must
  // not reach into a route closure.
  const loadInvoiceView = (shopId: string, saleId: string) =>
    loadInvoiceViewFor(db.db, salesRepo, shopLogoDir, shopId, saleId);

  const notificationDeps = {
    db: db.db,
    log: app.log,
    loadInvoiceView,
  };

  // Bill list behind the Sales screen. Gated on `sales.view` — the same
  // permission as the invoice/receipt routes below, so anything the list shows
  // can actually be opened from it (a CASHIER has sales.view but not
  // reports.view, and must still be able to reprint their own bills).
  app.get(
    '/v1/sales',
    { preHandler: [...protectedPreHandlers, authorize('sales.view')] },
    async (request, reply) => {
      const query = saleSearchSchema.parse(request.query);
      const { rows, total } = await salesRepo.listSales(requireShopId(request), {
        ...(query.q ? { q: query.q } : {}),
        ...(query.from ? { from: query.from } : {}),
        ...(query.to ? { to: query.to } : {}),
        ...(query.status ? { status: query.status } : {}),
        ...(query.customerId ? { customerId: query.customerId } : {}),
        limit: query.pageSize,
        offset: (query.page - 1) * query.pageSize,
      });

      reply.send({
        success: true,
        data: { items: rows, page: query.page, pageSize: query.pageSize, total },
        requestId: request.id,
      });
    },
  );

  app.post(
    '/v1/sales',
    { preHandler: [...protectedPreHandlers, authorize('sales.create'), requireRegisteredTerminal] },
    async (request, reply) => {
      const body = createSaleSchema.parse(request.body);
      const requestHash = hashSaleRequest(body);

      const sale = await salesService.createSale({
        shopId: requireShopId(request),
        // Derived from the verified X-Terminal-Key — never from the token's login default or the body.
        terminalId: request.terminal!.id,
        clientTransactionId: body.clientTransactionId,
        requestHash,
        createdBy: request.auth?.sub ?? null,
        items: body.items.map((item) => ({
          productId: item.productId,
          quantity: item.quantity,
          ...(item.unitPricePaise !== undefined ? { unitPricePaise: item.unitPricePaise } : {}),
          ...(item.discountPaise !== undefined ? { discountPaise: item.discountPaise } : {}),
          ...(item.batchId !== undefined ? { batchId: item.batchId } : {}),
        })),
        payments: body.payments,
        ...(body.storeCreditAppliedPaise !== undefined
          ? { storeCreditAppliedPaise: body.storeCreditAppliedPaise }
          : {}),
        ...(body.loyaltyPointsRedeemed !== undefined
          ? { loyaltyPointsRedeemed: body.loyaltyPointsRedeemed }
          : {}),
        ...(body.customerId !== undefined ? { customerId: body.customerId } : {}),
        ...(body.reorderSourceSaleId !== undefined ? { reorderSourceSaleId: body.reorderSourceSaleId } : {}),
        ...(body.appendToSaleId !== undefined ? { appendToSaleId: body.appendToSaleId } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
        ...(body.doctorName !== undefined ? { doctorName: body.doctorName } : {}),
        ...(body.patientName !== undefined ? { patientName: body.patientName } : {}),
        ...(body.patientAge !== undefined ? { patientAge: body.patientAge } : {}),
        ...(body.patientAddress !== undefined ? { patientAddress: body.patientAddress } : {}),
        ...(body.patientPhone !== undefined ? { patientPhone: body.patientPhone } : {}),
      });

      // Post-commit, fire-and-forget: the sale is already durable at this point, and
      // kick() neither throws nor is awaited, so a dead WhatsApp provider cannot slow
      // the Charge button or change this response. Retrying POST /v1/sales is also safe
      // — the sale is keyed by clientTransactionId and the outbox row by event_key.
      kickNotifications(notificationDeps);

      reply.status(201).send({ success: true, data: sale, requestId: request.id });
    },
  );

  app.post(
    '/v1/sales/:id/returns',
    { preHandler: [...protectedPreHandlers, authorize('sales.return'), requireRegisteredTerminal] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = createReturnSchema.parse(request.body);
      const requestHash = hashReturnRequest(body);

      const result = await salesService.returnSale({
        shopId: requireShopId(request),
        saleId: id,
        clientTransactionId: body.clientTransactionId,
        requestHash,
        createdBy: request.auth?.sub ?? null,
        reason: body.reason ?? null,
        items: body.items,
        refundMethod: body.refundMethod,
      });

      reply.status(201).send({ success: true, data: result, requestId: request.id });
    },
  );

  app.post(
    '/v1/sales/:id/void',
    { preHandler: [...protectedPreHandlers, authorize('sales.void'), requireRegisteredTerminal] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = voidSaleSchema.parse(request.body);
      const requestHash = hashVoidRequest(body);

      const result = await salesService.voidSale({
        shopId: requireShopId(request),
        saleId: id,
        clientTransactionId: body.clientTransactionId,
        requestHash,
        createdBy: request.auth?.sub ?? null,
        reason: body.reason ?? null,
      });

      reply.status(201).send({ success: true, data: result, requestId: request.id });
    },
  );

  app.get(
    '/v1/sales/:id',
    { preHandler: [...protectedPreHandlers, authorize('sales.view')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const sale = await salesRepo.findSaleDetail(requireShopId(request), id);
      if (!sale) throw AppError.notFound('Sale not found');
      reply.send({ success: true, data: sale, requestId: request.id });
    },
  );

  // Reorder preview (docs/domain/sale-reorder.md). Gated on `sales.create`, like product
  // search: it returns today's products for the POS cart, and a CASHIER has no
  // `products.view`. Read-only; the source bill is only looked up `shop_id = ? AND id = ?`.
  app.get(
    '/v1/sales/:id/reorder-preview',
    { preHandler: [...protectedPreHandlers, authorize('sales.create')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const preview = await buildReorderPreview(salesRepo, catalogRepo, requireShopId(request), id);
      if (!preview) throw AppError.notFound('Sale not found');
      reply.send({ success: true, data: preview, requestId: request.id });
    },
  );

  app.get(
    '/v1/sales/:id/invoice.pdf',
    { preHandler: [...protectedPreHandlers, authorize('sales.view')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { download } = request.query as { download?: string };
      const view = await loadInvoiceView(requireShopId(request), id);

      const pdfBuffer = await buildInvoicePdf(view);

      // `?download=1` flips the browser from "render it in the viewer" to "save
      // it as a file" — the Download PDF button asks for the latter, while the
      // bare route stays viewable for anything that just wants to look at it.
      const disposition = download === '1' ? 'attachment' : 'inline';
      reply
        .header('Content-Disposition', `${disposition}; filename="${view.invoiceNumber}.pdf"`)
        .type('application/pdf')
        .send(pdfBuffer);
    },
  );

  // The printable HTML twin of the PDF above — same A4 page, handed to the
  // browser's print dialog. This is what the Print button loads; the PDF route
  // stays the download/archive format.
  app.get(
    '/v1/sales/:id/invoice.html',
    { preHandler: [...protectedPreHandlers, authorize('sales.view')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const view = await loadInvoiceView(requireShopId(request), id);

      reply.type('text/html; charset=utf-8').send(buildInvoiceHtml(view));
    },
  );

  // The 80mm thermal-roll slip — a different document, for roll printers.
  app.get(
    '/v1/sales/:id/receipt.html',
    { preHandler: [...protectedPreHandlers, authorize('sales.view')] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const view = await loadInvoiceView(requireShopId(request), id);

      reply.type('text/html; charset=utf-8').send(buildReceiptHtml(view));
    },
  );
}
