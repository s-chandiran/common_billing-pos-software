import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  AuthService,
  normalizeTenantCode,
  type AdminMfaPolicy,
  type MfaTokenPayload,
} from '@retail-pos/domain-core';
import {
  checkSignupAvailabilitySchema,
  emailLoginSchema,
  forgotConfirmSchema,
  forgotContactSchema,
  loginSchema,
  sendSignupCodeSchema,
  signupTenantSchema,
  updateShopSettingsSchema,
  verifySignupCodeSchema,
} from '@retail-pos/shared-validation';
import { z } from 'zod';
import type { DatabaseConnection } from '../infrastructure/database/connection.js';
import {
  isSessionRevoked,
  SqliteSessionRepository,
  SqliteUserRepository,
} from '../infrastructure/database/repositories/auth.repository.js';
import { SqlTenantRepository } from '../infrastructure/database/repositories/tenant.repository.js';
import { SqlTerminalRepository } from '../infrastructure/database/repositories/terminal.repository.js';
import { burnPasswordCheck, verifyPassword } from '../infrastructure/auth/password.js';
import { createTokenSigner } from '../infrastructure/auth/token-signer.js';
import { hashRefreshToken } from '../infrastructure/database/seed.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import {
  findShopLogo,
  getShopSettings,
  listShopLogos,
  updateShopSettings,
  updateShopLogo,
} from '../application/settings.service.js';
import { signupPharmacy } from '../application/signup.service.js';
import {
  SEND_CODE_MESSAGE,
  checkSignupAvailability,
  normalizeTarget,
  sendSignupCode,
  verifySignupCode,
} from '../application/signup-verification.service.js';
import {
  confirmForgotPassword,
  lookupForgotContact,
  sendForgotCode,
} from '../application/password-reset.service.js';
import { buildSignupNotifier } from '../application/platform-notification-settings.service.js';
import {
  createAdminMfaPolicy,
  sendAdminOtp,
  verifyAdminOtp,
  type AdminOtpContext,
} from '../application/admin-otp.service.js';
import { createRenewalMailer } from '../infrastructure/notifications/renewal-mailer.js';
import type { NodeEnv, ServerConfig } from '../config/index.js';
import { AppError } from '../shared/errors/app-error.js';
import { LoginFailureLimiter, safeLogField } from '../shared/security/login-failure-limiter.js';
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
  adminMfa?: AdminMfaPolicy,
): AuthService {
  const userRepo = new SqliteUserRepository(db.db);
  const sessionRepo = new SqliteSessionRepository(db.db, db.pool);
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
    ...(adminMfa ? { adminMfa } : {}),
  });
}

export interface AdminMfaRouteOptions {
  /** ADMIN_OTP_DISABLED — emergency bypass. Default false: the factor is enforced. */
  disabled: boolean;
  disabledReason: string | null;
  nodeEnv: NodeEnv;
  /** Development convenience: log an undeliverable code. Default false (explicit opt-in). */
  logCodes?: boolean;
}

