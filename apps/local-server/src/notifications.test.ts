import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from './app.js';
import { provisionTenant } from './application/tenant-provisioning.service.js';
import { drain, type DispatcherDeps } from './application/notification-dispatcher.js';
import { clearResolvedCache } from './application/integration-settings.service.js';
import { loadInvoiceView } from './application/invoice-view.service.js';
import { SqliteSalesRepository } from './infrastructure/database/repositories/sales.repository.js';
import { hashPassword } from './infrastructure/auth/password.js';
import {
  PermanentError,
  RetryableError,
  type NotificationProvider,
  type SendResult,
  type WhatsappConfig,
  type WhatsappMessage,
} from './infrastructure/notifications/channels/types.js';

/**
 * The two invariants this feature exists to protect:
 *
 *   1. No notification failure can change the result of POST /v1/sales.
 *   2. Configuration and delivery are scoped to one shop_id. Pharmacy A's credentials
 *      can never be read, decrypted or used for Pharmacy B.
 *
 * Everything below is a real HTTP round-trip against the app, with the WhatsApp provider
 * stubbed through the dispatcher's documented test seam — no network, ever.
 */

const ENCRYPTION_KEY = 'f'.repeat(64);

interface StubCall {
  message: WhatsappMessage;
  config: WhatsappConfig;
}

/** A provider whose behaviour each test dictates. Records what it was called with, so
 *  the cross-tenant test can assert WHICH pharmacy's credentials were used. */
function makeStubProvider(behaviour: () => Promise<SendResult>): {
  provider: NotificationProvider;
  calls: StubCall[];
  uploads: number;
} {
  const calls: StubCall[] = [];
  const state = { uploads: 0 };
  const provider: NotificationProvider = {
    id: 'meta_cloud',
    channel: 'whatsapp',
    verify: (config) =>
      config.phone_number_id && config.access_token && config.template_name
        ? { ok: true }
        : { ok: false, detail: 'missing credentials' },
    async uploadPdf() {
      state.uploads += 1;
      return 'stub-media-id';
    },
    async send(message, config) {
      calls.push({ message, config });
      return behaviour();
    },
  };
  return {
    provider,
    calls,
    get uploads() {
      return state.uploads;
    },
  } as { provider: NotificationProvider; calls: StubCall[]; uploads: number };
}

