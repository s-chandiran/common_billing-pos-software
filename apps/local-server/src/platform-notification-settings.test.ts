import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  getSettings,
  getStatus,
  invalidateNotificationSettingsCache,
  resolveGate,
  updateSettings,
  type PlatformPlatform,
} from './application/platform-notification-settings.service.js';
import { invalidateCredentialsCache } from './application/platform-notification-credentials.service.js';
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

const mailOnly = {
  platformMail: {
    host: 'smtp.test',
    port: 587,
    secure: false,
    user: 'u',
    password: 'super-secret-pw',
    fromAddress: 'a@b.test',
    fromName: null,
  },
  platformWhatsapp: null,
} as PlatformPlatform;
const nothingConfigured: PlatformPlatform = { platformMail: null, platformWhatsapp: null };

// A DbClient that fails the test if it is touched: validation must reject BEFORE any write.
const untouchedDb: DbClient = {
  get: () => Promise.reject(new Error('db must not be touched')),
  all: () => Promise.reject(new Error('db must not be touched')),
  run: () => Promise.reject(new Error('db must not be touched')),
  exec: () => Promise.reject(new Error('db must not be touched')),
};

describe('updateSettings validation (no database needed)', () => {
  it('rejects an unknown key with INVALID_NOTIFICATION_SETTING', async () => {
    await expect(
      updateSettings(untouchedDb, { 'smtp.password': 'x' }, 'admin-1', 'shop-system'),
    ).rejects.toMatchObject({ code: 'INVALID_NOTIFICATION_SETTING', statusCode: 400 });
  });

  it('rejects a free-text or wrong-typed value', async () => {
    await expect(updateSettings(untouchedDb, { 'email.enabled': 'yes' }, 'a', 's')).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(updateSettings(untouchedDb, { 'email.mode': 'production' }, 'a', 's')).rejects.toMatchObject({
      statusCode: 400,
    });
    await expect(updateSettings(untouchedDb, { 'whatsapp.mode': true }, 'a', 's')).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('rejects the whole patch when one entry is invalid, before any write', async () => {
    await expect(
      updateSettings(untouchedDb, { 'email.enabled': true, 'nope.key': true }, 'a', 's'),
    ).rejects.toMatchObject({ code: 'INVALID_NOTIFICATION_SETTING' });
  });
});

describe.skipIf(!dbConfig)('platform notification settings', () => {
  let conn: DatabaseConnection;
  const originalMode = process.env.NOTIFY_MODE;

  beforeAll(async () => {
    await runMigrations(dbConfig!);
    conn = createDatabaseConnection(dbConfig!);
  }, 120_000);

  afterAll(async () => {
    await conn.close();
  });

  beforeEach(async () => {
    // These tests assume no database-saved connection details (the credentials suite owns that
    // table), so the env passed in is what decides "configured".
    await conn.db.run('DELETE FROM platform_notification_credentials');
    invalidateCredentialsCache();
    // Back to the shipped defaults for every test.
    await updateSettings(
      conn.db,
      {
        'email.enabled': false,
        'email.mode': 'sandbox',
        'whatsapp.enabled': false,
        'whatsapp.mode': 'sandbox',
        'event.signup_otp.email': false,
        'event.signup_otp.whatsapp': false,
        'event.welcome.email': false,
        'event.welcome.whatsapp': false,
      },
      'test-admin',
      'shop-system',
    );
    process.env.NOTIFY_MODE = 'live';
  });

  afterEach(() => {
    if (originalMode === undefined) delete process.env.NOTIFY_MODE;
    else process.env.NOTIFY_MODE = originalMode;
    invalidateNotificationSettingsCache();
  });

  it('starts with everything disabled and in sandbox', async () => {
    const settings = await getSettings(conn.db);
    expect(Object.values(settings).filter((v) => v === true)).toHaveLength(0);
    expect(settings['email.mode']).toBe('sandbox');
    expect(settings['whatsapp.mode']).toBe('sandbox');
  });

  it('gate closes at each layer, strictest first', async () => {
    process.env.NOTIFY_MODE = 'sandbox';
    await updateSettings(
      conn.db,
      { 'email.enabled': true, 'email.mode': 'live', 'event.signup_otp.email': true },
      'test-admin',
      'shop-system',
    );
    expect(await resolveGate(conn.db, mailOnly, 'email', 'signup_otp')).toEqual({
      send: false,
      reason: 'global_mode_sandbox',
    });

    process.env.NOTIFY_MODE = 'live';
    expect(await resolveGate(conn.db, mailOnly, 'email', 'signup_otp')).toEqual({ send: true });

    await updateSettings(conn.db, { 'event.signup_otp.email': false }, 'test-admin', 'shop-system');
    expect(await resolveGate(conn.db, mailOnly, 'email', 'signup_otp')).toEqual({
      send: false,
      reason: 'event_disabled',
    });
    // A vendor-admin test skips only the event toggle.
    expect(await resolveGate(conn.db, mailOnly, 'email', null)).toEqual({ send: true });

    await updateSettings(
      conn.db,
      { 'email.mode': 'sandbox', 'event.signup_otp.email': true },
      'test-admin',
      'shop-system',
    );
    expect(await resolveGate(conn.db, mailOnly, 'email', 'signup_otp')).toEqual({
      send: false,
      reason: 'channel_mode_sandbox',
    });

    await updateSettings(conn.db, { 'email.mode': 'live', 'email.enabled': false }, 'test-admin', 'shop-system');
    expect(await resolveGate(conn.db, mailOnly, 'email', 'signup_otp')).toEqual({
      send: false,
      reason: 'channel_disabled',
    });

    await updateSettings(conn.db, { 'email.enabled': true }, 'test-admin', 'shop-system');
    expect(await resolveGate(conn.db, nothingConfigured, 'email', 'signup_otp')).toEqual({
      send: false,
      reason: 'not_configured',
    });
  });

  it('turning one channel on does not open the other', async () => {
    await updateSettings(
      conn.db,
      { 'email.enabled': true, 'email.mode': 'live', 'event.signup_otp.email': true },
      'test-admin',
      'shop-system',
    );
    expect((await resolveGate(conn.db, mailOnly, 'whatsapp', 'signup_otp')).send).toBe(false);
  });

  it('records the admin user id and an audit row that holds no secret', async () => {
    const adminId = `admin-${randomUUID().slice(0, 8)}`;
    await updateSettings(conn.db, { 'email.enabled': true }, adminId, 'shop-system');
    const row = await conn.db.get<{ updated_by: string }>(
      "SELECT updated_by FROM platform_notification_settings WHERE setting_key = 'email.enabled'",
    );
    expect(row?.updated_by).toBe(adminId);
    const audit = await conn.db.get<{ metadata_json: string }>(
      `SELECT metadata_json FROM audit_logs
       WHERE action = 'PLATFORM_NOTIFICATION_SETTING_SET' AND user_id = ? ORDER BY created_at DESC LIMIT 1`,
      adminId,
    );
    expect(JSON.parse(audit!.metadata_json)).toEqual({ key: 'email.enabled', value: 'true' });
  });

  it('status exposes only booleans and states, never a credential value', async () => {
    const status = await getStatus(conn.db, mailOnly);
    const text = JSON.stringify(status);
    expect(text).not.toContain('super-secret-pw');
    expect(text).not.toContain('smtp.test');
    expect(status.email.configured).toBe(true);
    expect(status.whatsapp.configured).toBe(false);
    expect(status.email.state).toBe('disabled');
    expect(status.whatsapp.state).toBe('not_configured');
  });
});
