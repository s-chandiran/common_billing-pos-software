import type { FastifyInstance } from 'fastify';
import { ReportsService } from '@retail-pos/domain-core';
import {
  dailySalesReportSchema,
  dashboardAnalyticsSchema,
  gstSummaryReportSchema,
  salesSummaryReportSchema,
} from '@retail-pos/shared-validation';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqliteReportsRepository } from '../infrastructure/database/repositories/reports.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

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
}
