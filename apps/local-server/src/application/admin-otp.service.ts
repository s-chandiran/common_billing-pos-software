import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import type { Pool } from 'mysql2/promise';
import type { AdminMfaPolicy, AuthUser, MfaTokenPayload, TokenSigner } from '@retail-pos/domain-core';
import { runInTransaction, withNamedLock, type DbClient } from '../infrastructure/database/connection.js';
import { writeAuditLog } from '../infrastructure/database/audit-log.js';
import { MFA_TOKEN_TTL_SECONDS } from '../infrastructure/auth/token-signer.js';
import type { RenewalMailer } from '../infrastructure/notifications/renewal-mailer.js';
import { SIGNUP_BRAND } from '../infrastructure/notifications/signup-notifier.js';
import { AppError } from '../shared/errors/app-error.js';

/**
 * Email one-time code that must be entered after the password before a vendor-portal session
 * exists. See migration 068 for the storage contract and docs/BUSINESS_RULES.md § Vendor portal
 * second factor for the rules this file enforces:
 *
 *  - the code is a 6-digit `randomInt`, stored only as an HMAC (pepper derived from JWT_SECRET),
 *    bound to its challenge id, compared in constant time;
 *  - every check — right or wrong — costs one attempt, taken by a single atomic UPDATE, so
 *    parallel guesses cannot exceed MAX_WRONG_ATTEMPTS;
 *  - consuming the code and completing the challenge happen in ONE transaction of single-row
 *    conditional UPDATEs, so two simultaneous valid submissions yield exactly one success;
 *  - send limits (cooldown + hourly cap) are counted from the database by the verified token's
 *    user id, so they hold across API instances and across superseded rows.
 */

export const OTP_TTL_MS = 10 * 60 * 1000;
export const RESEND_COOLDOWN_MS = 60 * 1000;
export const MAX_SENDS_PER_HOUR = 5;
export const MAX_WRONG_ATTEMPTS = 5;
/** Rows older than this are deleted opportunistically; must stay comfortably above 1 hour,
 *  which is how far back the hourly send cap looks. */
export const RETENTION_MS = 24 * 60 * 60 * 1000;

const INVALID_CODE_MESSAGE = 'That code is invalid or has expired. Request a new one.';
const RESTART_MESSAGE = 'This sign-in has expired. Please sign in again.';

export interface AdminOtpContext {
  pool: Pool;
  db: DbClient;
  mailer: RenewalMailer;
  log: FastifyBaseLogger;
  /** Dev only: write an undeliverable code to the log. Never true in production. */
  logCodes: boolean;
  jwtSecret: string;
}

export function deriveOtpPepper(jwtSecret: string): string {
  return createHmac('sha256', jwtSecret).update('admin-otp-pepper-v1').digest('hex');
}

/** HMAC of the code, bound to its challenge so a code can never verify another challenge. */
export function hmacCode(pepper: string, challengeId: string, code: string): string {
  return createHmac('sha256', pepper).update(`${challengeId}:${code}`).digest('hex');
}

export function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at < 1) return '***';
  const local = email.slice(0, at);
  return `${local.slice(0, 1)}${'*'.repeat(Math.max(2, Math.min(local.length - 1, 6)))}${email.slice(at)}`;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

interface UserScope {
  id: string;
  shop_id: string;
  email: string | null;
  is_active: number;
  tenant_id: string;
}

async function loadUserScope(db: DbClient, userId: string): Promise<UserScope | undefined> {
  return db.get<UserScope>(
    `SELECT u.id, u.shop_id, u.email, u.is_active, s.tenant_id
       FROM users u JOIN shops s ON s.id = u.shop_id
      WHERE u.id = ?`,
    userId,
  );
}

