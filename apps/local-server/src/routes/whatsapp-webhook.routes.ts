import type { FastifyInstance } from 'fastify';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { handleWebhook, verifyHandshake } from '../application/whatsapp-delivery-status.service.js';

/**
 * Meta WhatsApp delivery-status webhook (docs/domain/whatsapp-delivery-status.md).
 *
 * PUBLIC: no login and no licence guard — Meta cannot hold a session. The credential is the
 * shop's App Secret, checked as an HMAC over the raw body before anything is parsed or written.
 * The shop id in the path only selects whose secret to check; it is not a secret itself.
 *
 * Registered inside its own plugin so the raw-Buffer JSON parser below applies to these two
 * routes only. Every other route keeps Fastify's normal JSON parsing.
 */

const SHOP_ID = /^[A-Za-z0-9-]{1,36}$/;
const BODY_LIMIT = 256 * 1024;

const rateLimit = { max: 600, timeWindow: '1 minute' };

export async function registerWhatsappWebhookRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
): Promise<void> {
  await app.register(async (scope) => {
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: BODY_LIMIT },
      (_request, body, done) => done(null, body),
    );

    scope.get(
      '/v1/webhooks/whatsapp/:shopId',
      { config: { rateLimit } },
      async (request, reply) => {
        const { shopId } = request.params as { shopId: string };
        const query = request.query as Record<string, string | undefined>;
        const challenge = SHOP_ID.test(shopId)
          ? await verifyHandshake(db.db, shopId, {
              mode: query['hub.mode'],
              token: query['hub.verify_token'],
              challenge: query['hub.challenge'],
            })
          : null;
        if (challenge == null) {
          request.log.warn({ shopId }, 'whatsapp_webhook_handshake_rejected');
          return reply.code(403).type('text/plain').send('Forbidden');
        }
        // Meta expects the challenge echoed back verbatim as the body.
        return reply.code(200).type('text/plain').send(challenge);
      },
    );

    scope.post(
      '/v1/webhooks/whatsapp/:shopId',
      { config: { rateLimit }, bodyLimit: BODY_LIMIT },
      async (request, reply) => {
        const { shopId } = request.params as { shopId: string };
        if (!SHOP_ID.test(shopId) || !Buffer.isBuffer(request.body)) {
          return reply.code(404).type('text/plain').send('Not found');
        }
        const signature = request.headers['x-hub-signature-256'];
        const outcome = await handleWebhook(
          db.db,
          shopId,
          request.body,
          typeof signature === 'string' ? signature : undefined,
        );

        if (outcome.kind === 'not_configured') {
          return reply.code(404).type('text/plain').send('Not found');
        }
        if (outcome.kind === 'bad_signature') {
          request.log.warn({ shopId, ip: request.ip }, 'whatsapp_webhook_bad_signature');
          return reply.code(401).type('text/plain').send('Unauthorized');
        }
        // R7: always 200 once authentic, even when every event was ignored, or Meta retries.
        if (outcome.ignored > 0) {
          request.log.info({ shopId, ...outcome }, 'whatsapp_webhook_events_ignored');
        }
        return reply.code(200).type('text/plain').send('OK');
      },
    );
  });
}
