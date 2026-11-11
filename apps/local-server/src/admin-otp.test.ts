import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthUser } from '@retail-pos/domain-core';
import {
  MAX_SENDS_PER_HOUR,
  MAX_WRONG_ATTEMPTS,
  createAdminMfaPolicy,
  sendAdminOtp,
  verifyAdminOtp,
  type AdminOtpContext,
} from './application/admin-otp.service.js';
import { provisionTenant } from './application/tenant-provisioning.service.js';
import { createTokenSigner } from './infrastructure/auth/token-signer.js';
import { createDatabaseConnection, type DatabaseConnection } from './infrastructure/database/connection.js';
import { runMigrations } from './infrastructure/database/migrate.js';
import type { RenewalMail, RenewalMailer } from './infrastructure/notifications/renewal-mailer.js';

// Needs a real MySQL (DB_* env) — use a scratch database, never pos_hospital.
const dbConfig =
  process.env.DB_USER && process.env.DB_NAME
    ? {
        host: process.env.DB_HOST ?? '127.0.0.1',
        port: parseInt(process.env.DB_PORT ?? '3306', 10),
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD ?? '',
        database: process.env.DB_NAME,
      }
    : null;

const JWT_SECRET = 'admin-otp-test-secret-min-16-chars';
const signer = createTokenSigner(JWT_SECRET);
const quietLog = { info() {}, warn() {}, error() {}, debug() {} } as unknown as FastifyBaseLogger;