/** A challenge is only valid for the user + tenant the token names; anything else is a restart. */
async function requireLiveChallenge(db: DbClient, token: MfaTokenPayload): Promise<UserScope> {
  const challenge = await db.get<{ expires_at: string; completed_at: string | null }>(
    'SELECT expires_at, completed_at FROM admin_login_challenges WHERE id = ? AND user_id = ?',
    token.jti,
    token.sub,
  );
  const scope = await loadUserScope(db, token.sub);
  if (
    !challenge ||
    challenge.completed_at !== null ||
    challenge.expires_at <= iso(Date.now()) ||
    !scope ||
    scope.is_active !== 1 ||
    scope.tenant_id !== token.tenantId
  ) {
    throw new AppError('UNAUTHORIZED', RESTART_MESSAGE, 401);
  }
  return scope;
}

/** Best-effort audit for events that do not themselves grant anything (sent / failed): a write
 *  failure is logged and never changes the outcome. Success is audited fail-closed instead —
 *  see verifyAdminOtp(). Never put the code, the token or the password in `metadata`. */
async function auditQuietly(
  ctx: AdminOtpContext,
  scope: Pick<UserScope, 'shop_id' | 'id'>,
  action: string,
  metadata: Record<string, unknown>,
): Promise<void> {
  try {
    await writeAuditLog(ctx.db, {
      shopId: scope.shop_id,
      userId: scope.id,
      action,
      entityType: 'admin_login',
      entityId: typeof metadata.challengeId === 'string' ? metadata.challengeId : null,
      metadata,
    });
  } catch (error) {
    ctx.log.error({ err: error, action }, 'Admin OTP audit write failed');
  }
}

/**
 * The policy AuthService calls once a vendor-portal password has verified. `startChallenge`
 * creates the challenge and the token; it does NOT send mail (the page calls /send next), and an
 * account with no email is refused here so no token — and certainly no session — ever exists.
 */
