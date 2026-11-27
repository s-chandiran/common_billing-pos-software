import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { provisionTenant } from './application/tenant-provisioning.service.js';
import { drain, type DispatcherDeps } from './application/notification-dispatcher.js';
import { clearResolvedCache } from './application/integration-settings.service.js';
import {
  formatMedicineList,
  REFILL_FALLBACK_MEDICINES,
  refillConfigIssues,
  refillDue,
  refillPeriod,
  runRefillPass,
} from './application/refill-reminders.service.js';
import { hashPassword } from './infrastructure/auth/password.js';
import { shopLocalClock } from './infrastructure/database/repositories/reports.repository.js';
import type {
  NotificationProvider,
  WhatsappConfig,
  WhatsappMessage,
} from './infrastructure/notifications/channels/types.js';

/** Pure logic: always runs, no database needed. */
describe('refill reminder scheduling logic', () => {
  it('is not due before the send day', () => {
    expect(refillDue({ date: '2026-11-24', hour: 23 }, 25, 10)).toBe(false);
  });

  it('is due on the send day only from the send hour', () => {
    expect(refillDue({ date: '2026-11-25', hour: 9 }, 25, 10)).toBe(false);
    expect(refillDue({ date: '2026-11-25', hour: 10 }, 25, 10)).toBe(true);
  });

  it('honours the send minute on the send day only', () => {
    expect(refillDue({ date: '2026-11-25', hour: 11, minute: 29 }, 25, 11, 30)).toBe(false);
    expect(refillDue({ date: '2026-11-25', hour: 11, minute: 30 }, 25, 11, 30)).toBe(true);
    expect(refillDue({ date: '2026-11-25', hour: 12, minute: 0 }, 25, 11, 30)).toBe(true);
    expect(refillDue({ date: '2026-11-25', hour: 10, minute: 59 }, 25, 11, 30)).toBe(false);
    // A later day still catches up whatever the minute.
    expect(refillDue({ date: '2026-11-26', hour: 0, minute: 0 }, 25, 23, 59)).toBe(true);
  });

  it('catches up after the send day regardless of the hour (server was down)', () => {
    expect(refillDue({ date: '2026-11-27', hour: 0 }, 25, 10)).toBe(true);
    expect(refillDue({ date: '2026-11-30', hour: 3 }, 25, 10)).toBe(true);
  });

  it('keys the dedupe period by month', () => {
    expect(refillPeriod('2026-11-25')).toBe('2026-11');
  });

  it('falls back when there are no medicine names and truncates long lists', () => {
    expect(formatMedicineList([])).toBe(REFILL_FALLBACK_MEDICINES);
    expect(formatMedicineList(['A', 'B', 'A'])).toBe('A, B');
    expect(formatMedicineList(['A', 'B', 'C', 'D', 'E', 'F', 'G'])).toBe('A, B, C, D, E and more');
  });

  it('caps the medicine list by total length as well as count', () => {
    const long = Array.from({ length: 5 }, (_, i) => `${'M'.repeat(60)}${i}`);
    const text = formatMedicineList(long);
    expect(text.endsWith(' and more')).toBe(true);
    expect(text.length).toBeLessThanOrEqual(150 + ' and more'.length);
    expect(formatMedicineList(['X'.repeat(400)]).length).toBeLessThanOrEqual(150);
  });

  it('schedules on India time, not the server zone', () => {
    // 20:00Z on the 24th is 01:30 IST on the 25th.
    const clock = shopLocalClock(new Date('2026-11-24T20:00:00Z'));
    expect(clock).toEqual({ date: '2026-11-25', hour: 1, minute: 30 });
  });

  it('reports every missing WhatsApp setting', () => {
    const empty: WhatsappConfig = {
      enabled: false,
      provider: null,
      phone_number_id: null,
      access_token: null,
      template_name: null,
      template_lang: null,
      attach_pdf: false,
      graph_version: null,
    };
    expect(refillConfigIssues(empty)).toHaveLength(5);
    expect(
      refillConfigIssues({
        ...empty,
        enabled: true,
        phone_number_id: 'p',
        access_token: 't',
        template_lang: 'en',
        refill_template_name: 'refill_reminder',
      }),
    ).toEqual([]);
  });
});

const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

// 2026-11-25 05:00Z = 10:30 IST, i.e. the send day, after the send hour.
const SEND_TIME = new Date('2026-11-25T05:00:00Z');
const BEFORE_HOUR = new Date('2026-11-25T02:00:00Z'); // 07:30 IST
const BEFORE_DAY = new Date('2026-11-24T05:00:00Z');
const AFTER_DAY = new Date('2026-11-27T05:00:00Z');

