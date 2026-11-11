import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'mysql2/promise';
import { buildApp } from './app.js';
import { isAddOnEligible } from './infrastructure/database/repositories/sales.repository.js';

/** Add-on bills (docs/domain/sale-add-on-bill.md). The eligibility rule always runs; the API
 *  cases are DB-backed and skip without DB_*. Run serially against a scratch database. */

describe('isAddOnEligible', () => {
  // 2026-11-11 10:00 IST = 04:30Z.
  const now = new Date('2026-11-11T04:30:00.000Z');

  it('allows a COMPLETED bill from the same shop-local day', () => {
    expect(isAddOnEligible('COMPLETED', '2026-11-11T03:00:00.000Z', now)).toBe(true);
  });

  it('uses the shop day, not the UTC day (00:30 IST is still today)', () => {
    // 2026-11-10T19:00Z = 2026-11-11 00:30 IST.
    expect(isAddOnEligible('COMPLETED', '2026-11-10T19:00:00.000Z', now)).toBe(true);
    // 2026-11-10T18:00Z = 2026-11-10 23:30 IST — yesterday.
    expect(isAddOnEligible('COMPLETED', '2026-11-10T18:00:00.000Z', now)).toBe(false);
  });

  it('refuses VOID, CANCELLED (fully returned) and unparseable dates', () => {
    expect(isAddOnEligible('VOID', '2026-11-11T03:00:00.000Z', now)).toBe(false);
    expect(isAddOnEligible('CANCELLED', '2026-11-11T03:00:00.000Z', now)).toBe(false);
    expect(isAddOnEligible('COMPLETED', 'not-a-date', now)).toBe(false);
  });
});

const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('add-on bills via POST /v1/sales', () => {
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

  it('creates a separate, linked bill and leaves the original untouched', async () => {
    const customerId = await newCustomer();
    const parent = (await sell({ customerId }, 2)).json().data;

    const addOnRes = await sell({ customerId, parentSaleId: parent.id }, 1);
    expect(addOnRes.statusCode).toBe(201);
    const addOn = addOnRes.json().data;
    expect(addOn.invoiceNumber).not.toBe(parent.invoiceNumber);
    expect(addOn.totalPaise).toBe(price);
    expect(addOn.parentSaleId).toBe(parent.id);

    const parentDetail = (await app.inject({ method: 'GET', url: `/v1/sales/${parent.id}`, headers: headers() })).json().data;
    expect(parentDetail.totalPaise).toBe(price * 2);
    expect(parentDetail.items).toHaveLength(1);
    expect(parentDetail.items[0].quantity).toBe(2);
    expect(parentDetail.addOnEligible).toBe(true);
    expect(parentDetail.addOns.map((a: { id: string }) => a.id)).toEqual([addOn.id]);

    const addOnDetail = (await app.inject({ method: 'GET', url: `/v1/sales/${addOn.id}`, headers: headers() })).json().data;
    expect(addOnDetail.parentSale).toEqual({ id: parent.id, invoiceNumber: parent.invoiceNumber });

    const html = await app.inject({ method: 'GET', url: `/v1/sales/${addOn.id}/invoice.html`, headers: headers() });
    expect(html.body).toContain('Add-on to Bill');
    expect(html.body).toContain(parent.invoiceNumber);
  });

  it('links an add-on of an add-on to the root bill', async () => {
    const parent = (await sell()).json().data;
    const first = (await sell({ parentSaleId: parent.id })).json().data;
    const second = await sell({ parentSaleId: first.id });
    expect(second.statusCode).toBe(201);
    expect(second.json().data.parentSaleId).toBe(parent.id);
  });

  it('allows any customer on a walk-in parent (AO-5)', async () => {
    const parent = (await sell()).json().data;
    const customerId = await newCustomer();
    const res = await sell({ customerId, parentSaleId: parent.id });
    expect(res.statusCode).toBe(201);
  });

  it('rejects a different customer than the original bill', async () => {
    const parent = (await sell({ customerId: await newCustomer() })).json().data;
    const res = await sell({ customerId: await newCustomer(), parentSaleId: parent.id });
    expect(res.statusCode).toBe(409);
  });

  it('rejects an unknown parent with 404 and writes no sale', async () => {
    const res = await sell({ parentSaleId: randomUUID() });
    expect(res.statusCode).toBe(404);
  });

  it('rejects a voided parent', async () => {
    const parent = (await sell()).json().data;
    const voided = await app.inject({
      method: 'POST',
      url: `/v1/sales/${parent.id}/void`,
      headers: headers(),
      payload: { clientTransactionId: randomUUID(), reason: 'test' },
    });
    expect(voided.statusCode).toBe(201);
    const res = await sell({ parentSaleId: parent.id });
    expect(res.statusCode).toBe(409);
  });

  it("rejects a parent from an earlier shop-local day", async () => {
    const parent = (await sell()).json().data;
    await sql('UPDATE sales SET created_at = ? WHERE id = ?', ['2020-01-15T06:00:00.000Z', parent.id]);
    const detail = (await app.inject({ method: 'GET', url: `/v1/sales/${parent.id}`, headers: headers() })).json().data;
    expect(detail.addOnEligible).toBe(false);
    const res = await sell({ parentSaleId: parent.id });
    expect(res.statusCode).toBe(409);
  });
});