export function createAdminMfaPolicy(
  ctx: AdminOtpContext & {
    tokenSigner: TokenSigner;
    disabled: boolean;
    disabledReason: string | null;
  },
): AdminMfaPolicy {
  return {
    disabled: ctx.disabled,

    async onBypassed(user: AuthUser) {
      // Fail closed: if the bypass cannot be recorded, the login does not proceed either.
      await writeAuditLog(ctx.db, {
        shopId: user.shopId,
        userId: user.id,
        action: 'ADMIN_MFA_BYPASSED',
        entityType: 'admin_login',
        entityId: null,
        metadata: { reason: ctx.disabledReason ?? 'ADMIN_OTP_DISABLED' },
      });
    },

    async startChallenge(user, tenant) {
      const sign = ctx.tokenSigner.signMfaToken;
      if (!sign) throw AppError.internal('MFA tokens are not supported by this token signer');

      const row = await ctx.db.get<{ email: string | null }>('SELECT email FROM users WHERE id = ?', user.id);
      const email = row?.email?.trim() ?? '';
      if (!email) {
        throw new AppError(
          'FORBIDDEN',
          'No email address is set for this account, so a sign-in code cannot be sent. Ask another vendor administrator to add one.',
          403,
        );
      }

      const now = Date.now();
      const challengeId = randomUUID();
      await ctx.db.run(
        `INSERT INTO admin_login_challenges (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
        challengeId,
        user.id,
        iso(now),
        iso(now + MFA_TOKEN_TTL_SECONDS * 1000),
      );
      // Bounded housekeeping: ON DELETE CASCADE removes the challenge's code rows with it. A
      // failure here must never block a login.
      try {
        await ctx.db.run('DELETE FROM admin_login_challenges WHERE created_at < ?', iso(now - RETENTION_MS));
      } catch (error) {
        ctx.log.warn({ err: error }, 'Admin login challenge cleanup failed');
      }

      const mfaToken = sign.call(ctx.tokenSigner, { sub: user.id, tenantId: tenant.id, jti: challengeId });
      return {
        mfaRequired: true as const,
        mfaToken,
        expiresInSeconds: MFA_TOKEN_TTL_SECONDS,
        maskedEmail: maskEmail(email),
      };
    },
  };
}

function tooMany(retryAfterSeconds?: number): AppError {
  return new AppError(
    'TOO_MANY_ATTEMPTS',
    'Too many codes requested. Please wait before trying again.',
    429,
    retryAfterSeconds != null ? { retryAfterSeconds } : undefined,
  );
}

/** Issues (or re-issues) the code for the challenge the token names and emails it. */
export async function sendAdminOtp(
  ctx: AdminOtpContext,
  token: MfaTokenPayload,
): Promise<{ maskedEmail: string; resendAfterSeconds: number }> {
  const pepper = deriveOtpPepper(ctx.jwtSecret);
  const code = String(randomInt(100000, 1000000));
  const otpId = randomUUID();

  // Serialize sends per user (named lock — works before any row exists) so parallel requests
  // cannot all pass the cooldown/cap check, then supersede + insert in one transaction.
  const locked = await withNamedLock(ctx.pool, hmacCode(pepper, 'send-lock', token.sub).slice(0, 64), 5, async (tx) => {
    const scope = await requireLiveChallenge(tx, token);
    const email = scope.email?.trim() ?? '';
    if (!email) {
      throw new AppError('FORBIDDEN', 'No email address is set for this account.', 403);
    }

    const nowMs = Date.now();
    const lastHour = await tx.all<{ created_at: string }>(
      'SELECT created_at FROM admin_login_otps WHERE user_id = ? AND created_at > ? ORDER BY created_at DESC',
      scope.id,
      iso(nowMs - 60 * 60 * 1000),
    );
    const newest = lastHour[0];
    if (newest) {
      const sinceMs = nowMs - Date.parse(newest.created_at);
      if (sinceMs < RESEND_COOLDOWN_MS) throw tooMany(Math.ceil((RESEND_COOLDOWN_MS - sinceMs) / 1000));
    }
    // Counts every row ever issued in the window — superseded ones included — because the cap is
    // really a limit on guesses (each code carries MAX_WRONG_ATTEMPTS of them).
    if (lastHour.length >= MAX_SENDS_PER_HOUR) throw tooMany();

    await tx.run(
      `UPDATE admin_login_otps SET superseded_at = ?
        WHERE challenge_id = ? AND consumed_at IS NULL AND superseded_at IS NULL`,
      iso(nowMs),
      token.jti,
    );
    await tx.run(
      `INSERT INTO admin_login_otps
         (id, challenge_id, user_id, code_hmac, attempts, expires_at, created_at)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      otpId,
      token.jti,
      scope.id,
      hmacCode(pepper, token.jti, code),
      iso(nowMs + OTP_TTL_MS),
      iso(nowMs),
    );
    return { scope, email };
  });
  if (!locked.acquired) throw tooMany();
  const { scope, email } = locked.result;

  // Delivery runs after the lock/transaction are released (SMTP can take seconds).
  const minutes = OTP_TTL_MS / 60000;
  const accepted = await ctx.mailer.send({
    to: email,
    subject: `${code} is your ${SIGNUP_BRAND} admin sign-in code`,
    text: `${code} is your ${SIGNUP_BRAND} admin sign-in code.\nIt expires in ${minutes} minutes.\n\nIf you did not just try to sign in to the vendor portal, change your password now — someone has it.`,
    html: `<p><strong style="font-size:20px;letter-spacing:2px">${code}</strong> is your ${SIGNUP_BRAND} admin sign-in code.<br>It expires in ${minutes} minutes.</p><p>If you did not just try to sign in to the vendor portal, change your password now — someone has it.</p>`,
  });

  if (accepted) {
    await ctx.pool.query('UPDATE admin_login_otps SET sent_at = ? WHERE id = ?', [iso(Date.now()), otpId]);
  } else if (ctx.logCodes) {
    // Development convenience only (same rule as signup): the code goes to the log when the mail
    // gate is closed. buildAdminMfaContext() passes logCodes=false in production.
    ctx.log.info({ userId: scope.id, code }, 'ADMIN OTP not sent — logged instead (development only)');
  } else {
    await auditQuietly(ctx, scope, 'ADMIN_OTP_SEND_FAILED', { challengeId: token.jti });
    // No session, and the code just stored is useless to the caller: it was never delivered.
    throw new AppError(
      'INTERNAL_ERROR',
      'We could not email the sign-in code. Check the platform email settings, then try again.',
      503,
    );
  }

  await auditQuietly(ctx, scope, 'ADMIN_OTP_SENT', { challengeId: token.jti, delivered: accepted });
  return { maskedEmail: maskEmail(email), resendAfterSeconds: RESEND_COOLDOWN_MS / 1000 };
}

