import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { confirmForgotPassword, lookupForgotContact, sendForgotCode } from './application/password-reset.service.js';
import { MAX_WRONG_ATTEMPTS } from './application/signup-verification.service.js';
import { provisionTenant } from './application/tenant-provisioning.service.js';
import {
  createDatabaseConnection,
  runInTransaction,
  type DatabaseConnection,
} from './infrastructure/database/connection.js';
import { runMigrations } from './infrastructure/database/migrate.js';
import { hashPassword, verifyPassword } from './infrastructure/auth/password.js';
import type { SignupNotifier } from './infrastructure/notifications/signup-notifier.js';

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

function capturingNotifier() {
  const sent: Array<{ channel: string; target: string; code: string }> = [];
  const notifier: SignupNotifier = {
    async sendCode(channel, target, code) {
      sent.push({ channel, target, code });
      return true;
    },
    async sendWelcome() {},
    async sendTest() {
      return { send: true };
    },
  };
  return { notifier, sent };
}

const uniqueEmail = () => `owner-${randomUUID().slice(0, 8)}@example.test`;
const uniquePhone = () => `+9198${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;

describe.skipIf(!dbConfig)('password reset', () => {
  let conn: DatabaseConnection;

  beforeAll(async () => {
    await runMigrations(dbConfig!);
    conn = createDatabaseConnection(dbConfig!);
  }, 120_000);

  afterAll(async () => {
    await conn.close();
  });

  async function createUser(input: { email?: string | null; phone?: string | null; username?: string }) {
    const password = 'old-password-1';
    const passwordHash = await hashPassword(password);
    const username = input.username ?? `user-${randomUUID().slice(0, 8)}`;
    const created = await runInTransaction(conn.pool, (tx) =>
      provisionTenant(tx, {
        tenantCode: `T${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`,
        displayName: 'Reset Test Pharmacy',
        adminUsername: username,
        passwordHash,
        adminEmail: input.email ?? null,
        adminPhone: input.phone ?? null,
      }),
    );
    return { ...created, username, password };
  }

  async function ageCodes(userId: string) {
    await conn.db.run(
      'UPDATE password_reset_tokens SET created_at = ? WHERE user_id = ?',
      new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      userId,
    );
  }

  it('offers a reset only for exactly one active user, and does not return the username', async () => {
    const email = uniqueEmail();
    const user = await createUser({ email, phone: uniquePhone() });
    expect(await lookupForgotContact(conn.db, email.toUpperCase())).toEqual({ found: true });
    expect(await lookupForgotContact(conn.db, uniqueEmail())).toEqual({ found: false });

    await conn.db.run('UPDATE users SET is_active = 0 WHERE id = ?', user.userId);
    expect(await lookupForgotContact(conn.db, email)).toEqual({ found: false });

    const shared = uniquePhone();
    await createUser({ email: uniqueEmail(), phone: shared, username: `a-${randomUUID().slice(0, 6)}` });
    await createUser({ email: uniqueEmail(), phone: shared, username: `b-${randomUUID().slice(0, 6)}` });
    expect(await lookupForgotContact(conn.db, shared)).toEqual({ found: false });
  });

  it('does not send a code when the phone matches more than one user', async () => {
    const { notifier, sent } = capturingNotifier();
    const shared = uniquePhone();
    await createUser({ email: uniqueEmail(), phone: shared });
    await createUser({ email: uniqueEmail(), phone: shared });
    await expect(sendForgotCode(conn.pool, notifier, { contact: shared })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(sent).toHaveLength(0);
  });

  it('sets the password from a correct code, returns the username and login mode, and revokes sessions', async () => {
    const { notifier, sent } = capturingNotifier();
    const email = uniqueEmail();
    const user = await createUser({ email, phone: uniquePhone(), username: `owner-${randomUUID().slice(0, 6)}` });
    const sessionId = randomUUID();
    await conn.db.run(
      `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      sessionId,
      user.userId,
      randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '').slice(0, 32),
      new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      new Date().toISOString(),
    );

    await sendForgotCode(conn.pool, notifier, { contact: email });
    const result = await confirmForgotPassword(conn.pool, conn.db, {
      contact: email,
      code: sent[0]!.code,
      newPassword: 'new-password-1',
    });
    expect(result).toEqual({ username: user.username, loginMode: 'EMAIL' });

    const row = await conn.db.get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', user.userId);
    expect(await verifyPassword('new-password-1', row!.password_hash)).toBe(true);
    expect(await verifyPassword(user.password, row!.password_hash)).toBe(false);

    const session = await conn.db.get<{ revoked_at: string | null }>(
      'SELECT revoked_at FROM sessions WHERE id = ?',
      sessionId,
    );
    expect(session?.revoked_at).toBeTruthy();

    await expect(
      confirmForgotPassword(conn.pool, conn.db, {
        contact: email,
        code: sent[0]!.code,
        newPassword: 'another-password-1',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CODE' });
  });

  it('rejects the right code after the maximum wrong attempts', async () => {
    const { notifier, sent } = capturingNotifier();
    const email = uniqueEmail();
    await createUser({ email });
    await sendForgotCode(conn.pool, notifier, { contact: email });
    const real = sent[0]!.code;
    const wrong = real === '000000' ? '111111' : '000000';
    for (let i = 0; i < MAX_WRONG_ATTEMPTS; i += 1) {
      await expect(
        confirmForgotPassword(conn.pool, conn.db, { contact: email, code: wrong, newPassword: 'new-password-1' }),
      ).rejects.toMatchObject({ code: 'INVALID_CODE' });
    }
    await expect(
      confirmForgotPassword(conn.pool, conn.db, { contact: email, code: real, newPassword: 'new-password-1' }),
    ).rejects.toMatchObject({ code: 'INVALID_CODE' });
  });

  it('refuses a resend inside the 60-second cooldown, and a new code invalidates the previous one', async () => {
    const { notifier, sent } = capturingNotifier();
    const email = uniqueEmail();
    const user = await createUser({ email });
    await sendForgotCode(conn.pool, notifier, { contact: email });
    await expect(sendForgotCode(conn.pool, notifier, { contact: email })).rejects.toMatchObject({
      code: 'TOO_MANY_ATTEMPTS',
    });
    expect(sent).toHaveLength(1);

    await ageCodes(user.userId);
    await sendForgotCode(conn.pool, notifier, { contact: email });
    expect(sent).toHaveLength(2);
    await expect(
      confirmForgotPassword(conn.pool, conn.db, {
        contact: email,
        code: sent[0]!.code,
        newPassword: 'new-password-1',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CODE' });
    await expect(
      confirmForgotPassword(conn.pool, conn.db, {
        contact: email,
        code: sent[1]!.code,
        newPassword: 'new-password-1',
      }),
    ).resolves.toEqual({ username: user.username, loginMode: 'EMAIL' });
  });
});
