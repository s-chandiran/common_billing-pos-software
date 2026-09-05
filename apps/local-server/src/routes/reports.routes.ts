import type { FastifyInstance } from 'fastify';
import { ReportsService } from '@retail-pos/domain-core';
import { dailySalesReportSchema, dashboardAnalyticsSchema, salesSummaryReportSchema } from '@retail-pos/shared-validation';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqliteReportsRepository } from '../infrastructure/database/repositories/reports.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import {
  authorize,
  createAuthenticateMiddleware,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

export async function registerReportsRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
): Promise<void> {
  const reportsRepo = new SqliteReportsRepository(db.db);
  const reportsService = new ReportsService(reportsRepo);

  const tokenSigner = createTokenSigner(jwtSecret);
  const authenticate = createAuthenticateMiddleware(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
  );

  const shopId = requireShopId;

  app.get(
    '/v1/reports/daily-sales',
    { preHandler: [authenticate, authorize('reports.view')] },
    async (request, reply) => {
      const query = dailySalesReportSchema.parse(request.query);
      const report = await reportsService.getDailySales(shopId(request), query.date);
      reply.send({ success: true, data: report, requestId: request.id });
    },
  );

  app.get(
    '/v1/reports/sales-summary',
    { preHandler: [authenticate, authorize('reports.view')] },
    async (request, reply) => {
      const query = salesSummaryReportSchema.parse(request.query);
      const report = await reportsService.getSalesSummary(shopId(request), query.from, query.to);
      reply.send({ success: true, data: report, requestId: request.id });
    },
  );

  app.get(
    '/v1/reports/inventory',
    { preHandler: [authenticate, authorize('reports.view')] },
    async (request, reply) => {
      const report = await reportsService.getInventoryReport(shopId(request));
      reply.send({ success: true, data: report, requestId: request.id });
    },
  );

  app.get(
    '/v1/reports/dashboard',
    { preHandler: [authenticate, authorize('reports.view')] },
    async (request, reply) => {
      const query = dashboardAnalyticsSchema.parse(request.query);
      const report = await reportsService.getDashboardAnalytics(
        shopId(request),
        query.days ?? 14,
        query.lowStockThreshold ?? 5,
      );
      reply.send({ success: true, data: report, requestId: request.id });
    },
  );
}
