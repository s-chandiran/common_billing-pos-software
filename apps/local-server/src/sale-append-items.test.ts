import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'mysql2/promise';
import { buildApp } from './app.js';
import { isAppendEligible } from './infrastructure/database/repositories/sales.repository.js';

/** Edit existing invoice: append items to the same bill. The eligibility rule always runs; the API
 *  cases are DB-backed and skip without DB_*. Run serially against a scratch database. */

describe('isAppendEligible', () => {
  // 2026-11-11 10:00 IST = 04:30Z.
  const now = new Date('2026-11-11T04:30:00.000Z');

  it('allows a COMPLETED bill from the same shop-local day', () => {
    expect(isAppendEligible('COMPLETED', '2026-11-11T03:00:00.000Z', now)).toBe(true);
  });

  it('uses the shop day, not the UTC day (00:30 IST is still today)', () => {
    // 2026-11-10T19:00Z = 2026-11-11 00:30 IST.
    expect(isAppendEligible('COMPLETED', '2026-11-10T19:00:00.000Z', now)).toBe(true);
    // 2026-11-10T18:00Z = 2026-11-10 23:30 IST — yesterday.
    expect(isAppendEligible('COMPLETED', '2026-11-10T18:00:00.000Z', now)).toBe(false);
  });

  it('refuses VOID, CANCELLED (fully returned) and unparseable dates', () => {
    expect(isAppendEligible('VOID', '2026-11-11T03:00:00.000Z', now)).toBe(false);
    expect(isAppendEligible('CANCELLED', '2026-11-11T03:00:00.000Z', now)).toBe(false);
    expect(isAppendEligible('COMPLETED', 'not-a-date', now)).toBe(false);
  });
});

const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('append items via POST /v1/sales', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let accessToken: string;
  let terminalKey: string;
  let productId: string;
  const price = 1000;

  const headers = () => ({ authorization: `Bearer ${accessToken}`, 'x-terminal-key': terminalKey });

  async function sell(extra: Record<string, unknown> = {}, qty = 1) {
    return app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: headers(),
      payload: {
        clientTransactionId: randomUUID(),
        items: [{ productId, quantity: qty }],
        payments: [{ method: 'CASH', amountPaise: price * qty }],
        ...extra,
      },
    });
  }

  async function newCustomer() {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/customers',
      headers: headers(),
      payload: { name: `Addon ${randomUUID().slice(0, 6)}`, phone: `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}` },
    });
    expect(res.statusCode).toBe(201);
    return res.json().data.id as string;
  }

  async function sql(query: string, params: unknown[]) {
    const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME } = process.env;
    const connection = await createConnection({
      host: DB_HOST ?? '127.0.0.1',
      port: Number(DB_PORT ?? 3306),
      user: DB_USER,
      password: DB_PASSWORD,
      database: DB_NAME,
    });
    try {
      await connection.query(query, params);
    } finally {
      await connection.end();
    }
  }

  beforeAll(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'test-jwt-secret-min-16-chars';
    process.env.SEED_ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? 'admin123';
    const built = await buildApp();
    app = built.app;
    await app.ready();

    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username: 'admin', password: 'admin123' },
    });
    accessToken = login.json().data.accessToken;

    const reg = await app.inject({
      method: 'POST',
      url: '/v1/terminals/register',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: {},
    });
    terminalKey = reg.json().data.deviceKey;

    const product = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: headers(),
      payload: { name: `Addon Test ${randomUUID().slice(0, 8)}`, sellingPricePaise: price, gstRatePercent: 0 },
    });
    productId = product.json().data.id;
    await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: headers(),
      payload: { productId, quantity: 200 },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('appends items to the same bill: same number, totals, one more payment', async () => {
    const customerId = await newCustomer();
    const original = (await sell({ customerId }, 2)).json().data;

    const res = await sell({ customerId, appendToSaleId: original.id }, 1);
    expect(res.statusCode).toBe(201);
    const added = res.json().data;
    expect(added.id).toBe(original.id);
    expect(added.invoiceNumber).toBe(original.invoiceNumber);
    expect(added.appendedToExisting).toBe(true);
    expect(added.totalPaise).toBe(price);

    const detail = (await app.inject({ method: 'GET', url: `/v1/sales/${original.id}`, headers: headers() })).json().data;
    expect(detail.totalPaise).toBe(price * 3);
    expect(detail.items.reduce((n: number, i: { quantity: number }) => n + i.quantity, 0)).toBe(3);
    expect(detail.payments.reduce((n: number, p: { amountPaise: number }) => n + p.amountPaise, 0)).toBe(price * 3);
    expect(detail.canAppendItems).toBe(true);
  });

  it('rejects payments that do not cover only the new items', async () => {
    const original = (await sell()).json().data;
    const res = await sell({ appendToSaleId: original.id, payments: [{ method: 'CASH', amountPaise: price * 5 }] });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    const detail = (await app.inject({ method: 'GET', url: `/v1/sales/${original.id}`, headers: headers() })).json().data;
    expect(detail.totalPaise).toBe(price);
  });

  it('rejects a different customer than the bill', async () => {
    const original = (await sell({ customerId: await newCustomer() })).json().data;
    const res = await sell({ customerId: await newCustomer(), appendToSaleId: original.id });
    expect(res.statusCode).toBe(409);
  });

  it('rejects an unknown bill with 404', async () => {
    const res = await sell({ appendToSaleId: randomUUID() });
    expect(res.statusCode).toBe(404);
  });

  it('rejects a voided bill', async () => {
    const original = (await sell()).json().data;
    const voided = await app.inject({
      method: 'POST',
      url: `/v1/sales/${original.id}/void`,
      headers: headers(),
      payload: { clientTransactionId: randomUUID(), reason: 'test' },
    });
    expect(voided.statusCode).toBe(201);
    const res = await sell({ appendToSaleId: original.id });
    expect(res.statusCode).toBe(409);
  });

  it('rejects a bill from an earlier shop-local day', async () => {
    const original = (await sell()).json().data;
    await sql('UPDATE sales SET created_at = ? WHERE id = ?', ['2020-01-15T06:00:00.000Z', original.id]);
    const detail = (await app.inject({ method: 'GET', url: `/v1/sales/${original.id}`, headers: headers() })).json().data;
    expect(detail.canAppendItems).toBe(false);
    const res = await sell({ appendToSaleId: original.id });
    expect(res.statusCode).toBe(409);
  });
});
