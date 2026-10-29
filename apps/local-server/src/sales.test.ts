import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from './app.js';
import { provisionTenant } from './application/tenant-provisioning.service.js';
import { hashPassword } from './infrastructure/auth/password.js';

const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('sales vertical slice', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let db: Awaited<ReturnType<typeof buildApp>>['db'];
  let tempDir: string;
  let accessToken: string;
  let terminalKey: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'pos-sales-test-'));
    process.env.DATABASE_PATH = join(tempDir, 'test.db');
    process.env.JWT_SECRET = 'test-jwt-secret-min-16-chars';
    process.env.SEED_ADMIN_PASSWORD = 'admin123';

    const built = await buildApp();
    app = built.app;
    db = built.db;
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
  });

  afterAll(async () => {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  const authHeaders = () => ({ authorization: `Bearer ${accessToken}`, 'x-terminal-key': terminalKey });

  async function createRetailProductWithStock(quantity: number) {
    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: authHeaders(),
      payload: { name: `Retail ${crypto.randomUUID().slice(0, 8)}`, sellingPricePaise: 1000 },
    });
    const productId = productRes.json().data.id;

    await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: authHeaders(),
      payload: { productId, quantity },
    });

    return productId;
  }

  it('completes retail sale, deducts stock, assigns daily invoice number', async () => {
    const productId = await createRetailProductWithStock(50);
    const clientTransactionId = crypto.randomUUID();

    const saleRes = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: authHeaders(),
      payload: {
        clientTransactionId,
        items: [{ productId, quantity: 3 }],
        payments: [{ method: 'CASH', amountPaise: 3000 }],
      },
    });

    expect(saleRes.statusCode).toBe(201);
    const sale = saleRes.json().data;
    expect(sale.invoiceNumber).toMatch(/^INV-\d{8}-\d{3}$/);
    expect(sale.totalPaise).toBe(3000);
    expect(sale.clientTransactionId).toBe(clientTransactionId);

    const stockRes = await app.inject({
      method: 'GET',
      url: '/v1/inventory/stock',
      headers: authHeaders(),
    });
    const item = stockRes.json().data.find((s: { productId: string }) => s.productId === productId);
    expect(item.quantity).toBe(47);
  });

  it('returns cached result on idempotent retry', async () => {
    const productId = await createRetailProductWithStock(20);
    const clientTransactionId = crypto.randomUUID();
    const payload = {
      clientTransactionId,
      items: [{ productId, quantity: 1 }],
      payments: [{ method: 'UPI', amountPaise: 1000 }],
    };

    const first = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: authHeaders(),
      payload,
    });
    const second = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: authHeaders(),
      payload,
    });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.json().data.id).toBe(first.json().data.id);
    expect(second.json().data.invoiceNumber).toBe(first.json().data.invoiceNumber);
  });

  it('rejects duplicate clientTransactionId with different payload', async () => {
    const productA = await createRetailProductWithStock(10);
    const productB = await createRetailProductWithStock(10);
    const clientTransactionId = crypto.randomUUID();

    await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: authHeaders(),
      payload: {
        clientTransactionId,
        items: [{ productId: productA, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: 1000 }],
      },
    });

    const conflict = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: authHeaders(),
      payload: {
        clientTransactionId,
        items: [{ productId: productB, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: 1000 }],
      },
    });

    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe('DUPLICATE_TRANSACTION');
  });

  it('rejects payment total mismatch', async () => {
    const productId = await createRetailProductWithStock(10);

    const res = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: authHeaders(),
      payload: {
        clientTransactionId: crypto.randomUUID(),
        items: [{ productId, quantity: 2 }],
        payments: [{ method: 'CASH', amountPaise: 1500 }],
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects sale when stock is insufficient', async () => {
    const productId = await createRetailProductWithStock(2);

    const res = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: authHeaders(),
      payload: {
        clientTransactionId: crypto.randomUUID(),
        items: [{ productId, quantity: 5 }],
        payments: [{ method: 'CASH', amountPaise: 5000 }],
      },
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('INSUFFICIENT_STOCK');
  });

  it('allocates pharmacy stock via FEFO across batches', async () => {
    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: authHeaders(),
      payload: { name: 'FEFO Med', sellingPricePaise: 500, isPharmacy: true },
    });
    const productId = productRes.json().data.id;

    const batchARes = await app.inject({
      method: 'POST',
      url: `/v1/products/${productId}/batches`,
      headers: authHeaders(),
      payload: {
        batchNumber: 'EARLY',
        expiryDate: '2027-03-01',
        purchasePricePaise: 300,
        sellingPricePaise: 500,
        mrpPaise: 500,
        quantity: 0,
      },
    });
    const batchBRes = await app.inject({
      method: 'POST',
      url: `/v1/products/${productId}/batches`,
      headers: authHeaders(),
      payload: {
        batchNumber: 'LATE',
        expiryDate: '2027-09-01',
        purchasePricePaise: 300,
        sellingPricePaise: 500,
        mrpPaise: 500,
        quantity: 0,
      },
    });
    const batchAId = batchARes.json().data.id;
    const batchBId = batchBRes.json().data.id;

    await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: authHeaders(),
      payload: { productId, quantity: 2, batchId: batchAId },
    });
    await app.inject({
      method: 'POST',
      url: '/v1/inventory/adjustments',
      headers: authHeaders(),
      payload: { productId, direction: 'IN', quantity: 5, batchId: batchBId },
    });

    const saleRes = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: authHeaders(),
      payload: {
        clientTransactionId: crypto.randomUUID(),
        items: [{ productId, quantity: 4 }],
        payments: [{ method: 'CARD', amountPaise: 2000 }],
      },
    });

    expect(saleRes.statusCode).toBe(201);
    const items = saleRes.json().data.items;
    expect(items).toHaveLength(2);
    expect(items[0].batchId).toBe(batchAId);
    expect(items[0].quantity).toBe(2);
    expect(items[1].batchId).toBe(batchBId);
    expect(items[1].quantity).toBe(2);
  });

  it('rejects pharmacy sale when only expired batches remain', async () => {
    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: authHeaders(),
      payload: { name: 'Expired Med', sellingPricePaise: 500, isPharmacy: true },
    });
    const productId = productRes.json().data.id;

    const batchRes = await app.inject({
      method: 'POST',
      url: `/v1/products/${productId}/batches`,
      headers: authHeaders(),
      payload: {
        batchNumber: 'OLD',
        expiryDate: '2027-12-31',
        purchasePricePaise: 300,
        sellingPricePaise: 500,
        mrpPaise: 500,
        quantity: 0,
      },
    });
    const batchId = batchRes.json().data.id;

    await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: authHeaders(),
      payload: { productId, quantity: 10, batchId },
    });

    await db.db.run('UPDATE product_batches SET expiry_date = ? WHERE id = ?', '2020-01-01', batchId);

    const res = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: authHeaders(),
      payload: {
        clientTransactionId: crypto.randomUUID(),
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: 500 }],
      },
    });

    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('PRODUCT_EXPIRED');
  });

  describe('GET /v1/sales/:id', () => {
    it('returns the bill with items, tax split and tenders', async () => {
      const productId = await createRetailProductWithStock(10);
      const saleRes = await app.inject({
        method: 'POST',
        url: '/v1/sales',
        headers: authHeaders(),
        payload: {
          clientTransactionId: crypto.randomUUID(),
          items: [{ productId, quantity: 2 }],
          payments: [{ method: 'CASH', amountPaise: 2000 }],
        },
      });
      expect(saleRes.statusCode).toBe(201);
      const saleId = saleRes.json().data.id;

      const res = await app.inject({ method: 'GET', url: `/v1/sales/${saleId}`, headers: authHeaders() });
      expect(res.statusCode).toBe(200);
      const sale = res.json().data;
      expect(sale.id).toBe(saleId);
      expect(sale.status).toBe('COMPLETED');
      expect(sale.totalPaise).toBe(2000);
      expect(sale.items).toHaveLength(1);
      expect(sale.items[0].quantity).toBe(2);
      expect(sale.items[0].lineTotalPaise).toBe(2000);
      expect(sale.payments).toEqual([{ method: 'CASH', amountPaise: 2000 }]);
    });

    it('404s for an unknown id', async () => {
      const res = await app.inject({ method: 'GET', url: '/v1/sales/does-not-exist', headers: authHeaders() });
      expect(res.statusCode).toBe(404);
    });

    it("404s for another pharmacy's bill, never leaking it", async () => {
      const productId = await createRetailProductWithStock(5);
      const saleRes = await app.inject({
        method: 'POST',
        url: '/v1/sales',
        headers: authHeaders(),
        payload: {
          clientTransactionId: crypto.randomUUID(),
          items: [{ productId, quantity: 1 }],
          payments: [{ method: 'CASH', amountPaise: 1000 }],
        },
      });
      const saleId = saleRes.json().data.id;

      const code = `ISO${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`.toUpperCase();
      // Public signup now needs verified email + WhatsApp codes, so provision the second
      // pharmacy directly (the same function signup and the vendor portal call) and log in.
      await provisionTenant(db.db, {
        tenantCode: code,
        displayName: 'Isolation Pharmacy',
        adminUsername: 'owner',
        passwordHash: await hashPassword('secret123'),
      });
      const otherLogin = await app.inject({
        method: 'POST',
        url: '/v1/auth/login',
        payload: { tenantCode: code, username: 'owner', password: 'secret123' },
      });
      expect(otherLogin.statusCode).toBe(200);
      const otherToken = otherLogin.json().data.accessToken;

      const res = await app.inject({
        method: 'GET',
        url: `/v1/sales/${saleId}`,
        headers: { authorization: `Bearer ${otherToken}` },
      });
      expect(res.statusCode).toBe(404);
    });
  });
});