describe.skipIf(!dbConfig)('vendor-portal email OTP', () => {
  let conn: DatabaseConnection;
  let sent: RenewalMail[];
  let mailAccepts = true;

  const mailer: RenewalMailer = {
    async send(mail) {
      sent.push(mail);
      return mailAccepts;
    },
    async canSend() {
      return { send: mailAccepts };
    },
  };

  const ctx = (over: Partial<AdminOtpContext> = {}): AdminOtpContext => ({
    pool: conn.pool,
    db: conn.db,
    mailer,
    log: quietLog,
    logCodes: false,
    jwtSecret: JWT_SECRET,
    ...over,
  });

  const lastCode = () => /^(\d{6})/.exec(sent[sent.length - 1]!.text)![1]!;

  beforeAll(async () => {
    await runMigrations(dbConfig!);
    conn = createDatabaseConnection(dbConfig!);
  }, 120_000);

  afterAll(async () => {
    await conn.close();
  });

  async function makeUser(withEmail = true) {
    const code = `MFA${randomUUID().slice(0, 6).toUpperCase()}`;
    const p = await provisionTenant(conn.db, {
      tenantCode: code,
      displayName: 'OTP test',
      adminUsername: `u-${randomUUID().slice(0, 8)}`,
      adminEmail: withEmail ? `otp-${randomUUID().slice(0, 8)}@example.test` : null,
      passwordHash: 'x',
    });
    const user: AuthUser = {
      id: p.userId, tenantId: p.tenantId, shopId: p.shopId, username: 'u', displayName: 'U',
      roleId: 'r', roleName: 'R', permissions: ['tenant.manage'], isActive: true,
    };
    return { user, tenantCode: code, tenantId: p.tenantId };
  }

  async function startChallenge(over: Partial<AdminOtpContext> = {}) {
    sent = [];
    mailAccepts = true;
    const u = await makeUser();
    const policy = createAdminMfaPolicy({ ...ctx(over), tokenSigner: signer, disabled: false, disabledReason: null });
    const result = await policy.startChallenge(u.user, { id: u.tenantId, code: u.tenantCode });
    const token = signer.verifyMfaToken!(result.mfaToken)!;
    return { ...u, token, result, policy };
  }

  /** Moves every code row of a user past the 60 s resend cooldown (but inside the hour). */
  async function ageRows(userId: string) {
    await conn.db.run(
      'UPDATE admin_login_otps SET created_at = ? WHERE user_id = ?',
      new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      userId,
    );
  }

  it('startChallenge issues a token but no code, and masks the email', async () => {
    const { result, token } = await startChallenge();
    expect(result.mfaRequired).toBe(true);
    expect(result.maskedEmail).toMatch(/^o\*+@example\.test$/);
    expect(token.jti).toBeTruthy();
    expect(sent).toHaveLength(0);
  });

  it('a user with no email gets no challenge and no token', async () => {
    const u = await makeUser(false);
    const policy = createAdminMfaPolicy({ ...ctx(), tokenSigner: signer, disabled: false, disabledReason: null });
    await expect(policy.startChallenge(u.user, { id: u.tenantId, code: u.tenantCode })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('emails a 6-digit code and verifies it once', async () => {
    const { token, user } = await startChallenge();
    await sendAdminOtp(ctx(), token);
    expect(sent).toHaveLength(1);
    const code = lastCode();
    expect(code).toMatch(/^\d{6}$/);
    await expect(verifyAdminOtp(ctx(), token, code)).resolves.toEqual({ userId: user.id });
    // The challenge is completed: the same code (and a fresh send) can no longer be used.
    await expect(verifyAdminOtp(ctx(), token, code)).rejects.toMatchObject({ statusCode: expect.any(Number) });
    await ageRows(user.id);
    await expect(sendAdminOtp(ctx(), token)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('stores only an HMAC of the code, never the code', async () => {
    const { token, user } = await startChallenge();
    await sendAdminOtp(ctx(), token);
    const code = lastCode();
    const row = await conn.db.get<{ code_hmac: string }>(
      'SELECT code_hmac FROM admin_login_otps WHERE user_id = ?',
      user.id,
    );
    expect(row!.code_hmac).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.code_hmac).not.toContain(code);
  });

  it('kills the code after five wrong attempts, even if the right code follows', async () => {
    const { token } = await startChallenge();
    await sendAdminOtp(ctx(), token);
    const good = lastCode();
    const bad = good === '000000' ? '111111' : '000000';
    for (let i = 0; i < MAX_WRONG_ATTEMPTS; i++) {
      await expect(verifyAdminOtp(ctx(), token, bad)).rejects.toMatchObject({ code: 'INVALID_CODE' });
    }
    await expect(verifyAdminOtp(ctx(), token, good)).rejects.toMatchObject({ code: 'INVALID_CODE' });
  });

  it('parallel wrong guesses cannot exceed the attempt cap', async () => {
    const { token } = await startChallenge();
    await sendAdminOtp(ctx(), token);
    const good = lastCode();
    const bad = good === '000000' ? '111111' : '000000';
    await Promise.allSettled(Array.from({ length: 12 }, () => verifyAdminOtp(ctx(), token, bad)));
    const row = await conn.db.get<{ attempts: number }>(
      'SELECT attempts FROM admin_login_otps WHERE challenge_id = ?',
      token.jti,
    );
    expect(row!.attempts).toBe(MAX_WRONG_ATTEMPTS);
    await expect(verifyAdminOtp(ctx(), token, good)).rejects.toMatchObject({ code: 'INVALID_CODE' });
  });

  it('two simultaneous valid submissions produce exactly one success', async () => {
    const { token } = await startChallenge();
    await sendAdminOtp(ctx(), token);
    const good = lastCode();
    const results = await Promise.allSettled([
      verifyAdminOtp(ctx(), token, good),
      verifyAdminOtp(ctx(), token, good),
      verifyAdminOtp(ctx(), token, good),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const challenge = await conn.db.get<{ completed_at: string | null }>(
      'SELECT completed_at FROM admin_login_challenges WHERE id = ?',
      token.jti,
    );
    expect(challenge!.completed_at).not.toBeNull();
  });

  it('a resend supersedes the previous code', async () => {
    const { token, user } = await startChallenge();
    await sendAdminOtp(ctx(), token);
    const first = lastCode();
    await ageRows(user.id);
    await sendAdminOtp(ctx(), token);
    const second = lastCode();
    if (first !== second) {
      await expect(verifyAdminOtp(ctx(), token, first)).rejects.toMatchObject({ code: 'INVALID_CODE' });
    }
    await expect(verifyAdminOtp(ctx(), token, second)).resolves.toEqual({ userId: user.id });
  });

  it('enforces the 60 s cooldown and the hourly cap across superseded rows', async () => {
    const { token, user } = await startChallenge();
    await sendAdminOtp(ctx(), token);
    await expect(sendAdminOtp(ctx(), token)).rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
    for (let i = 1; i < MAX_SENDS_PER_HOUR; i++) {
      await ageRows(user.id);
      await sendAdminOtp(ctx(), token);
    }
    await ageRows(user.id);
    await expect(sendAdminOtp(ctx(), token)).rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
  });

  it('rejects an expired code', async () => {
    const { token } = await startChallenge();
    await sendAdminOtp(ctx(), token);
    const good = lastCode();
    await conn.db.run(
      'UPDATE admin_login_otps SET expires_at = ? WHERE challenge_id = ?',
      new Date(Date.now() - 1000).toISOString(),
      token.jti,
    );
    await expect(verifyAdminOtp(ctx(), token, good)).rejects.toMatchObject({ code: 'INVALID_CODE' });
  });

  it('rejects an expired challenge', async () => {
    const { token } = await startChallenge();
    await conn.db.run(
      'UPDATE admin_login_challenges SET expires_at = ? WHERE id = ?',
      new Date(Date.now() - 1000).toISOString(),
      token.jti,
    );
    await expect(sendAdminOtp(ctx(), token)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it("another user's token cannot use this challenge's code", async () => {
    const a = await startChallenge();
    await sendAdminOtp(ctx(), a.token);
    const code = lastCode();
    const b = await makeUser();
    const forged = { sub: b.user.id, tenantId: b.tenantId, jti: a.token.jti };
    await expect(verifyAdminOtp(ctx(), forged, code)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    // And a token naming the right user but the wrong tenant is refused too.
    await expect(
      verifyAdminOtp(ctx(), { sub: a.user.id, tenantId: b.tenantId, jti: a.token.jti }, code),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('a failed email delivery creates no usable state and tells the caller (production behaviour)', async () => {
    const { token } = await startChallenge();
    mailAccepts = false;
    await expect(sendAdminOtp(ctx({ logCodes: false }), token)).rejects.toMatchObject({
      statusCode: 503,
      code: 'INTERNAL_ERROR',
    });
  });

  it('writes audit rows without the code, token or password', async () => {
    const { token, user } = await startChallenge();
    await sendAdminOtp(ctx(), token);
    const code = lastCode();
    await verifyAdminOtp(ctx(), token, code);
    const rows = await conn.db.all<{ action: string; metadata_json: string | null }>(
      "SELECT action, metadata_json FROM audit_logs WHERE user_id = ? AND entity_type = 'admin_login'",
      user.id,
    );
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['ADMIN_OTP_SENT', 'ADMIN_OTP_VERIFIED']));
    for (const row of rows) expect(row.metadata_json ?? '').not.toContain(code);
  });

  it('deletes challenges older than the retention window when a new one starts', async () => {
    const old = await startChallenge();
    await conn.db.run(
      'UPDATE admin_login_challenges SET created_at = ? WHERE id = ?',
      new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
      old.token.jti,
    );
    await startChallenge();
    const gone = await conn.db.get('SELECT id FROM admin_login_challenges WHERE id = ?', old.token.jti);
    expect(gone).toBeUndefined();
  });
});
