import type { FastifyInstance, FastifyRequest } from 'fastify';
import { hasPermission } from '@retail-pos/domain-core';
import { createRenewalRequestSchema } from '@retail-pos/shared-validation';
import { z } from 'zod';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import { isSessionRevoked } from '../infrastructure/database/repositories/auth.repository.js';
import { deleteProof, detectProofKind, MAX_PROOF_BYTES, saveProof } from '../infrastructure/renewal-proof.js';
import { cancelRenewalRequest, createRenewalRequest } from '../application/renewal-requests.service.js';
import {
  assertCallerCanRenew,
  getSubscriptionView,
  type SubscriptionCaller,
} from '../application/subscription.service.js';
import type { ServerConfig } from '../config/index.js';
import { notifyVendorOfRequest } from '../application/renewal-notifications.js';
import { createRenewalMailer } from '../infrastructure/notifications/renewal-mailer.js';
import { AppError } from '../shared/errors/app-error.js';

declare module 'fastify' {
  interface FastifyRequest {
    subscriptionCaller?: SubscriptionCaller;
  }
}

const SUBSCRIPTION_PERMISSION = 'subscription.manage';
const idParamSchema = z.object({ requestId: z.string().min(1) });

/**
 * Subscription routes. Deliberately NOT behind the licence guard: a pharmacy whose licence has
 * lapsed must still be able to pay. They accept either
 *   - a normal access token (needs subscription.manage), or
 *   - a renewal-only token issued at login when the licence has expired (signed with a different
 *     key, so it is rejected by every other route's verifyAccessToken()).
 * The tenant, shop and user always come from the token, never from the request body.
 */
export async function registerSubscriptionRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  config: Pick<
    ServerConfig,
    'renewalProofDir' | 'subscriptionUpi' | 'subscriptionNotifyEmail' | 'platformMail' | 'platformWhatsapp'
  >,
): Promise<void> {
  const signer = createTokenSigner(jwtSecret);
  const mailer = createRenewalMailer(db.db, config, app.log);

  async function authenticateSubscription(request: FastifyRequest): Promise<void> {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new AppError('UNAUTHORIZED', 'Missing or invalid Authorization header', 401);
    }
    const token = header.slice('Bearer '.length);

    const access = signer.verifyAccessToken(token);
    if (access) {
      if (await isSessionRevoked(db.db, access.sessionId)) {
        throw new AppError('UNAUTHORIZED', 'Session has been revoked', 401);
      }
      if (!hasPermission(access.permissions, SUBSCRIPTION_PERMISSION)) {
        throw new AppError('FORBIDDEN', `Missing permission: ${SUBSCRIPTION_PERMISSION}`, 403);
      }
      request.subscriptionCaller = {
        userId: access.sub,
        tenantId: access.tenantId,
        shopId: access.shopId,
        renewalOnly: false,
      };
      return;
    }

    const renewal = signer.verifyRenewalToken?.(token);
    if (!renewal) {
      throw new AppError('UNAUTHORIZED', 'Invalid or expired access token', 401);
    }
    request.subscriptionCaller = {
      userId: renewal.sub,
      tenantId: renewal.tenantId,
      shopId: renewal.shopId,
      renewalOnly: true,
    };
  }

  function caller(request: FastifyRequest): SubscriptionCaller {
    if (!request.subscriptionCaller) throw new AppError('UNAUTHORIZED', 'Authentication required', 401);
    return request.subscriptionCaller;
  }

  app.get('/v1/subscription', { preHandler: [authenticateSubscription] }, async (request, reply) => {
    const c = caller(request);
    await assertCallerCanRenew(db.db, c);
    const data = await getSubscriptionView(db.db, c.tenantId, config.subscriptionUpi);
    reply.status(200).send({ success: true, data, requestId: request.id });
  });

  // multipart: text fields `planCode`, `paymentReference`, and an optional `file` (payment
  // screenshot / PDF). Limited per tenant so the endpoint can't be used to fill the proof volume.
  app.post(
    '/v1/subscription/renewal-requests',
    {
      preHandler: [authenticateSubscription],
      config: {
        rateLimit: {
          max: 10,
          timeWindow: '1 hour',
          keyGenerator: (request: FastifyRequest) => request.subscriptionCaller?.tenantId ?? request.ip,
          errorResponseBuilder: (request: FastifyRequest) => ({
            success: false,
            error: { code: 'TOO_MANY_ATTEMPTS', message: 'Too many renewal requests. Please wait.' },
            requestId: request.id,
          }),
        },
      },
    },
    async (request, reply) => {
      const c = caller(request);
      await assertCallerCanRenew(db.db, c);
      if (!config.subscriptionUpi) {
        throw new AppError('CONFLICT', 'Online renewal is not set up yet. Please contact support.', 409);
      }

      const fields: Record<string, string> = {};
      let fileBuffer: Buffer | null = null;
      for await (const part of request.parts()) {
        if (part.type === 'file') {
          if (part.fieldname !== 'file') {
            part.file.resume();
            continue;
          }
          try {
            fileBuffer = await part.toBuffer();
          } catch {
            throw AppError.validation('The proof file must be 5MB or smaller');
          }
        } else {
          fields[part.fieldname] = String(part.value ?? '');
        }
      }

      const body = createRenewalRequestSchema.parse({
        planCode: fields.planCode,
        paymentReference: fields.paymentReference,
      });

      let proofName: string | null = null;
      if (fileBuffer && fileBuffer.length > 0) {
        if (fileBuffer.length > MAX_PROOF_BYTES) throw AppError.validation('The proof file must be 5MB or smaller');
        const kind = detectProofKind(fileBuffer);
        if (!kind) throw AppError.validation('Proof must be a PNG, JPEG, WEBP image or a PDF');
        proofName = saveProof(config.renewalProofDir, c.tenantId, fileBuffer, kind);
      }

      try {
        const created = await createRenewalRequest(db.pool, {
          tenantId: c.tenantId,
          shopId: c.shopId,
          requestedBy: c.userId,
          planCode: body.planCode,
          paymentReference: body.paymentReference,
          proofPath: proofName,
        });
        // After the row is committed; a mail problem must never undo or fail the request.
        void notifyVendorOfRequest(mailer, config.subscriptionNotifyEmail, created).catch((error: unknown) => {
          request.log.error({ err: error }, 'Renewal request vendor notification failed');
        });
        reply.status(201).send({ success: true, data: created, requestId: request.id });
      } catch (err) {
        // The row rolled back, so nothing references the file.
        if (proofName) deleteProof(config.renewalProofDir, proofName);
        throw err;
      }
    },
  );

  app.post(
    '/v1/subscription/renewal-requests/:requestId/cancel',
    { preHandler: [authenticateSubscription] },
    async (request, reply) => {
      const c = caller(request);
      await assertCallerCanRenew(db.db, c);
      const { requestId } = idParamSchema.parse(request.params);
      await cancelRenewalRequest(db.pool, c.tenantId, requestId, c.userId);
      reply.status(200).send({ success: true, data: { id: requestId }, requestId: request.id });
    },
  );
}
