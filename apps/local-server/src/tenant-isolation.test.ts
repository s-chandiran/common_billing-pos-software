import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.js';
import { provisionTenant } from './application/tenant-provisioning.service.js';
import { hashPassword } from './infrastructure/auth/password.js';

/**
 * Mandatory go-live gate (docs/SECURITY.md §7): with pharmacy B's token and pharmacy A's ids,
 * every tenant-owned resource must answer 404/empty for reads AND writes. One MySQL database
 * holds every pharmacy and shop_id is the only separator, so this converts "every repository
 * looks scoped" into a regression-tested invariant.
 *
 * Needs a real MySQL (DB_* env) — use a scratch database such as pos_test, never pos_hospital.
 */
const hasDb = Boolean(process.env.DB_USER && process.env.DB_NAME);

interface Pharmacy {
  tenantCode: string;
  userId: string;
  token: string;
  terminalKey: string;
  terminalId: string;
  productId: string;
  customerId: string;
  saleId: string;
  shiftId: string;
}

describe.skipIf(!hasDb)('tenant isolation', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let dbClient: Parameters<typeof provisionTenant>[0];
  let a: Pharmacy;
  let b: Pharmacy;

  const PASSWORD = 'isolation-test-pw-1';

  const headers = (p: Pharmacy) => ({ authorization: `Bearer ${p.token}`, 'x-terminal-key': p.terminalKey });

  async function setUpPharmacy(label: string): Promise<Pharmacy> {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const tenantCode = `ISO${label}${suffix}`;
    const provisioned = await provisionTenant(dbClient, {
      tenantCode,
      displayName: `Isolation ${label}`,
      adminUsername: 'owner',
      passwordHash: await hashPassword(PASSWORD),
    });

    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { tenantCode, username: 'owner', password: PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    let token = login.json().data.accessToken as string;

    const reg = await app.inject({
      method: 'POST',
      url: '/v1/terminals/register',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(reg.statusCode).toBe(201);
    const terminalKey = reg.json().data.deviceKey as string;
    const terminalId = reg.json().data.terminal.id as string;

    // The first login happened before a terminal existed, so its JWT has no terminal.
    // Shift routes read that claim (requireTerminalId), not X-Terminal-Key.
    await dbClient.run('DELETE FROM sessions WHERE user_id = ?', provisioned.userId);
    const relogin = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { tenantCode, username: 'owner', password: PASSWORD },
    });
    expect(relogin.statusCode).toBe(200);
    token = relogin.json().data.accessToken as string;
    expect(relogin.json().data.terminal?.id).toBe(terminalId);
    const full = { authorization: `Bearer ${token}`, 'x-terminal-key': terminalKey };

    const product = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: full,
      payload: { name: `Iso product ${label} ${suffix}`, sellingPricePaise: 1000 },
    });
    expect(product.statusCode).toBe(201);
    const productId = product.json().data.id as string;

    const stock = await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: full,
      payload: { productId, quantity: 10 },
    });
    expect(stock.statusCode).toBeLessThan(300);

    const customer = await app.inject({
      method: 'POST',
      url: '/v1/customers',
      headers: full,
      payload: { name: `Iso customer ${label}`, phone: `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}` },
    });
    expect(customer.statusCode).toBe(201);
    const customerId = customer.json().data.id as string;

    const sale = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: full,
      payload: {
        clientTransactionId: randomUUID(),
        customerId,
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: 1000 }],
      },
    });
    expect(sale.statusCode).toBe(201);

    const shift = await app.inject({
      method: 'POST',
      url: '/v1/shifts/open',
      headers: full,
      payload: { openingFloatPaise: 0 },
    });
    expect(shift.statusCode).toBe(201);

    return {
      tenantCode,
      userId: provisioned.userId,
      token,
      terminalKey,
      terminalId,
      productId,
      customerId,
      saleId: sale.json().data.id as string,
      shiftId: shift.json().data.id as string,
    };
  }

  beforeAll(async () => {
    const built = await buildApp();
    app = built.app;
    dbClient = built.db.db;
    await app.ready();
    a = await setUpPharmacy('A');
    b = await setUpPharmacy('B');
  }, 180_000);

  afterAll(async () => {
    await app?.close();
  });

  const inject = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, who: Pharmacy, payload?: object) =>
    app.inject({ method, url, headers: headers(who), ...(payload ? { payload } : {}) });

  // Regression for migration 046. Invoice numbers restart at -001 for every shop every day,
  // so two pharmacies selling on the same day legitimately hold the same number. The unique
  // key used to be the number alone, which made the second pharmacy's first bill a 500.
  // setUpPharmacy() already rang one sale for each (both asserted 201), so reaching this
  // point is half the proof; this checks the numbers really do coincide and stay readable
  // per shop, and that a second bill still advances the sequence.
  it('lets two pharmacies hold the same invoice number on the same day', async () => {
    const numberOf = async (who: Pharmacy) => {
      const res = await inject('GET', `/v1/sales/${who.saleId}`, who);
      expect(res.statusCode).toBe(200);
      return res.json().data.invoiceNumber as string;
    };

    const first = await numberOf(a);
    expect(await numberOf(b)).toBe(first);
    expect(first).toMatch(/-001$/);

    const second = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: headers(b),
      payload: {
        clientTransactionId: randomUUID(),
        items: [{ productId: b.productId, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: 1000 }],
      },
    });
    expect(second.statusCode).toBe(201);
    const detail = await inject('GET', `/v1/sales/${second.json().data.id as string}`, b);
    expect(detail.json().data.invoiceNumber).toMatch(/-002$/);
  });

  describe("B cannot read A's records by id (404)", () => {
    const reads: Array<[string, (p: Pharmacy) => string]> = [
      ['product', (p) => `/v1/products/${p.productId}`],
      ['product batches', (p) => `/v1/products/${p.productId}/batches`],
      ['customer', (p) => `/v1/customers/${p.customerId}`],
      ['sale detail', (p) => `/v1/sales/${p.saleId}`],
      ['reorder preview', (p) => `/v1/sales/${p.saleId}/reorder-preview`],
      ['invoice.html', (p) => `/v1/sales/${p.saleId}/invoice.html`],
      ['receipt.html', (p) => `/v1/sales/${p.saleId}/receipt.html`],
      ['invoice.pdf', (p) => `/v1/sales/${p.saleId}/invoice.pdf`],
      ['stock movements', (p) => `/v1/inventory/products/${p.productId}/movements`],
      ['stock reconcile', (p) => `/v1/inventory/products/${p.productId}/reconcile`],
      ['shift', (p) => `/v1/shifts/${p.shiftId}`],
    ];
    it.each(reads)('%s', async (_name, url) => {
      const res = await inject('GET', url(a), b);
      expect(res.statusCode).toBe(404);
      // control: the owner can read it, so the 404 above is isolation, not a bad URL
      const own = await inject('GET', url(a), a);
      expect(own.statusCode).toBe(200);
    });
  });

  describe("B cannot modify A's records (404, and A's data is untouched)", () => {
    it('patch product', async () => {
      const res = await inject('PATCH', `/v1/products/${a.productId}`, b, { name: 'hijacked' });
      expect(res.statusCode).toBe(404);
      const own = await inject('GET', `/v1/products/${a.productId}`, a);
      expect(own.json().data.name).not.toBe('hijacked');
    });

    it('create a batch under A product', async () => {
      const res = await inject('POST', `/v1/products/${a.productId}/batches`, b, {
        batchNumber: 'X',
        expiryDate: '2030-01-01',
        purchasePricePaise: 100,
        sellingPricePaise: 200,
        mrpPaise: 300,
        quantity: 5,
      });
      expect(res.statusCode).toBe(404);
    });

    it('patch and delete customer', async () => {
      expect((await inject('PATCH', `/v1/customers/${a.customerId}`, b, { name: 'hijacked' })).statusCode).toBe(404);
      expect((await inject('DELETE', `/v1/customers/${a.customerId}`, b)).statusCode).toBe(404);
      expect((await inject('GET', `/v1/customers/${a.customerId}`, a)).statusCode).toBe(200);
    });

    it('opening stock and adjustment on A product', async () => {
      const opening = await inject('POST', '/v1/inventory/opening-stock', b, { productId: a.productId, quantity: 99 });
      expect(opening.statusCode).toBe(404);
      const adjust = await inject('POST', '/v1/inventory/adjustments', b, {
        productId: a.productId,
        quantityDelta: 50,
        reason: 'isolation test',
      });
      expect([400, 404]).toContain(adjust.statusCode);
    });

    it('return and void A sale', async () => {
      const ret = await inject('POST', `/v1/sales/${a.saleId}/returns`, b, {
        clientTransactionId: randomUUID(),
        items: [{ productId: a.productId, quantity: 1 }],
      });
      expect([400, 404]).toContain(ret.statusCode);
      const voided = await inject('POST', `/v1/sales/${a.saleId}/void`, b, { reason: 'isolation test' });
      expect([400, 404]).toContain(voided.statusCode);
      const own = await inject('GET', `/v1/sales/${a.saleId}`, a);
      expect(own.json().data.status).toBe('COMPLETED');
    });

    it('sell A product from B till', async () => {
      const res = await inject('POST', '/v1/sales', b, {
        clientTransactionId: randomUUID(),
        items: [{ productId: a.productId, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: 1000 }],
      });
      expect(res.statusCode).toBe(404);
    });

    it('attach A customer to a B sale', async () => {
      const res = await inject('POST', '/v1/sales', b, {
        clientTransactionId: randomUUID(),
        customerId: a.customerId,
        items: [{ productId: b.productId, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: 1000 }],
      });
      expect(res.statusCode).toBe(404);
    });

    it('append items to an A sale from B till', async () => {
      const before = (await inject('GET', `/v1/sales/${a.saleId}`, a)).json().data.totalPaise;
      const res = await inject('POST', '/v1/sales', b, {
        clientTransactionId: randomUUID(),
        appendToSaleId: a.saleId,
        items: [{ productId: b.productId, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: 1000 }],
      });
      expect(res.statusCode).toBe(404);
      const own = await inject('GET', `/v1/sales/${a.saleId}`, a);
      expect(own.json().data.totalPaise).toBe(before);
    });

    it('reorder from an A sale on the B till', async () => {
      const res = await inject('POST', '/v1/sales', b, {
        clientTransactionId: randomUUID(),
        reorderSourceSaleId: a.saleId,
        items: [{ productId: b.productId, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: 1000 }],
      });
      expect(res.statusCode).toBe(404);
    });

    it('reset A user password and revoke A terminal', async () => {
      const reset = await inject('POST', `/v1/users/${a.userId}/reset-password`, b, { newPassword: 'hijacked-pw-12345' });
      expect(reset.statusCode).toBe(404);
      const revoke = await inject('POST', `/v1/terminals/${a.terminalId}/revoke`, b);
      expect(revoke.statusCode).toBe(404);
      // A can still log in with the original password and still has an active terminal
      const login = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { tenantCode: a.tenantCode, username: 'owner', password: PASSWORD },
      });
      expect([200, 409]).toContain(login.statusCode); // 409 = ALREADY_LOGGED_IN, still proves password unchanged
      const terminals = await inject('GET', '/v1/terminals', a);
      expect(terminals.json().data.terminals.some((t: { id: string; status: string }) => t.id === a.terminalId && t.status === 'ACTIVE')).toBe(true);
    });

    it('force-logout A user', async () => {
      const res = await inject('POST', `/v1/users/${a.userId}/force-logout`, b);
      expect(res.statusCode).toBe(404);
      // A's session survived: an authenticated read still works.
      expect((await inject('GET', `/v1/products/${a.productId}`, a)).statusCode).toBe(200);
      // And nobody force-logs-out themselves through this route.
      expect((await inject('POST', `/v1/users/${a.userId}/force-logout`, a)).statusCode).toBe(409);
    });
  });

  describe("B's lists never contain A's rows", () => {
    const containsA = (body: unknown) => JSON.stringify(body).includes(a.productId) || JSON.stringify(body).includes(a.saleId) || JSON.stringify(body).includes(a.customerId);

    it.each([
      '/v1/products',
      '/v1/products/search?q=Iso',
      '/v1/customers',
      '/v1/sales',
      `/v1/sales?customerId=${'__A_CUSTOMER__'}`,
      '/v1/inventory/stock',
      '/v1/users',
      '/v1/terminals',
      '/v1/purchases/import',
      '/v1/reports/product-sales',
      '/v1/reports/stock',
    ])('%s', async (url) => {
      const resolved = url.replace('__A_CUSTOMER__', a.customerId);
      const res = await inject('GET', resolved, b);
      expect(res.statusCode).toBeLessThan(500);
      if (res.statusCode === 200) expect(containsA(res.json())).toBe(false);
    });

    it('A user and terminal ids are absent from B lists', async () => {
      const users = await inject('GET', '/v1/users', b);
      expect(JSON.stringify(users.json())).not.toContain(a.userId);
      const terminals = await inject('GET', '/v1/terminals', b);
      expect(JSON.stringify(terminals.json())).not.toContain(a.terminalId);
    });
  });

  describe('purchase invoices', () => {
    it("B cannot read, update or confirm an invoice id it does not own (404)", async () => {
      const ghost = randomUUID();
      expect((await inject('GET', `/v1/purchases/import/${ghost}`, b)).statusCode).toBe(404);
      expect((await inject('PUT', `/v1/purchases/import/${ghost}/items`, b, { items: [] })).statusCode).toBeGreaterThanOrEqual(400);
      expect((await inject('POST', `/v1/purchases/import/${ghost}/confirm`, b, { items: [] })).statusCode).toBeGreaterThanOrEqual(400);
    });
    // TBD — needs a fixture PDF to create a real A invoice, then replay it as B, including a
    // MATCHED row whose productId is A's product. Tracked in docs/SECURITY.md §7.
  });
});