export async function registerAuthRoutes(
  app: FastifyInstance,
  db: DatabaseConnection,
  jwtSecret: string,
  shopLogoDir: string,
  licenseEnforcementDisabled = false,
  platform: Pick<ServerConfig, 'platformMail' | 'platformWhatsapp' | 'signupVerifyPhone'> = {
    platformMail: null,
    platformWhatsapp: null,
    signupVerifyPhone: false,
  },
  adminMfaOptions: AdminMfaRouteOptions = { disabled: false, disabledReason: null, nodeEnv: 'development' },
): Promise<void> {
  const tokenSigner = createTokenSigner(jwtSecret);
  // Logging an undeliverable code is an explicit dev opt-in (ADMIN_OTP_LOG_CODES) and is never
  // honoured in production — NODE_ENV defaults to 'development', so it cannot be the only guard.
  const adminOtpCtx: AdminOtpContext = {
    pool: db.pool,
    db: db.db,
    mailer: createRenewalMailer(db.db, platform, app.log),
    log: app.log,
    logCodes: adminMfaOptions.logCodes === true && adminMfaOptions.nodeEnv !== 'production',
    jwtSecret,
  };
  const authService = createAuthService(
    db,
    jwtSecret,
    licenseEnforcementDisabled,
    createAdminMfaPolicy({
      ...adminOtpCtx,
      tokenSigner,
      disabled: adminMfaOptions.disabled,
      disabledReason: adminMfaOptions.disabledReason,
    }),
  );
  // Same construction path as the vendor-admin test route, so a test exercises the real gate.
  const signupNotifier = buildSignupNotifier(db.db, platform, app.log);
  const verifyOptions = { verifyPhone: platform.signupVerifyPhone };
  const authenticate = createAuthenticateMiddleware(
    (token) => tokenSigner.verifyAccessToken(token),
    (sessionId) => isSessionRevoked(db.db, sessionId),
  );
  const loginLimiter = new LoginFailureLimiter({ max: 5, windowMs: 15 * 60 * 1000 });

  // An expired pharmacy's owner gets a token that only opens the Subscription screen. It is
  // recorded separately so a support question ("how did they get in?") has an answer.
  const auditRenewalOnlyLogin = (result: { shop: { id: string }; user: { id: string; username: string } }) =>
    writeAuditLog(db.db, {
      shopId: result.shop.id,
      userId: result.user.id,
      action: 'RENEWAL_ONLY_SESSION_ISSUED',
      entityType: 'session',
      entityId: null,
      metadata: { username: result.user.username },
    });

  // 5 FAILED attempts per 15 minutes per ip + pharmacy + username. Successful logins and
  // non-credential rejections (ALREADY_LOGGED_IN, licence, disabled tenant) are refunded, so a
  // cashier who signs in and out repeatedly is never locked out by their own correct password.
  // Keyed per account so one flooded account can't lock out every other login behind the same
  // NAT'd IP. Normalised exactly as the lookup will: tenant codes trimmed + upper-cased, and
  // MySQL's case-/trailing-space-insensitive collation treats "Admin" and "admin " as one user.
  app.post('/v1/auth/login', async (request, reply) => {
    // Email-first (self-signed-up owners, no Pharmacy Code): tried first because its
    // schema requires `email`, which the legacy body never sends. Falls through to the
    // legacy Pharmacy Code + Username path for every existing/legacy account.
    const emailAttempt = emailLoginSchema.safeParse(request.body);

    if (emailAttempt.success) {
      const email = normalizeTarget('email', emailAttempt.data.email);
      const limiterKey = LoginFailureLimiter.key(request.ip, '', email);
      if (!loginLimiter.acquire(limiterKey)) {
        reply.header('Retry-After', String(loginLimiter.retryAfterSeconds(limiterKey)));
        throw new AppError('TOO_MANY_ATTEMPTS', 'Too many login attempts. Please wait before trying again.', 429);
      }

      const result = await authService
        .loginWithEmail({
          email,
          password: emailAttempt.data.password,
          verifyPassword,
          burnPasswordCheck,
          allowRenewalOnly: true,
        })
        .catch((error: unknown) => {
          const code = error instanceof Error && 'code' in error ? (error as { code?: unknown }).code : undefined;
          if (code !== 'UNAUTHORIZED') loginLimiter.refund(limiterKey);
          request.log.warn(
            { event: 'LOGIN_FAILED', email: safeLogField(email), ip: request.ip, code: typeof code === 'string' ? code : undefined },
            'login_failed',
          );
          throw error;
        });
      loginLimiter.reset(limiterKey);

      if ('renewalOnly' in result) {
        await auditRenewalOnlyLogin(result);
        reply.status(200).send({ success: true, data: result, requestId: request.id });
        return;
      }
      if ('mfaRequired' in result) {
        reply.status(200).send({ success: true, data: result, requestId: request.id });
        return;
      }

      await writeAuditLog(db.db, {
        shopId: result.shop.id,
        userId: result.user.id,
        action: 'LOGIN_SUCCESS',
        entityType: 'session',
        entityId: null,
        metadata: { username: result.user.username },
      });

      reply.status(200).send({ success: true, data: result, requestId: request.id });
      return;
    }

    const body = loginSchema.parse(request.body);
    const tenantCode = normalizeTenantCode(
      body.tenantCode && body.tenantCode.trim() !== '' ? body.tenantCode : DEFAULT_TENANT_CODE,
    );
    const limiterKey = LoginFailureLimiter.key(request.ip, tenantCode, body.username.trim().toLowerCase());
    if (!loginLimiter.acquire(limiterKey)) {
      reply.header('Retry-After', String(loginLimiter.retryAfterSeconds(limiterKey)));
      throw new AppError('TOO_MANY_ATTEMPTS', 'Too many login attempts. Please wait before trying again.', 429);
    }

    const result = await authService
      .login({
        tenantCode: body.tenantCode ?? DEFAULT_TENANT_CODE,
        username: body.username,
        password: body.password,
        verifyPassword,
        burnPasswordCheck,
        allowRenewalOnly: true,
      })
      .catch((error: unknown) => {
        const code = error instanceof Error && 'code' in error ? (error as { code?: unknown }).code : undefined;
        // Only a bad credential (or unknown pharmacy/user, indistinguishable by design) counts.
        if (code !== 'UNAUTHORIZED') loginLimiter.refund(limiterKey);
        // audit_logs.shop_id is NOT NULL and an unknown pharmacy/user has no shop, so
        // failures go to the structured server log (alertable) rather than that table.
        // Never log the password; caller-supplied text is sanitised and truncated.
        request.log.warn(
          {
            event: 'LOGIN_FAILED',
            tenantCode: safeLogField(tenantCode),
            username: safeLogField(body.username),
            ip: request.ip,
            code: typeof code === 'string' ? code : undefined,
          },
          'login_failed',
        );
        throw error;
      });
    // A correct password clears this account's failure history from this IP.
    loginLimiter.reset(limiterKey);

    if ('renewalOnly' in result) {
      await auditRenewalOnlyLogin(result);
      reply.status(200).send({ success: true, data: result, requestId: request.id });
      return;
    }
    if ('mfaRequired' in result) {
      reply.status(200).send({ success: true, data: result, requestId: request.id });
      return;
    }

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
  });

  const codeRouteRateLimit = (max: number) => ({
    max,
    timeWindow: '15 minutes',
    // IP only — nothing from the body may appear in a key (see the signup note below).
    // Per-target throttling lives in signup-verification.service.ts, not here.
    keyGenerator: (request: FastifyRequest) => request.ip,
    errorResponseBuilder: (request: FastifyRequest) => ({
      success: false,
      error: {
        code: 'TOO_MANY_ATTEMPTS',
        message: 'Too many requests. Please wait before trying again.',
      },
      requestId: request.id,
    }),
  });

  // Public, unauthenticated. Refuses an already-registered email/phone with 409 (no code sent),
  // otherwise sends a code. This tells the caller the address is registered — a deliberate
  // product decision; the IP limit below and the per-target caps are the brakes. See sendSignupCode().
  app.post(
    '/v1/auth/signup/send-code',
    { config: { rateLimit: codeRouteRateLimit(10) } },
    async (request, reply) => {
      const body = sendSignupCodeSchema.parse(request.body);
      await sendSignupCode(
        db.pool,
        signupNotifier,
        { channel: body.channel, target: body.target, ip: request.ip },
        verifyOptions,
      );
      reply.status(200).send({
        success: true,
        data: { sent: true, message: SEND_CODE_MESSAGE },
        requestId: request.id,
      });
    },
  );

  // Tells the signup form whether the mobile number must be verified (SIGNUP_VERIFY_PHONE), so
  // it shows a Verify button only when the server will actually accept one. Public; the answer
  // is a single deployment-wide boolean, and the server enforces it regardless of the form.
  app.get(
    '/v1/auth/signup/config',
    { config: { rateLimit: codeRouteRateLimit(30) } },
    async (request, reply) => {
      reply.status(200).send({
        success: true,
        data: { verifyPhone: verifyOptions.verifyPhone },
        requestId: request.id,
      });
    },
  );

  // Called when the Account step is submitted (before the Shop step): is the email or mobile
  // number already registered? Public and IP rate-limited; it reveals registered addresses on
  // purpose, like send-code. Final uniqueness is still enforced at signup.
  app.post(
    '/v1/auth/signup/check-availability',
    { config: { rateLimit: codeRouteRateLimit(20) } },
    async (request, reply) => {
      const body = checkSignupAvailabilitySchema.parse(request.body);
      const data = await checkSignupAvailability(db.db, body, verifyOptions);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  // Public. `{ found }` is the only answer — the username is not returned until a code
  // is confirmed. Zero matches and a shared phone (more than one active user) are both
  // `found: false`, so the reset option stays hidden.
  app.post(
    '/v1/auth/forgot/lookup',
    { config: { rateLimit: codeRouteRateLimit(20) } },
    async (request, reply) => {
      const body = forgotContactSchema.parse(request.body);
      const data = await lookupForgotContact(db.db, body.contact);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  app.post(
    '/v1/auth/forgot/send-code',
    { config: { rateLimit: codeRouteRateLimit(10) } },
    async (request, reply) => {
      const body = forgotContactSchema.parse(request.body);
      await sendForgotCode(db.pool, signupNotifier, { contact: body.contact });
      reply.status(200).send({
        success: true,
        data: { sent: true, message: SEND_CODE_MESSAGE },
        requestId: request.id,
      });
    },
  );

  // Sets the password and returns the username. Does not issue a session.
  app.post(
    '/v1/auth/forgot/confirm',
    { config: { rateLimit: codeRouteRateLimit(10) } },
    async (request, reply) => {
      const body = forgotConfirmSchema.parse(request.body);
      const data = await confirmForgotPassword(db.pool, db.db, body);
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  app.post(
    '/v1/auth/signup/verify-code',
    { config: { rateLimit: codeRouteRateLimit(30) } },
    async (request, reply) => {
      const body = verifySignupCodeSchema.parse(request.body);
      await verifySignupCode(db.db, body);
      reply.status(200).send({
        success: true,
        data: { verified: true },
        requestId: request.id,
      });
    },
  );

  // Public self-service signup — the only unauthenticated route able to create a tenant.
  // Email and mobile must both have been verified with a one-time code; the Pharmacy Code is
  // generated by the system. Verification is consumed in the same transaction as the tenant,
  // so a failed signup keeps the codes valid. Always issues a TRIAL license (14 days,
  // license_plans); trial length is never client-supplied.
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
      const created = await signupPharmacy(db.pool, body, verifyOptions);

      // Log the new pharmacy straight in, same result shape as /v1/auth/login. After commit.
      // The owner account logs in with email + password — no Pharmacy Code/username needed.
      const result = await authService.loginWithEmail({
        email: normalizeTarget('email', body.contactEmail),
        password: body.adminPassword,
        verifyPassword,
      });

      // Best effort, after commit: a failed welcome message must never fail a signup that
      // already succeeded. The notifier logs its own failures.
      void signupNotifier
        .sendWelcome({
          ownerName: body.contactName,
          loginEmail: created.contactEmail ?? body.contactEmail,
          pharmacyName: body.displayName,
          tenantCode: created.tenantCode,
          email: created.contactEmail ?? body.contactEmail,
          phone: created.contactPhone ?? body.contactPhone,
        })
        .catch((error: unknown) => {
          request.log.error({ err: error }, 'Signup welcome notification failed');
        });

      reply.status(201).send({
        success: true,
        data: result,
        requestId: request.id,
      });
    },
  );

  // --- Vendor-portal second factor -------------------------------------------------------------
  // The only routes that accept the MFA challenge token (a third signing key: it fails signature
  // verification everywhere else, including /refresh, /logout and every authenticate() route).
  // The token travels in the Authorization header, never in a URL or log field. The user id used
  // for every per-user limit comes from the VERIFIED token, never from the body.
  function requireMfaToken(request: FastifyRequest): MfaTokenPayload {
    const header = request.headers.authorization;
    const raw = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const payload = raw ? tokenSigner.verifyMfaToken?.(raw) : null;
    if (!payload) throw new AppError('UNAUTHORIZED', 'This sign-in has expired. Please sign in again.', 401);
    return payload;
  }

  app.post(
    '/v1/auth/admin-otp/send',
    { config: { rateLimit: codeRouteRateLimit(10) } },
    async (request, reply) => {
      const data = await sendAdminOtp(adminOtpCtx, requireMfaToken(request));
      reply.status(200).send({ success: true, data, requestId: request.id });
    },
  );

  app.post(
    '/v1/auth/admin-otp/verify',
    { config: { rateLimit: codeRouteRateLimit(30) } },
    async (request, reply) => {
      const token = requireMfaToken(request);
      const body = z.object({ code: z.string().min(1).max(16) }).parse(request.body);
      const { userId } = await verifyAdminOtp(adminOtpCtx, token, body.code);
      // The code is consumed and the challenge completed; this is the only path that turns that
      // into a normal session (access + refresh token).
      const result = await authService.completeAdminMfaLogin(userId);
      reply.status(200).send({ success: true, data: result, requestId: request.id });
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
      const settings = await updateShopSettings(db, shopId, patch, request.auth?.sub ?? null);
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
      // The superseded file is kept on purpose: shop_logo_history points at it.
      let settings;
      try {
        settings = await updateShopLogo(db, shopId, storedName, {
          originalName: file.filename ? safeLogoFileName(file.filename) : null,
          uploadedBy: request.auth?.sub ?? null,
        });
      } catch (err) {
        // The DB write rolled back, so nothing references the new file.
        unlinkQuietly(filePath);
        throw err;
      }
      reply.status(200).send({
        success: true,
        data: settings,
        requestId: request.id,
      });
    },
  );

  app.get(
    '/v1/settings/logo/history',
    { preHandler: [authenticate, authorize('settings.view')] },
    async (request, reply) => {
      const shopId = requireShopId(request);
      reply.status(200).send({
        success: true,
        data: await listShopLogos(db.db, shopId),
        requestId: request.id,
      });
    },
  );

  app.get(
    '/v1/settings/logo/history/:id',
    { preHandler: [authenticate, authorize('settings.view')] },
    async (request, reply) => {
      const shopId = requireShopId(request);
      const { id } = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
      const entry = await findShopLogo(db.db, shopId, id);
      if (!entry) {
        throw AppError.notFound('Logo not found');
      }

      const ext = entry.fileName.slice(entry.fileName.lastIndexOf('.')).toLowerCase();
      const mimeType = LOGO_EXT_TO_MIME[ext] ?? 'application/octet-stream';
      let buffer: Buffer;
      try {
        buffer = readFileSync(resolve(join(shopLogoDir, entry.fileName)));
      } catch {
        throw AppError.notFound('Logo file not found');
      }

      reply
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Disposition', `inline; filename="${basename(entry.fileName)}"`)
        .type(mimeType)
        .send(buffer);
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
