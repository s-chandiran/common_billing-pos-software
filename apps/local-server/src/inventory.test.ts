import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from './app.js';

const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('inventory vertical slice', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let tempDir: string;
  let accessToken: string;
  let productId: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'pos-inventory-test-'));
    process.env.DATABASE_PATH = join(tempDir, 'test.db');
    process.env.JWT_SECRET = 'test-jwt-secret-min-16-chars';
    process.env.SEED_ADMIN_PASSWORD = 'admin123';

    const built = await buildApp();
    app = built.app;
    await app.ready();

    const login = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { username: 'admin', password: 'admin123' },
    });
    accessToken = login.json().data.accessToken;

    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: { name: 'Inventory Test Product', sellingPricePaise: 1000 },
    });
    productId = productRes.json().data.id;
  });

  afterAll(async () => {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  const authHeaders = () => ({ authorization: `Bearer ${accessToken}` });

  it('opening stock → balance projection → movement ledger reconcile', async () => {
    const openingRes = await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: authHeaders(),
      payload: { productId, quantity: 100 },
    });
    expect(openingRes.statusCode).toBe(201);
    expect(openingRes.json().data.movementType).toBe('OPENING_STOCK');
    expect(openingRes.json().data.quantityAfter).toBe(100);

    const stockRes = await app.inject({
      method: 'GET',
      url: '/v1/inventory/stock',
      headers: authHeaders(),
    });
    expect(stockRes.statusCode).toBe(200);
    const item = stockRes.json().data.find((s: { productId: string }) => s.productId === productId);
    expect(item.quantity).toBe(100);

    const reconcileRes = await app.inject({
      method: 'GET',
      url: `/v1/inventory/products/${productId}/reconcile`,
      headers: authHeaders(),
    });
    expect(reconcileRes.json().data.matches).toBe(true);
    expect(reconcileRes.json().data.balance).toBe(100);
    expect(reconcileRes.json().data.ledgerSum).toBe(100);
  });

  it('adjustment OUT reduces stock and never goes negative', async () => {
    const adjustRes = await app.inject({
      method: 'POST',
      url: '/v1/inventory/adjustments',
      headers: authHeaders(),
      payload: { productId, direction: 'OUT', quantity: 30 },
    });
    expect(adjustRes.statusCode).toBe(201);
    expect(adjustRes.json().data.quantityAfter).toBe(70);

    const overRes = await app.inject({
      method: 'POST',
      url: '/v1/inventory/adjustments',
      headers: authHeaders(),
      payload: { productId, direction: 'OUT', quantity: 100 },
    });
    expect(overRes.statusCode).toBe(422);
    expect(overRes.json().error.code).toBe('INSUFFICIENT_STOCK');
  });

  it('rejects duplicate opening stock', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: authHeaders(),
      payload: { productId, quantity: 10 },
    });
    expect(res.statusCode).toBe(409);
  });

  it('pharmacy opening stock updates batch quantity atomically', async () => {
    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: authHeaders(),
      payload: { name: 'Pharmacy Stock Product', sellingPricePaise: 500, isPharmacy: true },
    });
    const pharmProductId = productRes.json().data.id;

    const batchRes = await app.inject({
      method: 'POST',
      url: `/v1/products/${pharmProductId}/batches`,
      headers: authHeaders(),
      payload: {
        batchNumber: 'B-INV-1',
        expiryDate: '2027-06-01',
        purchasePricePaise: 300,
        sellingPricePaise: 500,
        mrpPaise: 500,
        quantity: 0,
      },
    });
    const batchId = batchRes.json().data.id;

    const openingRes = await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: authHeaders(),
      payload: { productId: pharmProductId, quantity: 40, batchId },
    });
    expect(openingRes.statusCode).toBe(201);

    const batchesRes = await app.inject({
      method: 'GET',
      url: `/v1/products/${pharmProductId}/batches`,
      headers: authHeaders(),
    });
    expect(batchesRes.json().data[0].quantity).toBe(40);
  });
});
