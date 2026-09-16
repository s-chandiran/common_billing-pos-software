import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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
import { hashReturnRequest, hashSaleRequest, hashVoidRequest } from '../infrastructure/sales/request-hash.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import { getShopSettings } from '../application/settings.service.js';
import { buildInvoicePdf, type InvoicePdfData } from '../infrastructure/pdf/invoice-pdf.js';
import { buildInvoiceHtml } from '../infrastructure/receipt/invoice-html.js';
import { buildReceiptHtml } from '../infrastructure/receipt/receipt-html.js';
import { AppError } from '../shared/errors/app-error.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
  requireTerminalId,
} from '../shared/middleware/auth.middleware.js';

const LOGO_EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

function readShopLogoBase64(shopLogoDir: string, logoPath: string | null): string | null {
  if (!logoPath) return null;
  const ext = logoPath.slice(logoPath.lastIndexOf('.')).toLowerCase();
  const mimeType = LOGO_EXT_TO_MIME[ext];
  if (!mimeType) return null;
  try {
    const buffer = readFileSync(resolve(join(shopLogoDir, logoPath)));
    return `data:${mimeType};base64,${buffer.toString('base64')}`;
  } catch {
    return null;
  }
}

export async function registerSalesRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  shopLogoDir: string,
): Promise<void> {
  const salesRepo = new SqliteSalesRepository(db.db, db.pool);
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

  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
  );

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
    { preHandler: [...protectedPreHandlers, authorize('sales.create')] },
    async (request, reply) => {
      const body = createSaleSchema.parse(request.body);
      const requestHash = hashSaleRequest(body);

      const sale = await salesService.createSale({
        shopId: requireShopId(request),
        terminalId: requireTerminalId(request),
        clientTransactionId: body.clientTransactionId,
        requestHash,
        createdBy: request.auth?.sub ?? null,
        items: body.items.map((item) => ({
          productId: item.productId,
          quantity: item.quantity,
          ...(item.unitPricePaise !== undefined ? { unitPricePaise: item.unitPricePaise } : {}),
          ...(item.discountPaise !== undefined ? { discountPaise: item.discountPaise } : {}),
        })),
        payments: body.payments,
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
        ...(body.doctorName !== undefined ? { doctorName: body.doctorName } : {}),
        ...(body.patientName !== undefined ? { patientName: body.patientName } : {}),
        ...(body.patientAge !== undefined ? { patientAge: body.patientAge } : {}),
        ...(body.patientAddress !== undefined ? { patientAddress: body.patientAddress } : {}),
        ...(body.patientPhone !== undefined ? { patientPhone: body.patientPhone } : {}),
      });

      reply.status(201).send({ success: true, data: sale, requestId: request.id });
    },
  );

  app.post(
    '/v1/sales/:id/returns',
    { preHandler: [...protectedPreHandlers, authorize('sales.return')] },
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
      });

      reply.status(201).send({ success: true, data: result, requestId: request.id });
    },
  );

  app.post(
    '/v1/sales/:id/void',
    { preHandler: [...protectedPreHandlers, authorize('sales.void')] },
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

  // Both receipt renderers (PDF download and printable HTML) need the exact
  // same view of a sale, so assemble it once here rather than letting the two
  // routes drift apart on totals or patient fields.
  async function loadInvoiceView(shopId: string, saleId: string): Promise<InvoicePdfData & { invoiceNumber: string }> {
    const sale = await salesRepo.findSaleWithItems(shopId, saleId);
    if (!sale) {
      throw AppError.notFound('Sale not found');
    }

    const shopSettings = await getShopSettings(db.db, shopId);
    if (!shopSettings) {
      throw AppError.notFound('Shop settings not found');
    }

    const taxableTotalPaise = sale.items.reduce(
      (sum, item) => sum + (item.lineTotalPaise - item.cgstPaise - item.sgstPaise),
      0,
    );
    const cgstTotalPaise = sale.items.reduce((sum, item) => sum + item.cgstPaise, 0);
    const sgstTotalPaise = sale.items.reduce((sum, item) => sum + item.sgstPaise, 0);

    return {
      invoiceNumber: sale.invoiceNumber,
      shop: {
        name: shopSettings.name,
        address: shopSettings.address,
        phone: shopSettings.phone,
        gstNumber: shopSettings.gstNumber,
        drugLicenseNumber: shopSettings.drugLicenseNumber,
        logoBase64: readShopLogoBase64(shopLogoDir, shopSettings.logoPath),
        // Print-header configuration from Shop Settings; both renderers read it.
        header: shopSettings.receiptHeader,
      },
      bill: {
        invoiceNumber: sale.invoiceNumber,
        createdAt: sale.createdAt,
      },
      patient: {
        name: sale.patientName,
        age: sale.patientAge,
        address: sale.patientAddress,
        phone: sale.patientPhone,
        doctorName: sale.doctorName,
      },
      items: sale.items,
      totals: {
        mrpTotalPaise: sale.mrpTotalPaise,
        totalPaise: sale.totalPaise,
        taxableTotalPaise,
        cgstTotalPaise,
        sgstTotalPaise,
      },
    };
  }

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
