import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  clearCredentials,
  getCredentialsView,
  invalidateCredentialsCache,
  resolveProviders,
  updateCredentials,
  type PlatformProviderEnv,
} from './application/platform-notification-credentials.service.js';
import { createDatabaseConnection, type DatabaseConnection, type DbClient } from './infrastructure/database/connection.js';
import { runMigrations } from './infrastructure/database/migrate.js';

// Needs a real MySQL (DB_* env) for the second suite — use a scratch database, never pos_hospital.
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

const TEST_KEY = 'a'.repeat(64);
const SECRET = 'super-secret-smtp-pw-9981';

const noEnv: PlatformProviderEnv = { platformMail: null, platformWhatsapp: null };
const envMail: PlatformProviderEnv = {
  platformMail: {
    host: 'env-smtp.test',
    port: 587,
    secure: false,
    user: 'env-user',
    password: 'env-password',
    fromAddress: 'env@test.test',
    fromName: null,
  },
  platformWhatsapp: null,
};

const completeEmail = {
  host: 'db-smtp.test',
  port: 587,
  secure: false,
  username: 'db-user',
  password: SECRET,
  from_address: 'db@test.test',
};

const untouchedDb: DbClient = {
  get: () => Promise.reject(new Error('db must not be touched')),
  all: () => Promise.reject(new Error('db must not be touched')),
  run: () => Promise.reject(new Error('db must not be touched')),
  exec: () => Promise.reject(new Error('db must not be touched')),
};