describe.skipIf(!dbConfigured)('monthly refill reminders', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let db: Awaited<ReturnType<typeof buildApp>>['db'];
  let adminToken: string;
  let shopId: string;
  let shopBToken: string;
  let shopBId: string;
  let deps: DispatcherDeps;
  const sent: Array<{ message: WhatsappMessage; config: WhatsappConfig }> = [];
  const log = { info: () => {}, error: () => {} };

  const stub: NotificationProvider = {
    id: 'meta_cloud',
    channel: 'whatsapp',
    verify: (config) =>
      config.phone_number_id && config.access_token && config.template_name
        ? { ok: true }
        : { ok: false, detail: 'missing credentials' },
    async uploadPdf() {
      return 'stub-media';
    },
    async send(message, config) {
      sent.push({ message, config });
      return { providerMessageId: 'wamid.stub', raw: {} };
    },
  };

  beforeAll(async () => {
    process.env.JWT_SECRET = 'test-jwt-secret-min-16-chars';
    process.env.SEED_ADMIN_PASSWORD = 'admin123';
    process.env.SETTINGS_ENCRYPTION_KEY = 'f'.repeat(64);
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
    shopId = login.json().data.shop?.id ?? 'default';

    const code = `RF${Date.now().toString(36).toUpperCase().slice(-6)}`;
    await provisionTenant(db.db, {
      tenantCode: code,
      displayName: 'Refill Pharmacy B',
      adminUsername: `admin-${code.toLowerCase()}`,
      passwordHash: await hashPassword('pharmacyb123'),
    });
    const loginB = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { tenantCode: code, username: `admin-${code.toLowerCase()}`, password: 'pharmacyb123' },
    });
    shopBToken = loginB.json().data.accessToken;
    shopBId = loginB.json().data.shop.id;

    deps = {
      db: db.db,
      log,
      loadInvoiceView: () => Promise.reject(new Error('not used by refill reminders')),
      resolveProvider: () => stub,
    };
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(async () => {
    delete process.env.NOTIFY_MODE;
    clearResolvedCache();
    sent.length = 0;
    await db.db.run('DELETE FROM notification_outbox');
  });

  const hdr = (token: string) => ({ authorization: `Bearer ${token}` });

  async function put(token: string, group: string, payload: Record<string, unknown>) {
    const res = await app.inject({
      method: 'PUT',
      url: `/v1/settings/integrations/${group}`,
      headers: hdr(token),
      payload,
    });
    clearResolvedCache();
    return res;
  }

  async function enableRefill(token: string, phoneNumberId: string) {
    expect(
      (
        await put(token, 'whatsapp', {
          enabled: true,
          phone_number_id: phoneNumberId,
          access_token: `token-${phoneNumberId}`,
          template_name: 'invoice_generated',
          template_lang: 'en',
          refill_template_name: 'refill_reminder',
          attach_pdf: false,
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await put(token, 'notifications', { refill_enabled: true, refill_send_day: 25, refill_send_hour: 10 }))
        .statusCode,
    ).toBe(200);
  }

  function newPhone(): string {
    return `9${Math.floor(Math.random() * 1e9).toString().padStart(9, '0')}`;
  }

  async function addCustomer(token: string, refillOptIn: boolean): Promise<{ id: string; phone: string }> {
    const phone = newPhone();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/customers',
      headers: hdr(token),
      payload: { name: `Refill ${phone}`, phone, refillOptIn },
    });
    expect(res.statusCode).toBe(201);
    return { id: res.json().data.id, phone };
  }

  const rowsFor = (customerId: string) =>
    db.db.all<{ id: number; shop_id: string; status: string; last_error: string | null; recipient: string }>(
      'SELECT id, shop_id, status, last_error, recipient FROM notification_outbox WHERE event_key LIKE ?',
      `refill:${customerId}:%`,
    );

  async function drainAll() {
    for (let i = 0; i < 20; i += 1) await drain(deps);
  }

  it('enqueues only for customers who opted in', async () => {
    await enableRefill(adminToken, 'phone-id-A');
    const optedIn = await addCustomer(adminToken, true);
    const optedOut = await addCustomer(adminToken, false);

    await runRefillPass(db.db, log, SEND_TIME);

    const rows = await rowsFor(optedIn.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.shop_id).toBe(shopId);
    expect(rows[0]?.recipient).toBe(`+91${optedIn.phone}`);
    expect(await rowsFor(optedOut.id)).toHaveLength(0);
  });

  it('includes a customer added after an earlier run in the same month', async () => {
    await enableRefill(adminToken, 'phone-id-A');
    await runRefillPass(db.db, log, SEND_TIME);
    const late = await addCustomer(adminToken, true);
    await runRefillPass(db.db, log, AFTER_DAY);
    expect(await rowsFor(late.id)).toHaveLength(1);
  });

  it('is idempotent: running the pass twice leaves one row per customer', async () => {
    await enableRefill(adminToken, 'phone-id-A');
    const customer = await addCustomer(adminToken, true);
    await runRefillPass(db.db, log, SEND_TIME);
    await runRefillPass(db.db, log, SEND_TIME);
    await Promise.all([runRefillPass(db.db, log, SEND_TIME), runRefillPass(db.db, log, SEND_TIME)]);
    expect(await rowsFor(customer.id)).toHaveLength(1);
  });

  it('sends at most one reminder per customer per month even if their phone changes', async () => {
    await enableRefill(adminToken, 'phone-id-A');
    const customer = await addCustomer(adminToken, true);
    await runRefillPass(db.db, log, SEND_TIME);

    const newPhone2 = newPhone();
    const patch = await app.inject({
      method: 'PATCH',
      url: `/v1/customers/${customer.id}`,
      headers: hdr(adminToken),
      payload: { phone: newPhone2 },
    });
    expect(patch.statusCode).toBe(200);
    await runRefillPass(db.db, log, AFTER_DAY);

    expect(await rowsFor(customer.id)).toHaveLength(1);
  });

  it('reports the last scheduler pass on the status endpoint', async () => {
    await enableRefill(adminToken, 'phone-id-A');
    await runRefillPass(db.db, log, SEND_TIME);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/settings/integrations/refill-reminders',
      headers: hdr(adminToken),
    });
    expect(res.json().data.lastRun.at).toBe(SEND_TIME.toISOString());
    expect(res.json().data.configIssues).toEqual([]);
  });

  it('waits for the send day and hour, and catches up afterwards', async () => {
    await enableRefill(adminToken, 'phone-id-A');
    const customer = await addCustomer(adminToken, true);

    await runRefillPass(db.db, log, BEFORE_DAY);
    await runRefillPass(db.db, log, BEFORE_HOUR);
    expect(await rowsFor(customer.id)).toHaveLength(0);

    await runRefillPass(db.db, log, AFTER_DAY);
    expect(await rowsFor(customer.id)).toHaveLength(1);
  });

  it('sandbox mode enqueues but delivers nothing (row settles as skipped)', async () => {
    await enableRefill(adminToken, 'phone-id-A');
    const customer = await addCustomer(adminToken, true);
    await runRefillPass(db.db, log, SEND_TIME);
    await drainAll();

    const rows = await rowsFor(customer.id);
    expect(rows[0]?.status).toBe('skipped');
    expect(rows[0]?.last_error).toBe('sandbox_mode');
    expect(sent).toHaveLength(0);
  });

  it('live mode sends the refill template with shop name, customer name and medicines', async () => {
    process.env.NOTIFY_MODE = 'live';
    await enableRefill(adminToken, 'phone-id-A');
    const customer = await addCustomer(adminToken, true);
    await runRefillPass(db.db, log, SEND_TIME);
    await drainAll();

    expect((await rowsFor(customer.id))[0]?.status).toBe('sent');
    const call = sent.find((c) => c.message.to === `+91${customer.phone}`);
    expect(call?.message.templateName).toBe('refill_reminder');
    expect(call?.message.mediaId).toBeNull();
    expect(call?.message.bodyParams[1]).toBe(`Refill ${customer.phone}`);
    // Two-variable template: shop, customer. The medicine list is not sent.
    expect(call?.message.bodyParams).toHaveLength(2);
  });

  it('skips a reminder when the customer opts out after it was enqueued', async () => {
    process.env.NOTIFY_MODE = 'live';
    await enableRefill(adminToken, 'phone-id-A');
    const customer = await addCustomer(adminToken, true);
    await runRefillPass(db.db, log, SEND_TIME);

    const patch = await app.inject({
      method: 'PATCH',
      url: `/v1/customers/${customer.id}`,
      headers: hdr(adminToken),
      payload: { refillOptIn: false },
    });
    expect(patch.json().data.refillOptIn).toBe(false);
    expect(patch.json().data.refillOptOutAt).not.toBeNull();
    expect(patch.json().data.refillOptInAt).not.toBeNull();

    await drainAll();
    const rows = await rowsFor(customer.id);
    expect(rows[0]?.status).toBe('skipped');
    expect(rows[0]?.last_error).toBe('not_opted_in');
    expect(sent.find((c) => c.message.to === `+91${customer.phone}`)).toBeUndefined();
  });

  it('manual list: opted-in customers of the caller only, independent of refill_enabled', async () => {
    // Shop B has refill reminders OFF and no Cloud API credentials: the manual list still works.
    const a = await addCustomer(adminToken, true);
    const aOut = await addCustomer(adminToken, false);
    const b = await addCustomer(shopBToken, true);

    const asA = await app.inject({ method: 'GET', url: '/v1/customers/refill-reminders', headers: hdr(adminToken) });
    expect(asA.statusCode).toBe(200);
    const idsA = (asA.json().data.items as Array<{ id: string; phone: string; medicines: string }>).map((i) => i.id);
    expect(idsA).toContain(a.id);
    expect(idsA).not.toContain(aOut.id);
    expect(idsA).not.toContain(b.id);
    const row = (asA.json().data.items as Array<{ id: string; phone: string; medicines: string }>).find(
      (i) => i.id === a.id,
    );
    expect(row?.phone).toBe(`+91${a.phone}`);
    expect(row?.medicines).toBe(REFILL_FALLBACK_MEDICINES);

    const asB = await app.inject({ method: 'GET', url: '/v1/customers/refill-reminders', headers: hdr(shopBToken) });
    const idsB = (asB.json().data.items as Array<{ id: string }>).map((i) => i.id);
    expect(idsB).toContain(b.id);
    expect(idsB).not.toContain(a.id);
  });

  it('manual list flags customers the automatic run already reached this month', async () => {
    const customer = await addCustomer(adminToken, true);
    const period = shopLocalClock().date.slice(0, 7);
    await db.db.run(
      `INSERT INTO notification_outbox (shop_id, channel, event_key, template, recipient, payload, status)
       VALUES (?, 'whatsapp', ?, 'refill_reminder', ?, '{}', 'sent')`,
      shopId,
      `refill:${customer.id}:${period}`,
      `+91${customer.phone}`,
    );
    const res = await app.inject({ method: 'GET', url: '/v1/customers/refill-reminders', headers: hdr(adminToken) });
    const found = (res.json().data.items as Array<{ id: string; autoSentThisMonth: boolean }>).find(
      (i) => i.id === customer.id,
    );
    expect(found?.autoSentThisMonth).toBe(true);
  });

  it('records "opened" for own customers and 404s a foreign one, without storing phone or text', async () => {
    const own = await addCustomer(adminToken, true);
    const ok = await app.inject({
      method: 'POST',
      url: `/v1/customers/${own.id}/refill-reminders/manual`,
      headers: hdr(adminToken),
      payload: {},
    });
    expect(ok.statusCode).toBe(200);
    const audit = await db.db.all<{ metadata_json: unknown; shop_id: string }>(
      `SELECT shop_id, metadata_json FROM audit_logs
        WHERE action = 'REFILL_REMINDER_MANUAL_OPENED' AND entity_id = ?`,
      own.id,
    );
    expect(audit).toHaveLength(1);
    expect(audit[0]?.shop_id).toBe(shopId);
    expect(JSON.stringify(audit[0]?.metadata_json)).not.toContain(own.phone);

    const foreign = await app.inject({
      method: 'POST',
      url: `/v1/customers/${own.id}/refill-reminders/manual`,
      headers: hdr(shopBToken),
      payload: {},
    });
    expect(foreign.statusCode).toBe(404);
  });

  it('refuses to enable refill reminders without a refill template name', async () => {
    const res = await put(shopBToken, 'notifications', { refill_enabled: true });
    expect(res.statusCode).toBe(400);
  });

  it('keeps two pharmacies apart: own customers, own credentials', async () => {
    process.env.NOTIFY_MODE = 'live';
    await enableRefill(adminToken, 'phone-id-A');
    await enableRefill(shopBToken, 'phone-id-B');
    const a = await addCustomer(adminToken, true);
    const b = await addCustomer(shopBToken, true);

    await runRefillPass(db.db, log, SEND_TIME);
    await drainAll();

    expect((await rowsFor(a.id))[0]?.shop_id).toBe(shopId);
    expect((await rowsFor(b.id))[0]?.shop_id).toBe(shopBId);
    expect(sent.find((c) => c.message.to === `+91${a.phone}`)?.config.phone_number_id).toBe('phone-id-A');
    expect(sent.find((c) => c.message.to === `+91${b.phone}`)?.config.phone_number_id).toBe('phone-id-B');

    const statusB = await app.inject({
      method: 'GET',
      url: '/v1/settings/integrations/refill-reminders',
      headers: hdr(shopBToken),
    });
    const names = (statusB.json().data.recent as Array<{ customerName: string }>).map((r) => r.customerName);
    expect(names).toContain(`Refill ${b.phone}`);
    expect(names).not.toContain(`Refill ${a.phone}`);
  });
});
