import Fastify from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { loadConfig } from './config/index.js';
import { createDatabaseConnection } from './infrastructure/database/connection.js';
import { runMigrations } from './infrastructure/database/migrate.js';
import { runSeed } from './infrastructure/database/seed.js';
import { registerAuthRoutes } from './routes/auth.routes.js';
import { registerAdminRoutes } from './routes/admin.routes.js';
import { registerCatalogRoutes } from './routes/catalog.routes.js';
import { registerCustomersRoutes } from './routes/customers.routes.js';
import { registerInventoryRoutes } from './routes/inventory.routes.js';
import { registerSalesRoutes } from './routes/sales.routes.js';
import { registerReportsRoutes } from './routes/reports.routes.js';
import { registerBackupRoutes } from './routes/backup.routes.js';
import { registerQrRoutes } from './routes/qr.routes.js';
import { registerHealthRoutes } from './routes/health.routes.js';
import { registerPurchasesRoutes } from './routes/purchases.routes.js';
import { registerIntegrationSettingsRoutes } from './routes/integration-settings.routes.js';
import { SqliteSalesRepository } from './infrastructure/database/repositories/sales.repository.js';
import { loadInvoiceView } from './application/invoice-view.service.js';
import { startBackgroundDrain } from './application/notification-dispatcher.js';
import { registerErrorHandler } from './shared/middleware/error-handler.js';

export async function buildApp() {
  const config = loadConfig();

  const applied = await runMigrations(config.db);
  if (applied.length > 0) {
    console.log(`Migrations applied: ${applied.join(', ')}`);
  }

  await runSeed(config.db);

  const db = createDatabaseConnection(config.db);

  const loggerConfig =
    config.nodeEnv === 'development'
      ? {
          level: config.logLevel,
          transport: { target: 'pino-pretty', options: { colorize: true } },
        }
      : { level: config.logLevel };

  const app = Fastify({
    logger: loggerConfig,
    genReqId: () => crypto.randomUUID(),
    requestIdHeader: 'x-request-id',
  });

  await app.register(cors, {
    origin:
      config.nodeEnv === 'development'
        ? true
        : (config.frontendOrigin ? [config.frontendOrigin] : false),
    credentials: true,
  });
  await app.register(import('@fastify/multipart'), { limits: { fileSize: 10 * 1024 * 1024 } });
  // global: false — only routes that opt in via `{ config: { rateLimit: {...} } }` are throttled.
  await app.register(rateLimit, { global: false });

  registerErrorHandler(app);

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  app.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        requestId: request.id,
        method: request.method,
        url: request.url,
        statusCode: reply.statusCode,
        durationMs: reply.elapsedTime,
      },
      'request_completed',
    );
  });

  await registerHealthRoutes(app, { db });
  await registerAuthRoutes(app, db, config.jwtSecret, config.shopLogoDir);
  await registerAdminRoutes(app, db, config.jwtSecret);
  await registerCatalogRoutes(app, db, config.jwtSecret);
  await registerCustomersRoutes(app, db, config.jwtSecret);
  await registerPurchasesRoutes(app, db, config.jwtSecret, config.purchaseInvoiceDir);
  await registerInventoryRoutes(app, db, config.jwtSecret);
  await registerSalesRoutes(app, db, config.jwtSecret, config.shopLogoDir);
  await registerReportsRoutes(app, db, config.jwtSecret);
  await registerIntegrationSettingsRoutes(app, db, config.jwtSecret);
  await registerBackupRoutes(app, db, config, config.jwtSecret);
  await registerQrRoutes(app, db, config, config.jwtSecret);

  app.get('/v1', async (request) => ({
    success: true,
    data: { name: 'Retail POS API', version: '1.0.0' },
    requestId: request.id,
  }));

  app.addHook('onClose', async () => {
    await db.close();
  });

  return { app, config, db };
}

export async function startServer() {
  const { app, config, db } = await buildApp();

  // Notification outbox drain. Started here and NOT in buildApp() on purpose: tests
  // build the app directly, and a 60s interval plus a kick() on every sale would leave
  // timers and stray queries behind in Vitest. The interval is .unref()'d either way.
  const salesRepo = new SqliteSalesRepository(db.db, db.pool);
  startBackgroundDrain({
    db: db.db,
    log: app.log,
    loadInvoiceView: (shopId, saleId) =>
      loadInvoiceView(db.db, salesRepo, config.shopLogoDir, shopId, saleId),
  });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'graceful_shutdown_started');
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port: config.port, host: config.host });
  app.log.info({ host: config.host, port: config.port }, 'server_started');

  return app;
}