/**
 * Checks a submitted code. On success it consumes the code, completes the challenge and writes
 * the success audit row ALL in one transaction, then returns the user id for
 * AuthService.completeAdminMfaLogin(). If that audit write throws, the transaction rolls back and
 * the code is not consumed — authentication fails closed when its mandatory audit cannot be kept.
 */
export async function verifyAdminOtp(
  ctx: AdminOtpContext,
  token: MfaTokenPayload,
  rawCode: string,
): Promise<{ userId: string }> {
  const pepper = deriveOtpPepper(ctx.jwtSecret);
  const code = rawCode.trim();
  const invalid = () => new AppError('INVALID_CODE', INVALID_CODE_MESSAGE, 400);

  const scope = await requireLiveChallenge(ctx.db, token);
  if (!/^\d{6}$/.test(code)) throw invalid();

  const nowIso = iso(Date.now());
  const otp = await ctx.db.get<{ id: string; code_hmac: string }>(
    `SELECT id, code_hmac FROM admin_login_otps
      WHERE challenge_id = ? AND user_id = ? AND consumed_at IS NULL AND superseded_at IS NULL
      ORDER BY created_at DESC LIMIT 1`,
    token.jti,
    scope.id,
  );
  if (!otp) throw invalid();

  // One attempt is spent per check, atomically — including this one if the code is right.
  // Five parallel wrong guesses cannot all slip under the cap: only rows that still have
  // attempts left and are live are updated, and each UPDATE is a single statement.
  const claimed = await ctx.db.run(
    `UPDATE admin_login_otps SET attempts = attempts + 1
      WHERE id = ? AND consumed_at IS NULL AND superseded_at IS NULL AND attempts < ? AND expires_at > ?`,
    otp.id,
    MAX_WRONG_ATTEMPTS,
    nowIso,
  );
  if (claimed.changes !== 1) throw invalid();

  const submitted = Buffer.from(hmacCode(pepper, token.jti, code), 'hex');
  const stored = Buffer.from(otp.code_hmac, 'hex');
  if (submitted.length !== stored.length || !timingSafeEqual(submitted, stored)) {
    await auditQuietly(ctx, scope, 'ADMIN_OTP_FAILED', { challengeId: token.jti });
    throw invalid();
  }

  await runInTransaction(ctx.pool, async (tx) => {
    const consumed = await tx.run(
      `UPDATE admin_login_otps SET consumed_at = ?
        WHERE id = ? AND consumed_at IS NULL AND superseded_at IS NULL AND expires_at > ?`,
      nowIso,
      otp.id,
      nowIso,
    );
    if (consumed.changes !== 1) throw invalid();

    const completed = await tx.run(
      `UPDATE admin_login_challenges SET completed_at = ?
        WHERE id = ? AND user_id = ? AND completed_at IS NULL AND expires_at > ?`,
      nowIso,
      token.jti,
      scope.id,
      nowIso,
    );
    if (completed.changes !== 1) throw invalid();

    // Fail-closed audit: part of the same transaction on purpose.
    await writeAuditLog(tx, {
      shopId: scope.shop_id,
      userId: scope.id,
      action: 'ADMIN_OTP_VERIFIED',
      entityType: 'admin_login',
      entityId: token.jti,
      metadata: { challengeId: token.jti },
    });
  });

  return { userId: scope.id };
}