describe('updateCredentials validation (no database needed)', () => {
  const originalKey = process.env.SETTINGS_ENCRYPTION_KEY;
  afterEach(() => {
    if (originalKey === undefined) delete process.env.SETTINGS_ENCRYPTION_KEY;
    else process.env.SETTINGS_ENCRYPTION_KEY = originalKey;
  });

  it('rejects an unknown field', async () => {
    await expect(updateCredentials(untouchedDb, 'email', { api_key: 'x' }, 'a', 's')).rejects.toMatchObject({
      code: 'INVALID_NOTIFICATION_SETTING',
      statusCode: 400,
    });
  });

  it('rejects wrong types, bad ports and multi-line values', async () => {
    await expect(updateCredentials(untouchedDb, 'email', { port: 'abc' }, 'a', 's')).rejects.toMatchObject({ statusCode: 400 });
    await expect(updateCredentials(untouchedDb, 'email', { port: 70000 }, 'a', 's')).rejects.toMatchObject({ statusCode: 400 });
    await expect(updateCredentials(untouchedDb, 'email', { secure: 'yes' }, 'a', 's')).rejects.toMatchObject({ statusCode: 400 });
    await expect(updateCredentials(untouchedDb, 'whatsapp', { otp_template: 'a\nb' }, 'a', 's')).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('refuses to save a secret when the server has no encryption key, before touching the database', async () => {
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    await expect(updateCredentials(untouchedDb, 'email', { password: 'x' }, 'a', 's')).rejects.toMatchObject({
      code: 'ENCRYPTION_NOT_CONFIGURED',
      statusCode: 503,
    });
  });
});

describe.skipIf(!dbConfig)('platform notification credentials', () => {
  let conn: DatabaseConnection;
  const originalKey = process.env.SETTINGS_ENCRYPTION_KEY;

  beforeAll(async () => {
    await runMigrations(dbConfig!);
    conn = createDatabaseConnection(dbConfig!);
  }, 120_000);

  afterAll(async () => {
    // Leave the shared table empty so other suites see "no database credentials".
    await conn.db.run('DELETE FROM platform_notification_credentials');
    await conn.close();
  });

  beforeEach(async () => {
    process.env.SETTINGS_ENCRYPTION_KEY = TEST_KEY;
    await conn.db.run('DELETE FROM platform_notification_credentials');
    invalidateCredentialsCache();
  });

  afterEach(() => {
    if (originalKey === undefined) delete process.env.SETTINGS_ENCRYPTION_KEY;
    else process.env.SETTINGS_ENCRYPTION_KEY = originalKey;
    invalidateCredentialsCache();
  });

  it('stores a secret encrypted, never as plaintext', async () => {
    await updateCredentials(conn.db, 'email', completeEmail, 'admin-1', 'shop-system');
    const row = await conn.db.get<{ value_plain: string | null; value_encrypted: Buffer | null }>(
      "SELECT value_plain, value_encrypted FROM platform_notification_credentials WHERE provider = 'email' AND credential_key = 'password'",
    );
    expect(row?.value_plain).toBeNull();
    expect(row?.value_encrypted).toBeInstanceOf(Buffer);
    expect(row!.value_encrypted!.toString('utf8')).not.toContain(SECRET);
    expect(row!.value_encrypted!.toString('latin1')).not.toContain(SECRET);
  });

  it('never returns a secret in the view, only that it is configured', async () => {
    await updateCredentials(conn.db, 'email', completeEmail, 'admin-1', 'shop-system');
    const view = await getCredentialsView(conn.db, noEnv);
    const text = JSON.stringify(view);
    expect(text).not.toContain(SECRET);
    expect(view.email.fields.password).toEqual({ secret: true, required: true, value: null, configured: true });
    expect(view.email.fields.host?.value).toBe('db-smtp.test');
    expect(view.encryptionConfigured).toBe(true);
  });

  it('uses the database config when complete, and decrypts it for the provider', async () => {
    await updateCredentials(conn.db, 'email', completeEmail, 'admin-1', 'shop-system');
    const resolved = await resolveProviders(conn.db, envMail);
    expect(resolved.sources.email).toBe('database');
    expect(resolved.mail?.host).toBe('db-smtp.test');
    expect(resolved.mail?.password).toBe(SECRET);
  });

  it('falls back to the environment when the database config is incomplete or absent', async () => {
    expect((await resolveProviders(conn.db, envMail)).sources.email).toBe('environment');
    await updateCredentials(conn.db, 'email', { host: 'db-smtp.test', port: 587 }, 'admin-1', 'shop-system');
    const resolved = await resolveProviders(conn.db, envMail);
    expect(resolved.sources.email).toBe('environment');
    expect(resolved.mail?.host).toBe('env-smtp.test');
    expect((await resolveProviders(conn.db, noEnv)).sources.email).toBe('none');
  });

  it('keeps a stored secret when it is left blank, replaces it when typed', async () => {
    await updateCredentials(conn.db, 'email', completeEmail, 'admin-1', 'shop-system');
    await updateCredentials(conn.db, 'email', { host: 'changed.test', password: '' }, 'admin-1', 'shop-system');
    expect((await resolveProviders(conn.db, noEnv)).mail?.password).toBe(SECRET);
    await updateCredentials(conn.db, 'email', { password: 'new-password-123' }, 'admin-1', 'shop-system');
    const resolved = await resolveProviders(conn.db, noEnv);
    expect(resolved.mail?.host).toBe('changed.test');
    expect(resolved.mail?.password).toBe('new-password-123');
  });

  it('reverts to the environment after clearing', async () => {
    await updateCredentials(conn.db, 'email', completeEmail, 'admin-1', 'shop-system');
    await clearCredentials(conn.db, 'email', 'admin-1', 'shop-system');
    const resolved = await resolveProviders(conn.db, envMail);
    expect(resolved.sources.email).toBe('environment');
    expect(resolved.mail?.password).toBe('env-password');
  });

  it('a ciphertext copied into another row does not decrypt (bound to its own key)', async () => {
    await updateCredentials(conn.db, 'email', completeEmail, 'admin-1', 'shop-system');
    await updateCredentials(
      conn.db,
      'whatsapp',
      { phone_number_id: '123', otp_template: 'otp', access_token: 'wa-token-123456' },
      'admin-1',
      'shop-system',
    );
    // Swap the SMTP password ciphertext into the WhatsApp access_token row.
    await conn.db.run(
      `UPDATE platform_notification_credentials w JOIN platform_notification_credentials e
         ON e.provider = 'email' AND e.credential_key = 'password'
       SET w.value_encrypted = e.value_encrypted
       WHERE w.provider = 'whatsapp' AND w.credential_key = 'access_token'`,
    );
    invalidateCredentialsCache();
    const resolved = await resolveProviders(conn.db, noEnv);
    expect(resolved.sources.whatsapp).toBe('none');
    expect(resolved.whatsapp).toBeNull();
  });

  it('audits saves without any value', async () => {
    const adminId = 'admin-audit-test';
    await updateCredentials(conn.db, 'email', completeEmail, adminId, 'shop-system');
    const rows = await conn.db.all<{ metadata_json: string }>(
      `SELECT metadata_json FROM audit_logs
       WHERE action = 'PLATFORM_NOTIFICATION_CREDENTIAL_SET' AND user_id = ? ORDER BY created_at DESC LIMIT 20`,
      adminId,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.metadata_json).join('')).not.toContain(SECRET);
    expect(rows.map((r) => JSON.parse(r.metadata_json) as { key: string; secret: boolean }).find((m) => m.key === 'password')?.secret).toBe(true);
  });
});
