import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from './app.js';

describe('reports vertical slice', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let tempDir: string;
  let accessToken: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'pos-reports-test-'));
    process.env.DATABASE_PATH = join(tempDir, 'test.db');
    process.env.BACKUP_DIR = join(tempDir, 'backups');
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
  });

  afterAll(async () => {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  const authHeaders = () => ({ authorization: `Bearer ${accessToken}` });
  const today = new Date().toISOString().slice(0, 10);

  async function createSale(totalPaise: number) {
    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: authHeaders(),
      payload: { name: `Report Product ${crypto.randomUUID().slice(0, 6)}`, sellingPricePaise: totalPaise },
    });
    const productId = productRes.json().data.id;

    await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: authHeaders(),
      payload: { productId, quantity: 10 },
    });

    await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: authHeaders(),
      payload: {
        clientTransactionId: crypto.randomUUID(),
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: totalPaise }],
      },
    });
  }

  it('daily sales report reflects completed sales', async () => {
    await createSale(1500);

    const res = await app.inject({
      method: 'GET',
      url: `/v1/reports/daily-sales?date=${today}`,
      headers: authHeaders(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.saleCount).toBeGreaterThanOrEqual(1);
    expect(res.json().data.totalPaise).toBeGreaterThanOrEqual(1500);
    expect(res.json().data.payments.some((p: { method: string }) => p.method === 'CASH')).toBe(true);
  });

  it('sales summary aggregates date range', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/reports/sales-summary?from=${today}&to=${today}`,
      headers: authHeaders(),
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.from).toBe(today);
    expect(res.json().data.saleCount).toBeGreaterThanOrEqual(1);
  });

  it('inventory report values stock on hand', async () => {
    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: authHeaders(),
      payload: { name: 'Valued Stock Item', sellingPricePaise: 2000 },
    });
    const productId = productRes.json().data.id;

    await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: authHeaders(),
      payload: { productId, quantity: 5 },
    });

    const res = await app.inject({
      method: 'GET',
      url: '/v1/reports/inventory',
      headers: authHeaders(),
    });

    expect(res.statusCode).toBe(200);
    const item = res.json().data.items.find((i: { productId: string }) => i.productId === productId);
    expect(item.quantity).toBe(5);
    expect(item.valuePaise).toBe(10000);
    expect(res.json().data.totalValuePaise).toBeGreaterThanOrEqual(10000);
  });

  it('dashboard analytics returns overview metrics', async () => {
    await createSale(2500);

    const res = await app.inject({
      method: 'GET',
      url: '/v1/reports/dashboard',
      headers: authHeaders(),
    });

    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.todaysSaleCount).toBeGreaterThanOrEqual(1);
    expect(data.trend).toHaveLength(14);
    expect(Array.isArray(data.topProducts)).toBe(true);
    expect(Array.isArray(data.recentSales)).toBe(true);
  });
});
