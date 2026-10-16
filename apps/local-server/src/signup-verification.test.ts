import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generatePharmacyCode, signupPharmacy } from './application/signup.service.js';
import {
  MAX_WRONG_ATTEMPTS,
  checkSignupAvailability,
  consumeVerifiedContacts,
  sendSignupCode,
  verifySignupCode,
} from './application/signup-verification.service.js';
import { createDatabaseConnection, type DatabaseConnection } from './infrastructure/database/connection.js';
import { runMigrations } from './infrastructure/database/migrate.js';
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

describe.skipIf(!dbConfig)('signup verification', () => {
  let conn: DatabaseConnection;

  beforeAll(async () => {
    await runMigrations(dbConfig!);
    conn = createDatabaseConnection(dbConfig!);
  }, 120_000);

  afterAll(async () => {
    await conn.close();
  });

  async function send(channel: 'email' | 'phone', target: string, notifier: SignupNotifier) {
    await sendSignupCode(conn.pool, notifier, { channel, target, ip: '127.0.0.1' });
  }

  /** Pushes a target's rows past the 60 s resend cooldown. */
  async function ageRows(target: string) {
    await conn.db.run(
      'UPDATE signup_verifications SET created_at = ? WHERE target = ?',
      new Date(Date.now() - 5 * 60 * 1000).toISOString(),
      target,
    );
  }

  /** Sends and verifies both contacts; returns them. */
  async function verifiedContacts() {
    const { notifier, sent } = capturingNotifier();
    const email = uniqueEmail();
    const phone = uniquePhone();
    await send('email', email, notifier);
    await send('phone', phone, notifier);
    await verifySignupCode(conn.db, { channel: 'email', target: email, code: sent[0]!.code });
    await verifySignupCode(conn.db, { channel: 'phone', target: phone, code: sent[1]!.code });
    return { email, phone };
  }

  const signupInput = (email: string, phone: string, extra: Partial<{ displayName: string }> = {}) => ({
    displayName: extra.displayName ?? 'Test Pharmacy',
    adminUsername: 'owner',
    adminPassword: 'password123',
    contactName: 'Owner',
    contactEmail: email,
    contactPhone: phone,
  });

  it('verifies a correct code and rejects a wrong one', async () => {
    const { notifier, sent } = capturingNotifier();
    const email = uniqueEmail();
    await send('email', email, notifier);
    const wrong = sent[0]!.code === '000000' ? '111111' : '000000';
    await expect(verifySignupCode(conn.db, { channel: 'email', target: email, code: wrong })).rejects.toMatchObject({
      code: 'INVALID_CODE',
    });
    await expect(
      verifySignupCode(conn.db, { channel: 'email', target: email, code: sent[0]!.code }),
    ).resolves.toBeUndefined();
  });

  it('invalidates the code after the maximum wrong attempts, even for the right code', async () => {
    const { notifier, sent } = capturingNotifier();
    const email = uniqueEmail();
    await send('email', email, notifier);
    const real = sent[0]!.code;
    const wrong = real === '000000' ? '111111' : '000000';
    for (let i = 0; i < MAX_WRONG_ATTEMPTS; i += 1) {
      await expect(verifySignupCode(conn.db, { channel: 'email', target: email, code: wrong })).rejects.toBeTruthy();
    }
    await expect(verifySignupCode(conn.db, { channel: 'email', target: email, code: real })).rejects.toMatchObject({
      code: 'INVALID_CODE',
    });
  });

  it('refuses a resend inside the 60-second cooldown', async () => {
    const { notifier } = capturingNotifier();
    const email = uniqueEmail();
    await send('email', email, notifier);
    await expect(send('email', email, notifier)).rejects.toMatchObject({ code: 'TOO_MANY_ATTEMPTS' });
  });

  it('sends exactly one code when the first requests for a new address race', async () => {
    const { notifier, sent } = capturingNotifier();
    const email = uniqueEmail();
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => send('email', email, notifier)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it('does not count undelivered codes toward the hourly cap', async () => {
    const notifier: SignupNotifier = {
      async sendCode() {
        return false;
      },
      async sendWelcome() {},
      async sendTest() {
        return { send: false };
      },
    };
    const email = uniqueEmail();
    for (let i = 0; i < 7; i += 1) {
      await send('email', email, notifier);
      await ageRows(email);
    }
  });

  it('rejects an old code once a newer one was issued', async () => {
    const { notifier, sent } = capturingNotifier();
    const email = uniqueEmail();
    await send('email', email, notifier);
    await ageRows(email);
    await send('email', email, notifier);
    const [first, second] = sent;
    if (first!.code !== second!.code) {
      await expect(
        verifySignupCode(conn.db, { channel: 'email', target: email, code: first!.code }),
      ).rejects.toMatchObject({ code: 'INVALID_CODE' });
    }
    await expect(
      verifySignupCode(conn.db, { channel: 'email', target: email, code: second!.code }),
    ).resolves.toBeUndefined();
  });

  it('rejects an expired code', async () => {
    const { notifier, sent } = capturingNotifier();
    const email = uniqueEmail();
    await send('email', email, notifier);
    await conn.db.run(
      'UPDATE signup_verifications SET expires_at = ? WHERE channel = ? AND target = ?',
      new Date(Date.now() - 1000).toISOString(),
      'email',
      email,
    );
    await expect(
      verifySignupCode(conn.db, { channel: 'email', target: email, code: sent[0]!.code }),
    ).rejects.toMatchObject({ code: 'INVALID_CODE' });
  });

  it('never lets a code issued for one target verify another', async () => {
    const { notifier, sent } = capturingNotifier();
    await send('email', uniqueEmail(), notifier);
    await expect(
      verifySignupCode(conn.db, { channel: 'email', target: uniqueEmail(), code: sent[0]!.code }),
    ).rejects.toMatchObject({ code: 'INVALID_CODE' });
  });

  it('refuses an already-registered email or phone with CONFLICT and sends no code', async () => {
    const { email, phone } = await verifiedContacts();
    await signupPharmacy(conn.pool, signupInput(email, phone));
    await ageRows(email);
    await ageRows(phone);

    const { notifier, sent } = capturingNotifier();
    await expect(send('email', email, notifier)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining('already used'),
    });
    await expect(send('phone', phone, notifier)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(sent).toHaveLength(0);
  });

  it('availability check flags a registered email, phone, both, or neither (normalized)', async () => {
    const { email, phone } = await verifiedContacts();
    await signupPharmacy(conn.pool, signupInput(email, phone));

    expect(await checkSignupAvailability(conn.db, { email: uniqueEmail(), phone: uniquePhone() })).toEqual({
      emailTaken: false,
      phoneTaken: false,
    });
    // Case and spacing/+91 formatting must not hide a registered value.
    const national = phone.slice(3);
    expect(
      await checkSignupAvailability(conn.db, { email: email.toUpperCase(), phone: uniquePhone() }),
    ).toEqual({ emailTaken: true, phoneTaken: false });
    expect(
      await checkSignupAvailability(conn.db, { email: uniqueEmail(), phone: `${national.slice(0, 5)} ${national.slice(5)}` }),
    ).toEqual({ emailTaken: false, phoneTaken: true });
    expect(await checkSignupAvailability(conn.db, { email, phone })).toEqual({ emailTaken: true, phoneTaken: true });
  });

  it('availability check rejects a malformed email or phone with a 400', async () => {
    await expect(checkSignupAvailability(conn.db, { email: 'nope', phone: uniquePhone() })).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(checkSignupAvailability(conn.db, { email: uniqueEmail(), phone: '123' })).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('creates the pharmacy with a generated code and consumes both verifications', async () => {
    const { email, phone } = await verifiedContacts();
    const created = await signupPharmacy(conn.pool, signupInput(email, phone, { displayName: 'Generated Code Pharmacy' }));
    expect(created.tenantCode).toMatch(/^PH[A-HJKMNP-Z2-9]{6}$/);
    const user = await conn.db.get<{ email: string; phone: string }>(
      'SELECT email, phone FROM users WHERE id = ?',
      created.userId,
    );
    expect(user).toEqual({ email, phone });

    const license = await conn.db.get<{
      plan_code: string;
      status: string;
      price_paise: number | string;
      issued_at: string;
      expires_at: string;
    }>(
      'SELECT plan_code, status, price_paise, issued_at, expires_at FROM licenses WHERE tenant_id = ?',
      created.tenantId,
    );
    expect(license?.plan_code).toBe('TRIAL');
    expect(license?.status).toBe('ACTIVE');
    expect(Number(license?.price_paise)).toBe(0);
    const span = Date.parse(license!.expires_at) - Date.parse(license!.issued_at);
    expect(Math.abs(span - 14 * 24 * 60 * 60 * 1000)).toBeLessThan(60_000);

    // The verifications are spent: a second signup with them is refused.
    await expect(signupPharmacy(conn.pool, signupInput(email, phone))).rejects.toMatchObject({
      code: 'VERIFICATION_REQUIRED',
    });
  });

  it('refuses signup when a contact was never verified', async () => {
    await expect(signupPharmacy(conn.pool, signupInput(uniqueEmail(), uniquePhone()))).rejects.toMatchObject({
      code: 'VERIFICATION_REQUIRED',
    });
  });

  it('rolls back the consumption when tenant creation fails, leaving the codes valid', async () => {
    const { email, phone } = await verifiedContacts();
    // An over-long display name violates tenants.display_name, failing inside the transaction.
    await expect(
      signupPharmacy(conn.pool, signupInput(email, phone, { displayName: 'x'.repeat(300) })),
    ).rejects.toBeTruthy();

    const rows = await conn.db.all<{ consumed_at: string | null }>(
      'SELECT consumed_at FROM signup_verifications WHERE target IN (?, ?)',
      email,
      phone,
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.consumed_at === null)).toBe(true);
  });

  describe('email-only mode (SIGNUP_VERIFY_PHONE off)', () => {
    const emailOnly = { verifyPhone: false };

    async function verifiedEmail() {
      const { notifier, sent } = capturingNotifier();
      const email = uniqueEmail();
      await send('email', email, notifier);
      await verifySignupCode(conn.db, { channel: 'email', target: email, code: sent[0]!.code });
      return email;
    }

    it('creates the pharmacy with only the email verified and stores the phone', async () => {
      const email = await verifiedEmail();
      const phone = uniquePhone();
      const created = await signupPharmacy(conn.pool, signupInput(email, phone), emailOnly);
      const user = await conn.db.get<{ email: string; phone: string }>(
        'SELECT email, phone FROM users WHERE id = ?',
        created.userId,
      );
      expect(user).toEqual({ email, phone });
    });

    it('still refuses signup when the email was never verified', async () => {
      await expect(
        signupPharmacy(conn.pool, signupInput(uniqueEmail(), uniquePhone()), emailOnly),
      ).rejects.toMatchObject({ code: 'VERIFICATION_REQUIRED' });
    });

    it('still rejects a malformed phone number', async () => {
      const email = await verifiedEmail();
      await expect(signupPharmacy(conn.pool, signupInput(email, '123'), emailOnly)).rejects.toMatchObject({
        statusCode: 400,
      });
    });

    it('refuses to send a phone code, since none can be checked', async () => {
      const { notifier, sent } = capturingNotifier();
      await expect(
        sendSignupCode(conn.pool, notifier, { channel: 'phone', target: uniquePhone(), ip: '127.0.0.1' }, emailOnly),
      ).rejects.toMatchObject({ statusCode: 400 });
      expect(sent).toHaveLength(0);
    });

    it('lets a second pharmacy use the same unverified phone, and the availability check ignores it', async () => {
      const phone = uniquePhone();
      await signupPharmacy(conn.pool, signupInput(await verifiedEmail(), phone), emailOnly);
      await expect(
        signupPharmacy(conn.pool, signupInput(await verifiedEmail(), phone), emailOnly),
      ).resolves.toBeTruthy();
      expect(await checkSignupAvailability(conn.db, { email: uniqueEmail(), phone }, emailOnly)).toEqual({
        emailTaken: false,
        phoneTaken: false,
      });
    });

    it('still blocks a registered email', async () => {
      const email = await verifiedEmail();
      await signupPharmacy(conn.pool, signupInput(email, uniquePhone()), emailOnly);
      await ageRows(email);
      const { notifier } = capturingNotifier();
      await expect(send('email', email, notifier)).rejects.toMatchObject({ code: 'CONFLICT' });
    });
  });

  it('with phone verification on, a phone verified for one pharmacy cannot be reused', async () => {
    const first = await verifiedContacts();
    await signupPharmacy(conn.pool, signupInput(first.email, first.phone));
    // Same phone, different email: the unique key is gone (047), so this is the code-level guard.
    const { notifier, sent } = capturingNotifier();
    const email = uniqueEmail();
    await send('email', email, notifier);
    await verifySignupCode(conn.db, { channel: 'email', target: email, code: sent[0]!.code });
    await conn.db.run(
      `INSERT INTO signup_verifications (id, channel, target, code_hash, attempts, suppressed, expires_at, verified_at, ip, created_at)
       VALUES (?, 'phone', ?, 'x', 0, 0, ?, ?, '127.0.0.1', ?)`,
      randomUUID(),
      first.phone,
      new Date(Date.now() + 600_000).toISOString(),
      new Date().toISOString(),
      new Date().toISOString(),
    );
    await expect(signupPharmacy(conn.pool, signupInput(email, first.phone))).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('requires the newest verified row for the exact submitted target', async () => {
    const { phone } = await verifiedContacts();
    await expect(
      consumeVerifiedContacts(conn.db, { email: uniqueEmail(), phone }),
    ).rejects.toMatchObject({ code: 'VERIFICATION_REQUIRED' });
  });
});

describe('generatePharmacyCode', () => {
  it('produces PH + 6 characters without look-alikes', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(generatePharmacyCode()).toMatch(/^PH[A-HJKMNP-Z2-9]{6}$/);
    }
  });
});
