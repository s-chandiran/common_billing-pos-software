import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AuthService } from '@retail-pos/domain-core';
import { loginSchema, signupTenantSchema, updateShopSettingsSchema } from '@retail-pos/shared-validation';
import { z } from 'zod';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import {
  isSessionRevoked,
  SqliteSessionRepository,
  SqliteUserRepository,
} from '../infrastructure/database/repositories/auth.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { SqlTerminalRepository } from '../infrastructure/database/repositories/terminal.repository.js';
import { verifyPassword } from '../infrastructure/auth/password.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import { hashRefreshToken } from '../infrastructure/database/seed.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import { getShopSettings, updateShopSettings, updateShopLogo } from '../application/settings.service.js';
import { createTenant } from '../application/tenant-admin.service.js';
import { AppError } from '../shared/errors/app-error.js';
import {
  authorize,
  createAuthenticateMiddleware,
  requireShopId,
} from '../shared/middleware/auth.middleware.js';

const refreshSchema = z.object({
  refreshToken: z.string().min(1),
});

const DEFAULT_TENANT_CODE = 'DEFAULT';

// Raster formats only. SVG is deliberately absent: it is a script-bearing document, and
// this file is served back from the API's own origin — the moment anything renders a logo
// anywhere but an <img> (a new tab, an object/embed, a future admin preview), a stored
// SVG becomes stored XSS against a session holding POS tokens. The existing `.svg` entry
// in LOGO_EXT_TO_MIME is kept so a logo uploaded before this change still renders rather
// than 404ing; it just cannot be set any more.
const LOGO_MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};

const LOGO_EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

function safeLogoFileName(original: string): string {
  const base = basename(original.replace(/\\/g, '/')) || 'logo';
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180);
}

function unlinkQuietly(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch {
    // Best-effort cleanup of a superseded logo file.
  }
}

