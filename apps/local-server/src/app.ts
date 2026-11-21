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
import { registerTerminalRoutes } from './routes/terminals.routes.js';
import { registerShiftsRoutes } from './routes/shifts.routes.js';
import { registerReportsRoutes } from './routes/reports.routes.js';
import { registerBackupRoutes } from './routes/backup.routes.js';
import { registerQrRoutes } from './routes/qr.routes.js';
import { registerPhoneScanRoutes } from './routes/phone-scan.routes.js';
import { registerHealthRoutes } from './routes/health.routes.js';
import { registerPurchasesRoutes } from './routes/purchases.routes.js';
import { registerIntegrationSettingsRoutes } from './routes/integration-settings.routes.js';
import { registerUsersRoutes } from './routes/users.routes.js';
import { registerWhatsappWebhookRoutes } from './routes/whatsapp-webhook.routes.js';
import { registerSubscriptionRoutes } from './routes/subscription.routes.js';
import { startLicenseReminderSchedule } from './application/license-reminders.service.js';
import { startRefillReminderSchedule } from './application/refill-reminders.service.js';
import { createRenewalMailer } from './infrastructure/notifications/renewal-mailer.js';
import { SqliteSalesRepository } from './infrastructure/database/repositories/sales.repository.js';
import { loadInvoiceView } from './application/invoice-view.service.js';
import { startBackgroundDrain } from './application/notification-dispatcher.js';
// TEMP(disabled for local build): email/SMTP code commented out to unblock `docker compose up --build`.
// Re-enable both the import and the call sites below before any deployment that needs signup emails
// or the daily MD report.
// import { startDailyReportSchedule } from './application/email-report.service.js';
// import { assertSignupDeliveryReady } from './application/platform-notification-settings.service.js';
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
    // Decides what request.ip is, which is what every rate limit is keyed on.
    // Configured per deployment via TRUST_PROXY (see config/index.ts) — off unless a
    // reverse proxy actually sits in front, because a forged X-Forwarded-For would
    // otherwise defeat the limiter entirely.
    trustProxy: config.trustProxy,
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

  if (config.licenseEnforcementDisabled) {
    app.log.warn(
      'LICENSE_ENFORCEMENT_DISABLED=true — every tenant on this deployment is unlicensed ' +
        'and unmetered. This is a self-hosted/dev escape hatch and must never be set on a ' +
        'multi-tenant SaaS deployment.',
    );
  }

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);

    // Security headers on API responses too, not just on nginx's static bundle: the API
    // serves HTML of its own (invoice.html, receipt.html, the QR stock page), and those
    // documents render straight in a browser. Set here rather than via @fastify/helmet —
    // one hook is cheaper to read than a dependency, and avoids the lock-file
    // regeneration every new package drags in (see .claude/CLAUDE.md).
    //
    // The policy is deliberately tighter than the web bundle's: this origin has no
    // scripts at all, so script-src stays at 'none'. `style-src 'unsafe-inline'` and
    // `img-src data:` are the minimum the receipt renderers need (inline <style> block,
    // logo as a data: URI); dropping either prints a blank bill.
    reply.header(
      'Content-Security-Policy',
      "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
  });

  app.addHook('onResponse', async (request, reply) => {
    request.log.info(
      {
        requestId: request.id,
        method: request.method,
        // The route PATTERN, not the resolved URL: request.url carries the query string,
        // and /v1/products/qr-view/:id?token=… puts a 90-day signed token in it. Logs are
        // copied, shipped and kept far longer than that token lives. Falls back to the
        // raw url for a 404, which matches no route and so has no pattern.
        route: request.routeOptions?.url ?? request.url,
        statusCode: reply.statusCode,
        durationMs: reply.elapsedTime,
      },
      'request_completed',
    );
  });

  await registerHealthRoutes(app, { db });
  await registerAuthRoutes(app, db, config.jwtSecret, config.shopLogoDir, config.licenseEnforcementDisabled, {
    platformMail: config.platformMail,
    platformWhatsapp: config.platformWhatsapp,
    signupVerifyPhone: config.signupVerifyPhone,
  }, {
    disabled: config.adminOtpDisabled,
    disabledReason: config.adminOtpDisabledReason,
    nodeEnv: config.nodeEnv,
    logCodes: config.adminOtpLogCodes,
  });
  if (config.adminOtpDisabled) {
    // An authentication bypass: say so loudly, with the environment and the stated reason, on
    // every boot. Must be unset before go-live (docs/ARCHITECTURE.md § Vendor portal second factor).
    app.log.error(
      { nodeEnv: config.nodeEnv, reason: config.adminOtpDisabledReason, severity: 'CRITICAL' },
      'CRITICAL: ADMIN_OTP_DISABLED=true — the vendor-portal email second factor is OFF. Unset it as soon as possible.',
    );
  }
  await registerAdminRoutes(
    app,
    db,
    config.jwtSecret,
    { platformMail: config.platformMail, platformWhatsapp: config.platformWhatsapp },
    config.renewalProofDir,
  );
  await registerSubscriptionRoutes(app, db, config.jwtSecret, config);
  await registerCatalogRoutes(app, db, config.jwtSecret, config.licenseEnforcementDisabled);
  await registerCustomersRoutes(app, db, config.jwtSecret, config.licenseEnforcementDisabled);
  await registerPurchasesRoutes(
    app,
    db,
    config.jwtSecret,
    config.purchaseInvoiceDir,
    config.licenseEnforcementDisabled,
  );
  await registerInventoryRoutes(app, db, config.jwtSecret, config.licenseEnforcementDisabled);
  await registerSalesRoutes(app, db, config.jwtSecret, config.shopLogoDir, config.licenseEnforcementDisabled);
  await registerTerminalRoutes(app, db, config.jwtSecret, config.licenseEnforcementDisabled);
  await registerShiftsRoutes(app, db, config.jwtSecret, config.licenseEnforcementDisabled);
  await registerReportsRoutes(app, db, config.jwtSecret, config.licenseEnforcementDisabled);
  await registerIntegrationSettingsRoutes(app, db, config.jwtSecret, config.licenseEnforcementDisabled);
  await registerBackupRoutes(app, db, config, config.jwtSecret);
  await registerQrRoutes(app, db, config, config.jwtSecret);
  await registerPhoneScanRoutes(app, db, config, config.jwtSecret);
  await registerUsersRoutes(app, db, config.jwtSecret, config.licenseEnforcementDisabled);
  await registerWhatsappWebhookRoutes(app, db);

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

  // TEMP(disabled for local build): email/SMTP startup check commented out to unblock
  // `docker compose up --build`. Re-enable (and restore the import above) before any
  // deployment that needs signup emails.
  // if (config.nodeEnv === 'production') {
  //   try {
  //     await assertSignupDeliveryReady(db.db, config, app.log);
  //   } catch (error) {
  //     app.log.error(
  //       { err: error },
  //       'Signup email is not ready — the API will start, but verification codes will not be delivered',
  //     );
  //   }
  // }

  // Notification outbox drain. Started here and NOT in buildApp() on purpose: tests
  // build the app directly, and a 60s interval plus a kick() on every sale would leave
  // timers and stray queries behind in Vitest. The interval is .unref()'d either way.
  const salesRepo = new SqliteSalesRepository(db.db, db.pool);
  const dispatcherDeps = {
    db: db.db,
    log: app.log,
    loadInvoiceView: (shopId: string, saleId: string) =>
      loadInvoiceView(db.db, salesRepo, config.shopLogoDir, shopId, saleId),
  };
  startBackgroundDrain(dispatcherDeps);
  // Monthly refill reminders: enqueue-only (live and sandbox); the drain above delivers.
  startRefillReminderSchedule(db.db, app.log, dispatcherDeps);
  // Expiry reminders for pharmacies. Gated by the same platform email switch as signup mail, so
  // while that is closed the pass only logs and records nothing.
  startLicenseReminderSchedule(db.db, createRenewalMailer(db.db, config, app.log), app.log);
  // TEMP(disabled for local build): daily MD email scheduler commented out along with the
  // signup-delivery check above. Re-enable (and restore the import) before relying on it.
  // startDailyReportSchedule(db.db, app.log);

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