const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('whatsapp invoice notifications', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let db: Awaited<ReturnType<typeof buildApp>>['db'];
  let tempDir: string;
  let adminToken: string;
  let terminalKey: string;
  let shopId: string;
  let deps: DispatcherDeps;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'pos-notify-test-'));
    process.env.JWT_SECRET = 'test-jwt-secret-min-16-chars';
    process.env.SEED_ADMIN_PASSWORD = 'admin123';
    process.env.SETTINGS_ENCRYPTION_KEY = ENCRYPTION_KEY;
    delete process.env.NOTIFY_MODE;

    const built = await buildApp();
    app = built.app;
    db = built.db;
    await app.ready();

    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username: 'admin', password: 'admin123' },
    });
    adminToken = login.json().data.accessToken;

    const reg = await app.inject({
      method: 'POST',
      url: '/v1/terminals/register',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: {},
    });
    terminalKey = reg.json().data.deviceKey;
    shopId = login.json().data.shop?.id ?? 'default';

    const salesRepo = new SqliteSalesRepository(db.db, db.pool);
    deps = {
      db: db.db,
      log: { info: () => {}, error: () => {} },
      loadInvoiceView: (sid, saleId) =>
        loadInvoiceView(db.db, salesRepo, tempDir, sid, saleId),
    };
    // Other suites sharing this scratch DB (sales, reorder) ring up bills with a patient
    // phone, which enqueues invoice notifications. The assertions below count the whole
    // table, so start from empty — afterEach alone only cleans up after this file's tests.
    await db.db.run('DELETE FROM notification_outbox');
  });

  afterAll(async () => {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  afterEach(async () => {
    delete process.env.NOTIFY_MODE;
    clearResolvedCache();
    await db.db.run('DELETE FROM notification_outbox');
  });

  // Each pharmacy has its own licensed terminal: a device key only works for the shop that
  // registered it, so the key sent must match the token's pharmacy.
  const terminalKeys = new Map<string, string>();
  const auth = (token = adminToken) => ({
    authorization: `Bearer ${token}`,
    'x-terminal-key': terminalKeys.get(token) ?? terminalKey,
  });

  async function configureWhatsapp(
    token: string,
    patch: Record<string, unknown> = {},
  ): Promise<void> {
    const res = await app.inject({
      method: 'PUT',
      url: '/v1/settings/integrations/whatsapp',
      headers: auth(token),
      payload: {
        enabled: true,
        phone_number_id: 'phone-id-default',
        access_token: 'token-for-default-shop',
        template_name: 'invoice_generated',
        attach_pdf: false,
        ...patch,
      },
    });
    expect(res.statusCode).toBe(200);
    clearResolvedCache();
  }

  async function sellWithPhone(
    phone: string | undefined,
    token = adminToken,
  ): Promise<{ statusCode: number; saleId?: string }> {
    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: auth(token),
      payload: { name: `Notify ${crypto.randomUUID().slice(0, 8)}`, sellingPricePaise: 1000 },
    });
    const productId = productRes.json().data.id;

    await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: auth(token),
      payload: { productId, quantity: 10 },
    });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: auth(token),
      payload: {
        clientTransactionId: crypto.randomUUID(),
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: 1000 }],
        ...(phone === undefined ? {} : { patientPhone: phone }),
      },
    });
    return { statusCode: res.statusCode, saleId: res.json().data?.id };
  }

  /** POST /v1/sales fires a background drain (kickNotifications, setImmediate) that uses the
   *  REAL provider, and drain() refuses to overlap itself. A test that rings two sales before
   *  its own drain() can therefore find its first row already claimed by that background run
   *  ("sending") and its own drain() a no-op. Wait for the background run to go quiet, then put
   *  every row back to pending so the stubbed drain below is the only thing that delivers. */
  async function settleBackgroundDrainAndRequeue(): Promise<void> {
    for (let i = 0; i < 50; i += 1) {
      const rows = await outboxRows();
      if (!rows.some((r) => r.status === 'sending')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    await db.db.run(
      `UPDATE notification_outbox
          SET status = 'pending', attempts = 0, locked_by = NULL, locked_at = NULL,
              next_attempt_at = UTC_TIMESTAMP(), last_error = NULL,
              provider = NULL, provider_message_id = NULL, sent_at = NULL`,
    );
  }

  async function outboxRows(): Promise<
    Array<{
      id: number;
      shop_id: string;
      status: string;
      attempts: number;
      recipient: string;
      last_error: string | null;
      payload: string;
      provider_message_id: string | null;
    }>
  > {
    return db.db.all(
      `SELECT id, shop_id, status, attempts, recipient, last_error, payload, provider_message_id
         FROM notification_outbox ORDER BY id`,
    );
  }

  // --- enqueue, inside the sale transaction -------------------------------------

  it('enqueues exactly one pending row for a sale carrying a phone number', async () => {
    const { statusCode } = await sellWithPhone('9876543210');
    expect(statusCode).toBe(201);

    const rows = await outboxRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('pending');
    expect(rows[0]!.recipient).toBe('+919876543210');
    expect(rows[0]!.shop_id).toBe(shopId);
  });

  it('stores structured values in the payload, never formatted currency', async () => {
    await sellWithPhone('9876543210');
    // payload is a MySQL JSON column: the driver hands back an object, not a string.
    const raw = (await outboxRows())[0]!.payload as unknown;
    const payload = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>;
    expect(payload.totalPaise).toBe(1000);
    expect(JSON.stringify(payload)).not.toContain('₹');
  });

  it('enqueues nothing when the sale has no usable phone number', async () => {
    expect((await sellWithPhone(undefined)).statusCode).toBe(201);
    expect(await outboxRows()).toHaveLength(0);

    expect((await sellWithPhone('not-a-number')).statusCode).toBe(201);
    expect(await outboxRows()).toHaveLength(0);
  });

  it('leaves no outbox row behind when the sale itself fails', async () => {
    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: auth(),
      payload: { name: `NoStock ${crypto.randomUUID().slice(0, 8)}`, sellingPricePaise: 1000 },
    });
    const productId = productRes.json().data.id;

    // No opening stock: the sale must fail, and its outbox row must roll back with it.
    const res = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: auth(),
      payload: {
        clientTransactionId: crypto.randomUUID(),
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: 1000 }],
        patientPhone: '9876543210',
      },
    });

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(await outboxRows()).toHaveLength(0);
  });

  it('is idempotent: a replayed clientTransactionId yields one row, not two', async () => {
    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: auth(),
      payload: { name: `Replay ${crypto.randomUUID().slice(0, 8)}`, sellingPricePaise: 1000 },
    });
    const productId = productRes.json().data.id;
    await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: auth(),
      payload: { productId, quantity: 10 },
    });

    const payload = {
      clientTransactionId: crypto.randomUUID(),
      items: [{ productId, quantity: 1 }],
      payments: [{ method: 'CASH', amountPaise: 1000 }],
      patientPhone: '9876543210',
    };
    const first = await app.inject({ method: 'POST', url: '/v1/sales', headers: auth(), payload });
    const second = await app.inject({ method: 'POST', url: '/v1/sales', headers: auth(), payload });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(await outboxRows()).toHaveLength(1);
  });

  // --- the failure matrix: nothing here may affect the sale ----------------------

  const matrix: Array<{
    name: string;
    fail: () => Promise<SendResult>;
    expectStatus: string;
    expectAttempts?: number;
  }> = [
    {
      name: 'a 500 from the provider',
      fail: () => Promise.reject(new RetryableError('WhatsApp Cloud API HTTP 500')),
      expectStatus: 'pending',
      expectAttempts: 1,
    },
    {
      name: 'a 429 rate limit',
      fail: () => Promise.reject(new RetryableError('WhatsApp Cloud API HTTP 429')),
      expectStatus: 'pending',
      expectAttempts: 1,
    },
    {
      name: 'a network timeout',
      fail: () => Promise.reject(new RetryableError('request failed: timeout')),
      expectStatus: 'pending',
      expectAttempts: 1,
    },
    {
      name: 'a 400 bad template',
      fail: () => Promise.reject(new PermanentError('Template name does not exist')),
      expectStatus: 'failed',
    },
    {
      name: 'a 401 revoked token',
      fail: () => Promise.reject(new PermanentError('Invalid OAuth access token')),
      expectStatus: 'failed',
    },
  ];

  for (const testCase of matrix) {
    it(`survives ${testCase.name}: the sale succeeds, the message is retried or failed`, async () => {
      process.env.NOTIFY_MODE = 'live';
      await configureWhatsapp(adminToken);

      const { statusCode } = await sellWithPhone('9876543210');
      expect(statusCode).toBe(201);

      const stub = makeStubProvider(testCase.fail);
      await drain({ ...deps, resolveProvider: () => stub.provider });

      const rows = await outboxRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.status).toBe(testCase.expectStatus);
      if (testCase.expectAttempts !== undefined) {
        expect(rows[0]!.attempts).toBe(testCase.expectAttempts);
      }
      expect(rows[0]!.last_error).toBeTruthy();
    });
  }

  it('skips delivery in sandbox mode without calling the provider', async () => {
    await configureWhatsapp(adminToken);
    expect((await sellWithPhone('9876543210')).statusCode).toBe(201);

    const stub = makeStubProvider(() => Promise.resolve({ providerMessageId: 'x', raw: {} }));
    await drain({ ...deps, resolveProvider: () => stub.provider });

    const rows = await outboxRows();
    expect(rows[0]!.status).toBe('skipped');
    expect(rows[0]!.last_error).toBe('sandbox_mode');
    expect(stub.calls).toHaveLength(0);
  });

  it('skips delivery when the configuration is incomplete', async () => {
    process.env.NOTIFY_MODE = 'live';
    await configureWhatsapp(adminToken, { template_name: null });
    expect((await sellWithPhone('9876543210')).statusCode).toBe(201);

    const stub = makeStubProvider(() => Promise.resolve({ providerMessageId: 'x', raw: {} }));
    await drain({ ...deps, resolveProvider: () => stub.provider });

    const rows = await outboxRows();
    expect(rows[0]!.status).toBe('skipped');
    expect(rows[0]!.last_error).toMatch(/incomplete_config/);
    expect(stub.calls).toHaveLength(0);
  });

  it('marks a row sent and records the provider message id', async () => {
    process.env.NOTIFY_MODE = 'live';
    await configureWhatsapp(adminToken);
    expect((await sellWithPhone('9876543210')).statusCode).toBe(201);

    const stub = makeStubProvider(() =>
      Promise.resolve({ providerMessageId: 'wamid.TEST', raw: {} }),
    );
    await drain({ ...deps, resolveProvider: () => stub.provider });

    const rows = await outboxRows();
    expect(rows[0]!.status).toBe('sent');
    expect(rows[0]!.provider_message_id).toBe('wamid.TEST');
    expect(stub.calls).toHaveLength(1);
    // Frozen template contract: shop name, invoice number, total.
    expect(stub.calls[0]!.message.bodyParams).toHaveLength(3);
    expect(stub.calls[0]!.message.bodyParams[2]).toBe('₹10.00');
  });

  it('delivers each row exactly once across two consecutive drains', async () => {
    process.env.NOTIFY_MODE = 'live';
    await configureWhatsapp(adminToken);
    expect((await sellWithPhone('9876543210')).statusCode).toBe(201);

    const stub = makeStubProvider(() => Promise.resolve({ providerMessageId: 'once', raw: {} }));
    await drain({ ...deps, resolveProvider: () => stub.provider });
    await drain({ ...deps, resolveProvider: () => stub.provider });

    expect(stub.calls).toHaveLength(1);
    expect((await outboxRows())[0]!.status).toBe('sent');
  });

  // --- access control ------------------------------------------------------------

  it('rejects a non-SUPER_ADMIN, and rejects an unknown settings group', async () => {
    const cashier = await createCashier();
    const asCashier = await app.inject({
      method: 'GET',
      url: '/v1/settings/integrations/whatsapp',
      headers: auth(cashier),
    });
    expect(asCashier.statusCode).toBe(403);

    const badGroup = await app.inject({
      method: 'GET',
      url: '/v1/settings/integrations/razorpay',
      headers: auth(),
    });
    expect(badGroup.statusCode).toBe(400);
  });

  it('never returns a stored secret, only whether it is set and a 4-character hint', async () => {
    await configureWhatsapp(adminToken, { access_token: 'a-very-secret-token-value' });

    const res = await app.inject({
      method: 'GET',
      url: '/v1/settings/integrations/whatsapp',
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.payload).not.toContain('a-very-secret-token-value');

    const tokenSetting = (res.json().data as Array<Record<string, unknown>>).find(
      (s) => s.key === 'access_token',
    )!;
    expect(tokenSetting.isSecret).toBe(true);
    expect(tokenSetting.isSet).toBe(true);
    expect(tokenSetting.hint).toBe('••••alue');
    expect(tokenSetting).not.toHaveProperty('value');
  });

  it('rejects an unknown field in the patch body rather than ignoring it', async () => {
    // This is what makes a client-supplied shopId structurally impossible: the schema is
    // .strict(), and the shop always comes from the access token via requireShopId().
    const res = await app.inject({
      method: 'PUT',
      url: '/v1/settings/integrations/whatsapp',
      headers: auth(),
      payload: { enabled: true, shopId: 'some-other-shop' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('keeps a stored token when the patch omits it, and clears it on an explicit null', async () => {
    await configureWhatsapp(adminToken, { access_token: 'first-token-value-long' });

    const omitted = await app.inject({
      method: 'PUT',
      url: '/v1/settings/integrations/whatsapp',
      headers: auth(),
      payload: { template_name: 'invoice_generated_v2' },
    });
    const afterOmit = (omitted.json().data as Array<Record<string, unknown>>).find(
      (s) => s.key === 'access_token',
    )!;
    expect(afterOmit.isSet).toBe(true);

    const cleared = await app.inject({
      method: 'PUT',
      url: '/v1/settings/integrations/whatsapp',
      headers: auth(),
      payload: { access_token: null },
    });
    const afterClear = (cleared.json().data as Array<Record<string, unknown>>).find(
      (s) => s.key === 'access_token',
    )!;
    expect(afterClear.isSet).toBe(false);
    expect(afterClear.hint).toBeNull();
  });

  /** There is no user-creation route in this app yet, so the cashier is inserted
   *  directly — the point of the test is the route gate, not user management. */
  async function createCashier(): Promise<string> {
    const username = `cashier-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    await db.db.run(
      `INSERT INTO users (id, shop_id, username, password_hash, display_name, role_id, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'role-cashier', 1, ?, ?)`,
      crypto.randomUUID(),
      shopId,
      username,
      await hashPassword('cashier123'),
      'Test cashier',
      now,
      now,
    );

    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username, password: 'cashier123' },
    });
    expect(login.statusCode).toBe(200);
    return login.json().data.accessToken;
  }

  // --- cross-tenant isolation: the most important tests here ---------------------

  describe('cross-tenant isolation', () => {
    let shopBToken: string;
    let shopBId: string;

    beforeAll(async () => {
      const code = `T${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
      // Public signup needs verified email + WhatsApp codes now, so provision pharmacy B
      // directly (the function signup and the vendor portal share) and log in.
      await provisionTenant(db.db, {
        tenantCode: code,
        displayName: 'Pharmacy B',
        adminUsername: `admin-${code.toLowerCase()}`,
        passwordHash: await hashPassword('pharmacyb123'),
      });
      const signup = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { tenantCode: code, username: `admin-${code.toLowerCase()}`, password: 'pharmacyb123' },
      });
      expect(signup.statusCode).toBe(200);
      shopBToken = signup.json().data.accessToken;
      shopBId = signup.json().data.shop.id;
      const regB = await app.inject({
        method: 'POST',
        url: '/v1/terminals/register',
        headers: { authorization: `Bearer ${shopBToken}` },
        payload: {},
      });
      expect(regB.statusCode).toBe(201);
      terminalKeys.set(shopBToken, regB.json().data.deviceKey as string);
      expect(shopBId).not.toBe(shopId);
    });

    it('serves each SUPER_ADMIN only their own pharmacy configuration', async () => {
      await configureWhatsapp(adminToken, { access_token: 'shop-a-token-value-1' });

      const asB = await app.inject({
        method: 'GET',
        url: '/v1/settings/integrations/whatsapp',
        headers: auth(shopBToken),
      });
      expect(asB.statusCode).toBe(200);
      expect(asB.payload).not.toContain('shop-a-token-value-1');

      const bToken = (asB.json().data as Array<Record<string, unknown>>).find(
        (s) => s.key === 'access_token',
      )!;
      expect(bToken.isSet).toBe(false);
      expect(bToken.hint).toBeNull();
    });

    it('never decrypts one pharmacy ciphertext for another, even copied row-to-row', async () => {
      await configureWhatsapp(adminToken, { access_token: 'shop-a-token-value-2' });

      // Copy Pharmacy A's encrypted value straight into Pharmacy B's row, the way a
      // database-level mistake or an attacker with SQL access would.
      const aRow = await db.db.get<{ value_encrypted: Buffer; secret_hint: string }>(
        `SELECT value_encrypted, secret_hint FROM app_settings
          WHERE shop_id = ? AND setting_key = 'whatsapp.access_token'`,
        shopId,
      );
      expect(aRow?.value_encrypted).toBeTruthy();

      const now = new Date().toISOString();
      await db.db.run(
        `INSERT INTO app_settings
           (id, shop_id, setting_group, setting_key, value_type, value_text, value_encrypted,
            is_secret, secret_hint, updated_by_user_id, created_at, updated_at)
         VALUES (?, ?, 'whatsapp', 'whatsapp.access_token', 'string', NULL, ?, 1, ?, NULL, ?, ?)
         ON DUPLICATE KEY UPDATE value_encrypted = VALUES(value_encrypted)`,
        crypto.randomUUID(),
        shopBId,
        aRow!.value_encrypted,
        aRow!.secret_hint,
        now,
        now,
      );
      clearResolvedCache();

      // AAD is bound to shopId:group:key, so B cannot read it: the channel reports
      // "not configured" rather than silently sending with A's credentials.
      process.env.NOTIFY_MODE = 'live';
      await app.inject({
        method: 'PUT',
        url: '/v1/settings/integrations/whatsapp',
        headers: auth(shopBToken),
        payload: {
          enabled: true,
          phone_number_id: 'phone-id-shop-b',
          template_name: 'invoice_generated',
          attach_pdf: false,
        },
      });
      clearResolvedCache();

      expect((await sellWithPhone('9811111111', shopBToken)).statusCode).toBe(201);

      const stub = makeStubProvider(() => Promise.resolve({ providerMessageId: 'x', raw: {} }));
      await drain({ ...deps, resolveProvider: () => stub.provider });

      const rows = (await outboxRows()).filter((r) => r.shop_id === shopBId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.status).toBe('skipped');
      expect(rows[0]!.last_error).toMatch(/incomplete_config/);
      expect(stub.calls).toHaveLength(0);
    });

    it('sends for the enabled pharmacy with its own credentials and skips the disabled one', async () => {
      process.env.NOTIFY_MODE = 'live';

      // A: enabled, with A's credentials. B: left disabled.
      await configureWhatsapp(adminToken, {
        phone_number_id: 'phone-id-shop-a',
        access_token: 'shop-a-token-value-3',
      });
      await app.inject({
        method: 'PUT',
        url: '/v1/settings/integrations/whatsapp',
        headers: auth(shopBToken),
        payload: { enabled: false },
      });
      clearResolvedCache();

      expect((await sellWithPhone('9876543210', adminToken)).statusCode).toBe(201);
      expect((await sellWithPhone('9822222222', shopBToken)).statusCode).toBe(201);
      await settleBackgroundDrainAndRequeue();

      const stub = makeStubProvider(() => Promise.resolve({ providerMessageId: 'sent', raw: {} }));
      await drain({ ...deps, resolveProvider: () => stub.provider });

      const rows = await outboxRows();
      const rowA = rows.find((r) => r.shop_id === shopId)!;
      const rowB = rows.find((r) => r.shop_id === shopBId)!;

      expect(rowA.status).toBe('sent');
      expect(rowB.status).toBe('skipped');
      expect(rowB.last_error).toBe('channel_disabled');

      // Exactly one send, carrying PHARMACY A's credentials and nobody else's.
      expect(stub.calls).toHaveLength(1);
      expect(stub.calls[0]!.config.phone_number_id).toBe('phone-id-shop-a');
      expect(stub.calls[0]!.config.access_token).toBe('shop-a-token-value-3');
      expect(stub.calls[0]!.message.to).toBe('+919876543210');
    });
  });
});
