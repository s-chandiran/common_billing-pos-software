import type { FastifyInstance } from 'fastify';
import {
  emailSettingsPatchSchema,
  notificationsSettingsPatchSchema,
  whatsappSettingsPatchSchema,
  whatsappTestSendSchema,
} from '@retail-pos/shared-validation';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import { getProvider, shouldSend } from '../infrastructure/notifications/channels/index.js';
import {
  invoiceMessageFormat,
  invoiceTemplateParams,
  templateShopName,
} from '../infrastructure/notifications/channels/whatsapp-meta-cloud.js';
import { normalizePhone } from '../infrastructure/notifications/phone.js';
import { buildTestInvoicePdf } from '../infrastructure/notifications/templates/test-invoice.js';
import {
  emailVerificationClears,
  getEmailConfig,
  getGroupMasked,
  getWhatsappConfig,
  setGroup,
} from '../application/integration-settings.service.js';
import {
  getLatestEmailReport,
  testEmailConnection,
} from '../application/email-report.service.js';
import { getRefillStatus } from '../application/refill-reminders.service.js';
import { getShopSettings } from '../application/settings.service.js';
import {
  ensureVerifyToken,
  listRecentStatuses,
  recordAccepted,
} from '../application/whatsapp-delivery-status.service.js';
import { isGroup } from '../infrastructure/config/settings-registry.js';
import { AppError } from '../shared/errors/app-error.js';
import {
  authorize,
  createProtectedPreHandlers,
  requireRole,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

/**
 * Integration configuration — WhatsApp credentials and notification toggles.
 *
 * A separate route module from `/v1/settings` because the gate differs: these routes
 * require the SUPER_ADMIN **role** as well as the `settings.integrations` permission.
 * The role check is what makes "config is SUPER_ADMIN only" true even if someone later
 * grants that permission to another role — see requireRole() in auth.middleware.ts.
 *
 * TENANT INVARIANT: the shop comes from `requireShopId(request)` — the access token —
 * and nowhere else. There is no `:shopId` path parameter and no `shopId` body field, and
 * every patch schema is `.strict()`, so a cross-shop request is not expressible.
 */
export async function registerIntegrationSettingsRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  licenseEnforcementDisabled = false,
): Promise<void> {
  const tokenSigner = createTokenSigner(jwtSecret);
  const protectedPreHandlers = createProtectedPreHandlers(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
    new SqlTenantRepository(db.db),
    licenseEnforcementDisabled,
  );

  const gate = [
    ...protectedPreHandlers,
    requireRole('SUPER_ADMIN'),
    authorize('settings.integrations'),
  ];

  function assertGroupParam(group: string): string {
    if (!isGroup(group)) {
      throw new AppError('UNKNOWN_SETTING_GROUP', `Unknown settings group "${group}".`, 400);
    }
    return group;
  }

  function parsePatch(group: string, body: unknown): Record<string, unknown> {
    if (group === 'whatsapp') return whatsappSettingsPatchSchema.parse(body) as Record<string, unknown>;
    if (group === 'email') return emailSettingsPatchSchema.parse(body) as Record<string, unknown>;
    return notificationsSettingsPatchSchema.parse(body) as Record<string, unknown>;
  }

  // Counts by status plus the latest 50 refill reminders for THIS shop (outbox rows).
  app.get('/v1/settings/integrations/refill-reminders', { preHandler: gate }, async (request, reply) => {
    const data = await getRefillStatus(db.db, requireShopId(request));
    reply.send({ success: true, data, requestId: request.id });
  });

  // Last 20 WhatsApp messages of THIS shop with Meta's delivery status (test sends included).
  app.get(
    '/v1/settings/integrations/whatsapp/delivery-status',
    { preHandler: gate },
    async (request, reply) => {
      const shopId = requireShopId(request);
      // The path only; the browser prefixes its own API origin (the API may sit behind a proxy).
      const data = {
        webhookPath: `/v1/webhooks/whatsapp/${encodeURIComponent(shopId)}`,
        messages: await listRecentStatuses(db.db, shopId, 20),
      };
      reply.send({ success: true, data, requestId: request.id });
    },
  );

  app.get('/v1/settings/integrations/:group', { preHandler: gate }, async (request, reply) => {
    const group = assertGroupParam((request.params as { group: string }).group);
    // Masked: a secret is reported as set-or-not with a 4-character hint. The value is
    // never returned to any caller, including this one.
    const data = await getGroupMasked(db.db, requireShopId(request), group);
    reply.send({ success: true, data, requestId: request.id });
  });

  app.put('/v1/settings/integrations/:group', { preHandler: gate }, async (request, reply) => {
    const group = assertGroupParam((request.params as { group: string }).group);
    const shopId = requireShopId(request);
    const patch = parsePatch(group, request.body ?? {});

    if (group === 'email') {
      const current = await getEmailConfig(db.db, shopId);
      await setGroup(db.db, shopId, group, patch, request.auth?.sub ?? null);
      const clears = emailVerificationClears(current, patch);
      if (Object.keys(clears).length > 0) {
        await setGroup(db.db, shopId, group, clears, request.auth?.sub ?? null);
      }
    } else {
      // Turning refill reminders on without an approved refill template would enqueue
      // messages that can never be delivered; refuse it up front.
      if (group === 'notifications' && patch.refill_enabled === true) {
        const whatsapp = await getWhatsappConfig(db.db, shopId);
        if (!whatsapp.refill_template_name) {
          throw AppError.validation(
            'Set the refill template name in the WhatsApp tab before enabling refill reminders.',
          );
        }
      }
      await setGroup(db.db, shopId, group, patch, request.auth?.sub ?? null);
      // The webhook verify token is created the first time an App Secret is saved.
      if (group === 'whatsapp' && typeof patch.app_secret === 'string') {
        await ensureVerifyToken(db.db, shopId, request.auth?.sub ?? null);
      }
    }

    reply.send({
      success: true,
      data: await getGroupMasked(db.db, shopId, group),
      requestId: request.id,
    });
  });

  /**
   * Send a test WhatsApp message to an operator-supplied number.
   *
   * Rate-limited because every send costs real money — same 5-per-15-minutes shape as
   * `POST /v1/auth/login`, keyed by shop and user so one pharmacy cannot exhaust
   * another's budget of attempts.
   *
   * It uses the *same* `invoice_generated` template contract as production, including a
   * document header when `attach_pdf` is on, so a success here really does prove the
   * credentials, the media upload and the template approval. The attached PDF is
   * synthetic: this endpoint reads no sale, no customer and no invoice.
   */
  app.post(
    '/v1/settings/integrations/whatsapp/test',
    {
      preHandler: gate,
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '15 minutes',
          keyGenerator: (request: { auth?: { shopId: string; sub: string }; ip: string }) =>
            `wa-test:${request.auth?.shopId ?? request.ip}:${request.auth?.sub ?? 'anon'}`,
        },
      },
    },
    async (request, reply) => {
      const shopId = requireShopId(request);
      const body = whatsappTestSendSchema.parse(request.body ?? {});

      const recipient = normalizePhone(body.recipient);
      if (!recipient) {
        throw AppError.validation(
          'Enter a valid mobile number — 10 digits, or a full number starting with +.',
        );
      }

      const config = await getWhatsappConfig(db.db, shopId);

      // Order matters: verify before any network call, so an incomplete configuration
      // costs nothing and reports the missing field instead of a Graph API error.
      const provider = getProvider('whatsapp', config.provider);
      const verified = provider.verify(config);
      if (!verified.ok) {
        throw new AppError(
          'INCOMPLETE_CONFIG',
          `WhatsApp is not fully configured: ${verified.detail ?? 'unknown'}`,
          422,
        );
      }

      const gateResult = shouldSend(config);
      // `| undefined` on each optional: exactOptionalPropertyTypes is on, and the gate's
      // reason is genuinely optional rather than absent.
      let result: {
        ok: boolean;
        reason?: string | undefined;
        providerMessageId?: string | null | undefined;
        detail?: string | undefined;
      };

      if (!gateResult.send) {
        // Sandbox mode and a disabled channel are reported, not silently swallowed —
        // an operator pressing this button needs to know why nothing arrived.
        result = { ok: false, reason: gateResult.reason };
      } else {
        try {
          const shopSettings = await getShopSettings(db.db, shopId);

          let mediaId: string | null = null;
          if (config.attach_pdf) {
            mediaId = await provider.uploadPdf(
              await buildTestInvoicePdf(shopSettings),
              'test-invoice.pdf',
              config,
            );
          }
          const sendResult = await provider.send(
            {
              to: recipient,
              mediaId,
              filename: 'test-invoice.pdf',
              // Same positional contract as a real bill, with obviously-synthetic values.
              bodyParams: invoiceTemplateParams(invoiceMessageFormat(config.message_format), {
                shopName: templateShopName(shopSettings?.name),
                invoiceNumber: 'TEST-0001',
                totalPaise: 0,
                savingsPaise: 0,
              }),
            },
            config,
          );
          result = { ok: true, providerMessageId: sendResult.providerMessageId };
          try {
            await recordAccepted(db.db, {
              shopId,
              providerMessageId: sendResult.providerMessageId,
              source: 'test',
              outboxId: null,
              recipient,
            });
          } catch (err) {
            // The message is already on its way; a missing status row must not report failure.
            request.log.warn({ err }, 'whatsapp_status_record_failed');
          }
        } catch (err) {
          result = { ok: false, reason: 'send_failed', detail: (err as Error).message };
        }
      }

      // Audits the attempt and its outcome. Never the token, never the resolved config.
      await writeAuditLog(db.db, {
        shopId,
        userId: request.auth?.sub ?? null,
        action: 'INTEGRATION_TEST_SEND',
        entityType: 'app_setting',
        entityId: 'whatsapp',
        metadata: {
          recipient,
          ok: result.ok,
          reason: result.reason ?? null,
          provider: provider.id,
        },
      });

      reply.send({ success: true, data: result, requestId: request.id });
    },
  );

  const emailTestLimit = {
    max: 5,
    timeWindow: '15 minutes',
    keyGenerator: (request: { auth?: { shopId: string; sub: string }; ip: string }) =>
      `email-test:${request.auth?.shopId ?? request.ip}:${request.auth?.sub ?? 'anon'}`,
  };

  app.get('/v1/settings/integrations/email/report', { preHandler: gate }, async (request, reply) => {
    const data = await getLatestEmailReport(db.db, requireShopId(request));
    reply.send({ success: true, data, requestId: request.id });
  });

  app.post(
    '/v1/settings/integrations/email/test-connection',
    { preHandler: gate, config: { rateLimit: emailTestLimit } },
    async (request, reply) => {
      const shopId = requireShopId(request);
      const data = await testEmailConnection(db.db, shopId, request.auth?.sub ?? null);
      reply.send({ success: true, data, requestId: request.id });
    },
  );
}