export function createAuthService(
  db: DatabaseConnection,
  jwtSecret: string,
  licenseEnforcementDisabled = false,
): AuthService {
  const userRepo = new SqliteUserRepository(db.db);
  const sessionRepo = new SqliteSessionRepository(db.db);
  const tenantRepo = new SqlTenantRepository(db.db);
  const terminalRepo = new SqlTerminalRepository(db.db);
  const tokenSigner = createTokenSigner(jwtSecret);

  return new AuthService({
    userRepo,
    sessionRepo,
    tenantRepo,
    terminalRepo,
    tokenSigner,
    hashRefreshToken,
    licenseEnforcementDisabled,
  });
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  shopLogoDir: string,
  licenseEnforcementDisabled = false,
): Promise<void> {
  const authService = createAuthService(db, jwtSecret, licenseEnforcementDisabled);
  const tokenSigner = createTokenSigner(jwtSecret);
  const authenticate = createAuthenticateMiddleware(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
  );

  app.post(
    '/v1/auth/login',
    {
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '15 minutes',
          // Body isn't parsed yet at the default 'onRequest' hook — run at 'preHandler' so
          // keyGenerator can read the attempted username.
          hook: 'preHandler',
          keyGenerator: (request) => {
            // Keyed by IP + attempted username/tenant so one flooded account can't lock out
            // every other login sharing the same NAT'd IP (e.g. terminals in one pharmacy).
            const body = request.body as { username?: unknown; tenantCode?: unknown } | undefined;
            const username = typeof body?.username === 'string' ? body.username.toLowerCase() : '';
            const tenantCode = typeof body?.tenantCode === 'string' ? body.tenantCode : DEFAULT_TENANT_CODE;
            return `${request.ip}:${tenantCode}:${username}`;
          },
          errorResponseBuilder: (request) => ({
            success: false,
            error: {
              code: 'TOO_MANY_ATTEMPTS',
              message: 'Too many login attempts. Please wait before trying again.',
            },
            requestId: request.id,
          }),
        },
      },
    },
    async (request, reply) => {
      const body = loginSchema.parse(request.body);
      const result = await authService.login({
        tenantCode: body.tenantCode ?? DEFAULT_TENANT_CODE,
        username: body.username,
        password: body.password,
        verifyPassword,
      });

      await writeAuditLog(db.db, {
        shopId: result.shop.id,
        userId: result.user.id,
        action: 'LOGIN_SUCCESS',
        entityType: 'session',
        entityId: null,
        metadata: { username: result.user.username },
      });

      reply.status(200).send({
        success: true,
        data: result,
        requestId: request.id,
      });
    },
  );

  // Public self-service signup. Unverified for now (no email/OTP) — that
  // lands later, tied to the paid-plan upgrade path — so this is the only
  // unauthenticated route able to create a tenant, and relies on the rate
  // limit below plus provisionTenant()'s duplicate-tenantCode check to blunt
  // scripted abuse. Always issues a TRIAL license (14 days, license_plans);
  // trial length is never client-supplied.
  app.post(
    '/v1/auth/signup',
    {
      config: {
        rateLimit: {
          max: 5,
          timeWindow: '15 minutes',
          // Keyed on the client IP ALONE, so no preHandler hook is needed (nothing from
          // the body is read). The key used to include the submitted tenantCode, which
          // the caller chooses freely: rotating it handed one script an unlimited supply
          // of buckets, and therefore unlimited tenant creation. Nothing
          // attacker-controlled may appear in a signup key. Login differs on purpose —
          // there the username identifies a real account worth limiting individually,
          // and the IP is still part of that key.
          keyGenerator: (request) => request.ip,
          errorResponseBuilder: (request) => ({
            success: false,
            error: {
              code: 'TOO_MANY_ATTEMPTS',
              message: 'Too many signup attempts. Please wait before trying again.',
            },
            requestId: request.id,
          }),
        },
      },
    },
    async (request, reply) => {
      const body = signupTenantSchema.parse(request.body);
      await createTenant(db.pool, {
        tenantCode: body.tenantCode,
        displayName: body.displayName,
        contactName: body.contactName,
        contactPhone: body.contactPhone,
        contactEmail: body.contactEmail,
        adminUsername: body.adminUsername,
        adminPassword: body.adminPassword,
      });

      // Log the new pharmacy straight in, same result shape as /v1/auth/login.
      const result = await authService.login({
        tenantCode: body.tenantCode,
        username: body.adminUsername,
        password: body.adminPassword,
        verifyPassword,
      });

      reply.status(201).send({
        success: true,
        data: result,
        requestId: request.id,
      });
    },
  );

  // Both token routes are unauthenticated and accept a bearer-equivalent secret in the
  // body, so they are guessable in exactly the way /login is. Keyed by IP, with a ceiling
  // far above real use: a POS client refreshes about every 15 minutes and several
  // terminals can share one NAT'd address.
  const tokenRouteRateLimit = {
    max: 60,
    timeWindow: '15 minutes',
    keyGenerator: (request: FastifyRequest) => request.ip,
    errorResponseBuilder: (request: FastifyRequest) => ({
      success: false,
      error: {
        code: 'TOO_MANY_ATTEMPTS',
        message: 'Too many requests. Please wait before trying again.',
      },
      requestId: request.id,
    }),
  };

  app.post(
    '/v1/auth/refresh',
    { config: { rateLimit: tokenRouteRateLimit } },
    async (request, reply) => {
      const body = refreshSchema.parse(request.body);
      const result = await authService.refresh(body.refreshToken);

      reply.status(200).send({
        success: true,
        data: result,
        requestId: request.id,
      });
    },
  );

  app.post(
    '/v1/auth/logout',
    { config: { rateLimit: tokenRouteRateLimit } },
    async (request, reply) => {
      const body = refreshSchema.parse(request.body);
      await authService.logout(body.refreshToken);

      reply.status(200).send({
        success: true,
        data: { loggedOut: true },
        requestId: request.id,
      });
    },
  );

  // The /v1/settings routes run authenticate() WITHOUT the license guard, unlike the POS
  // routes registered via createProtectedPreHandlers(). Deliberate: a pharmacy whose
  // licence lapsed can still read and correct its own shop details and print header — the
  // point of the licence block is to stop it *trading* (sales, returns, inventory,
  // reports), not to lock it out of its own name and address while it sorts out a renewal.
  // Login/refresh already report the lapse, so nothing here hides it. Revisit only if a
  // settings write is ever made to carry commercial value.
  app.get(
    '/v1/settings',
    { preHandler: [authenticate, authorize('settings.view')] },
    async (request, reply) => {
      const shopId = requireShopId(request);
      const settings = await getShopSettings(db.db, shopId);
      if (!settings) {
        throw AppError.notFound('Shop settings not found');
      }

      reply.status(200).send({
        success: true,
        data: settings,
        requestId: request.id,
      });
    },
  );

  app.put(
    '/v1/settings',
    { preHandler: [authenticate, authorize('settings.update')] },
    async (request, reply) => {
      const shopId = requireShopId(request);
      const patch = updateShopSettingsSchema.parse(request.body);
      const settings = await updateShopSettings(db.db, shopId, patch);
      if (!settings) {
        throw AppError.notFound('Shop settings not found');
      }

      reply.status(200).send({
        success: true,
        data: settings,
        requestId: request.id,
      });
    },
  );

  app.post(
    '/v1/settings/logo',
    { preHandler: [authenticate, authorize('settings.update')] },
    async (request, reply) => {
      const shopId = requireShopId(request);

      const file = await request.file();
      if (!file) {
        throw AppError.validation('Image file is required (multipart field "file")');
      }

      const ext = LOGO_MIME_TO_EXT[file.mimetype];
      if (!ext) {
        throw AppError.validation('Logo must be a PNG, JPEG or WEBP image');
      }

      let buffer: Buffer;
      try {
        buffer = await file.toBuffer();
      } catch {
        throw AppError.validation('Logo image must be 10MB or smaller');
      }
      if (buffer.length === 0) {
        throw AppError.validation('Logo image is empty');
      }

      const existing = await getShopSettings(db.db, shopId);
      if (!existing) {
        throw AppError.notFound('Shop settings not found');
      }

      const storedName = `shop_${shopId}_${Date.now()}_${safeLogoFileName(file.filename)}${ext}`;
      const filePath = resolve(join(shopLogoDir, storedName));
      if (!filePath.startsWith(resolve(shopLogoDir))) {
        throw AppError.validation('Invalid file name');
      }

      writeFileSync(filePath, buffer);
      if (existing.logoPath) {
        unlinkQuietly(resolve(join(shopLogoDir, existing.logoPath)));
      }

      const settings = await updateShopLogo(db.db, shopId, storedName);
      reply.status(200).send({
        success: true,
        data: settings,
        requestId: request.id,
      });
    },
  );

  app.get(
    '/v1/settings/logo',
    { preHandler: [authenticate, authorize('settings.view')] },
    async (request, reply) => {
      const shopId = requireShopId(request);
      const settings = await getShopSettings(db.db, shopId);
      if (!settings?.logoPath) {
        throw AppError.notFound('Shop logo not set');
      }

      const ext = settings.logoPath.slice(settings.logoPath.lastIndexOf('.')).toLowerCase();
      const mimeType = LOGO_EXT_TO_MIME[ext] ?? 'application/octet-stream';

      let buffer: Buffer;
      try {
        buffer = readFileSync(resolve(join(shopLogoDir, settings.logoPath)));
      } catch {
        throw AppError.notFound('Shop logo file not found');
      }

      // nosniff so a mislabelled byte stream cannot be re-interpreted as HTML, and an
      // inline disposition with an explicit filename so the browser treats it as an image
      // asset rather than a document. Matters most for the legacy `.svg` logos that can
      // no longer be uploaded but may still exist.
      reply
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', `inline; filename="${basename(settings.logoPath)}"`)
        .type(mimeType)
        .send(buffer);
    },
  );

  // Protected probe route for permission testing
  app.get(
    '/v1/auth/me',
    { preHandler: [authenticate] },
    async (request, reply) => {
      reply.status(200).send({
        success: true,
        data: request.auth,
        requestId: request.id,
      });
    },
  );
}
