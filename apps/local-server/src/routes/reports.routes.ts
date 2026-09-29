import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { REPORT_ROW_CAP, ReportsService } from '@retail-pos/domain-core';
import type { ProductSalesReport, PurchaseLinesReport, StockReport } from '@retail-pos/domain-core';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  dailySalesReportSchema,
  dashboardAnalyticsSchema,
  gstSummaryReportSchema,
  rangedReportQuerySchema,
  salesSummaryReportSchema,
  stockReportQuerySchema,
} from '@retail-pos/shared-validation';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqliteReportsRepository } from '../infrastructure/database/repositories/reports.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { buildReportPdf } from '../infrastructure/pdf/report-pdf.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

function rupees(paise: number): string {
  return formatPaise(paise, '');
}

function csvCell(value: string | number): string {
  const text = String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function csvTable(headers: string[], rows: Array<Array<string | number>>): string {
  const lines = [headers, ...rows].map((row) => row.map(csvCell).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function rangeSubtitle(from: string, to: string, query: string | null, truncated: boolean): string {
  const find = query ? ` · "${query}"` : '';
  const cap = truncated ? ` · first ${REPORT_ROW_CAP} rows` : '';
  return `${from} to ${to}${find}${cap}`;
}

async function sendReport(
  reply: FastifyReply,
  request: FastifyRequest,
  format: 'json' | 'csv' | 'pdf' | undefined,
  filename: string,
  report: unknown,
  csv: string,
  pdf: () => Promise<Buffer>,
): Promise<void> {
  if (format === 'csv') {
    reply.header('Content-Disposition', `attachment; filename="${filename}.csv"`).type('text/csv; charset=utf-8').send(csv);
    return;
  }
  if (format === 'pdf') {
    const buffer = await pdf();
    reply.header('Content-Disposition', `attachment; filename="${filename}.pdf"`).type('application/pdf').send(buffer);
    return;
  }
  reply.send({ success: true, data: report, requestId: request.id });
}

function productSalesCsv(report: ProductSalesReport): string {
  return csvTable(
    ['Product', 'Quantity', 'Amount'],
    report.rows.map((row) => [row.productName, row.quantity, rupees(row.amountPaise)]),
  );
}

function purchaseLinesCsv(report: PurchaseLinesReport): string {
  return csvTable(
    ['Bill date', 'Bill no', 'Supplier', 'Product', 'Batch', 'Quantity', 'Amount'],
    report.rows.map((row) => [
      row.billDate,
      row.billNo,
      row.supplierName,
      row.productName,
      row.batchNo,
      row.quantity,
      rupees(row.amountPaise),
    ]),
  );
}

function stockCsv(report: StockReport): string {
  return csvTable(
    ['Product', 'Batch', 'Expiry', 'Quantity'],
    report.rows.map((row) => [row.productName, row.batchNumber, row.expiryDate, row.quantity]),
  );
}

export async function registerReportsRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  licenseEnforcementDisabled = false,
): Promise<void> {
  const reportsRepo = new SqliteReportsRepository(db.db);
  const reportsService = new ReportsService(reportsRepo);

  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
    licenseEnforcementDisabled,
  );

  const shopId = requireShopId;

  app.get(
    '/v1/reports/daily-sales',
    { preHandler: [...protectedPreHandlers, authorize('reports.view')] },
    async (request, reply) => {
      const query = dailySalesReportSchema.parse(request.query);
      const report = await reportsService.getDailySales(shopId(request), query.date);
      reply.send({ success: true, data: report, requestId: request.id });
    },
  );

  app.get(
    '/v1/reports/sales-summary',
    { preHandler: [...protectedPreHandlers, authorize('reports.view')] },
    async (request, reply) => {
      const query = salesSummaryReportSchema.parse(request.query);
      const report = await reportsService.getSalesSummary(shopId(request), query.from, query.to);
      reply.send({ success: true, data: report, requestId: request.id });
    },
  );

  app.get(
    '/v1/reports/gst-summary',
    { preHandler: [...protectedPreHandlers, authorize('reports.view')] },
    async (request, reply) => {
      const query = gstSummaryReportSchema.parse(request.query);
      const report = await reportsService.getGstSummary(shopId(request), query.from, query.to);
      reply.send({ success: true, data: report, requestId: request.id });
    },
  );

  app.get(
    '/v1/reports/inventory',
    { preHandler: [...protectedPreHandlers, authorize('reports.view')] },
    async (request, reply) => {
      const report = await reportsService.getInventoryReport(shopId(request));
      reply.send({ success: true, data: report, requestId: request.id });
    },
  );

  app.get(
    '/v1/reports/dashboard',
    { preHandler: [...protectedPreHandlers, authorize('reports.view')] },
    async (request, reply) => {
      const query = dashboardAnalyticsSchema.parse(request.query);
      const report = await reportsService.getDashboardAnalytics(
        shopId(request),
        query.days ?? 14,
        query.lowStockThreshold ?? 5,
        query.from !== undefined && query.to !== undefined ? { from: query.from, to: query.to } : undefined,
      );
      reply.send({ success: true, data: report, requestId: request.id });
    },
  );

  app.get(
    '/v1/reports/product-sales',
    { preHandler: [...protectedPreHandlers, authorize('reports.view')] },
    async (request, reply) => {
      const query = rangedReportQuerySchema.parse(request.query);
      const report = await reportsService.getProductSales(shopId(request), query.from, query.to, query.q);
      await sendReport(
        reply,
        request,
        query.format,
        'product-sales',
        report,
        productSalesCsv(report),
        () =>
          buildReportPdf({
            title: 'Product-wise sales',
            subtitle: rangeSubtitle(report.from, report.to, report.query, report.truncated),
            headers: ['Product', 'Quantity', 'Amount'],
            rows: report.rows.map((row) => [row.productName, String(row.quantity), rupees(row.amountPaise)]),
          }),
      );
    },
  );

  app.get(
    '/v1/reports/purchase-lines',
    { preHandler: [...protectedPreHandlers, authorize('reports.view')] },
    async (request, reply) => {
      const query = rangedReportQuerySchema.parse(request.query);
      const report = await reportsService.getPurchaseLines(shopId(request), query.from, query.to, query.q);
      await sendReport(
        reply,
        request,
        query.format,
        'purchase-lines',
        report,
        purchaseLinesCsv(report),
        () =>
          buildReportPdf({
            title: 'Purchase lines',
            subtitle: rangeSubtitle(report.from, report.to, report.query, report.truncated),
            headers: ['Bill date', 'Bill no', 'Supplier', 'Product', 'Batch', 'Quantity', 'Amount'],
            rows: report.rows.map((row) => [
              row.billDate,
              row.billNo,
              row.supplierName,
              row.productName,
              row.batchNo,
              String(row.quantity),
              rupees(row.amountPaise),
            ]),
          }),
      );
    },
  );

  app.get(
    '/v1/reports/stock',
    { preHandler: [...protectedPreHandlers, authorize('reports.view')] },
    async (request, reply) => {
      const query = stockReportQuerySchema.parse(request.query);
      const report = await reportsService.getStockReport(shopId(request), query.q);
      const find = report.query ? ` · "${report.query}"` : '';
      const cap = report.truncated ? ` · first ${REPORT_ROW_CAP} rows` : '';
      await sendReport(
        reply,
        request,
        query.format,
        'stock',
        report,
        stockCsv(report),
        () =>
          buildReportPdf({
            title: 'Current stock',
            subtitle: `Quantity on hand now${find}${cap}`,
            headers: ['Product', 'Batch', 'Expiry', 'Quantity'],
            rows: report.rows.map((row) => [row.productName, row.batchNumber, row.expiryDate, String(row.quantity)]),
          }),
      );
    },
  );
}
