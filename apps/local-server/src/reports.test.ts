import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from './app.js';

describe('reports vertical slice', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let db: Awaited<ReturnType<typeof buildApp>>['db'];
  let tempDir: string;
  let accessToken: string;

  /** The same shop-local calendar day the reports repository buckets by. */
  const shopToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'pos-reports-test-'));
    process.env.DATABASE_PATH = join(tempDir, 'test.db');
    process.env.BACKUP_DIR = join(tempDir, 'backups');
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
  });

  afterAll(async () => {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  const authHeaders = () => ({ authorization: `Bearer ${accessToken}` });
  // Reports bucket by shop-local calendar day, so the UTC date is the wrong question
  // to ask them between 18:30 and 24:00 UTC.
  const today = shopToday();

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

    const saleRes = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: authHeaders(),
      payload: {
        clientTransactionId: crypto.randomUUID(),
        items: [{ productId, quantity: 1 }],
        payments: [{ method: 'CASH', amountPaise: totalPaise }],
      },
    });

    return saleRes.json().data.id as string;
  }

  const dashboard = async (query = '') => {
    const res = await app.inject({
      method: 'GET',
      url: `/v1/reports/dashboard${query}`,
      headers: authHeaders(),
    });
    expect(res.statusCode).toBe(200);
    return res.json().data;
  };

  // Every suite in this package shares one MySQL database and vitest runs the files
  // concurrently, so this must assert the zero-fill *invariants* rather than an empty
  // shop — "no sales exist yet" is not something a single test file can rely on.
  it('dashboard trend is zero-filled: consecutive days, no gaps, no absent fields', async () => {
    const data = await dashboard('?days=7');

    expect(data.trend).toHaveLength(7);
    expect(data.trend.at(-1).date).toBe(shopToday());

    for (const [index, point] of data.trend.entries()) {
      // A day with no sales is present and zero, never missing from the array.
      expect(typeof point.date).toBe('string');
      expect(point.saleCount).toBeGreaterThanOrEqual(0);
      expect(point.revenuePaise).toBeGreaterThanOrEqual(0);
      expect(point.itemCount).toBeGreaterThanOrEqual(0);

      // Consecutive calendar days — a gap would mean a day was dropped rather than
      // zero-filled, which is what the fill exists to prevent.
      if (index > 0) {
        const previous = Date.parse(`${data.trend[index - 1].date}T00:00:00.000Z`);
        expect(Date.parse(`${point.date}T00:00:00.000Z`) - previous).toBe(86_400_000);
      }

      // No bills that day ⇒ no revenue and no units, whatever else is in the database.
      if (point.saleCount === 0) {
        expect(point.revenuePaise).toBe(0);
        expect(point.itemCount).toBe(0);
      }
    }
  });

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

    // Critical is a subset of low stock, both derived from the same threshold.
    expect(data.criticalStockCount).toBeLessThanOrEqual(data.lowStockCount);
    for (const item of data.lowStockItems) {
      expect(['CRITICAL', 'LOW']).toContain(item.status);
      const critical = item.quantity <= Math.floor(data.lowStockThreshold / 2);
      expect(item.status).toBe(critical ? 'CRITICAL' : 'LOW');
    }

    // within7 is a subset of within30; items are batches, counts are products.
    expect(data.expiry.within7Count).toBeLessThanOrEqual(data.expiry.within30Count);
    expect(Array.isArray(data.expiry.items)).toBe(true);
    expect(data.expiry.items.length).toBeLessThanOrEqual(8);

    // A sale settled with one tender reports that tender, never SPLIT.
    const sale = data.recentSales[0];
    expect(sale.paymentMethod).toBe('CASH');
  });

  it('days selects the trend window and defaults to 14', async () => {
    for (const days of [1, 7, 14, 30]) {
      const data = await dashboard(`?days=${days}`);
      expect(data.trend).toHaveLength(days);
      // The window ends on today and runs back `days - 1` days.
      expect(data.trend.at(-1).date).toBe(shopToday());
      expect(data.trend).toHaveLength(new Set(data.trend.map((p: { date: string }) => p.date)).size);
    }

    expect((await dashboard()).trend).toHaveLength(14);
  });

  it('trend carries itemCount matching the units sold', async () => {
    const before = await dashboard('?days=1');
    const beforeItems = before.trend[0].itemCount;

    await createSale(1200);

    const after = await dashboard('?days=1');
    expect(after.trend[0].itemCount).toBe(beforeItems + 1);
  });

  it('days=1 period totals reconcile with the daily sales report', async () => {
    await createSale(3300);

    const data = await dashboard('?days=1');
    const daily = await app.inject({
      method: 'GET',
      url: `/v1/reports/daily-sales?date=${shopToday()}`,
      headers: authHeaders(),
    });

    expect(daily.statusCode).toBe(200);
    expect(data.trend[0].saleCount).toBe(daily.json().data.saleCount);
    expect(data.trend[0].revenuePaise).toBe(daily.json().data.totalPaise);
    // The dashboard's own "today" card comes from the same report, so it must agree too.
    expect(data.todaysSaleCount).toBe(daily.json().data.saleCount);
    expect(data.todaysRevenuePaise).toBe(daily.json().data.totalPaise);
  });

  it('buckets a sale by the shop-local day, not the UTC day', async () => {
    const saleId = await createSale(4400);
    const before = await dashboard('?days=1');

    // Move the bill to 00:30 IST today, which is still *yesterday* in UTC. Grouping
    // on the raw UTC date would drop it out of today — the bug this window fixes.
    const localMidnightUtcMs = Date.parse(`${shopToday()}T00:00:00.000Z`) - 330 * 60_000;
    const createdAt = new Date(localMidnightUtcMs + 30 * 60_000).toISOString();
    expect(createdAt.slice(0, 10)).not.toBe(shopToday());

    await db.db.run('UPDATE sales SET created_at = ? WHERE id = ?', createdAt, saleId);

    const after = await dashboard('?days=1');
    expect(after.trend).toHaveLength(1);
    expect(after.trend[0].date).toBe(shopToday());
    // Still counted: the early-morning bill belongs to today in shop time.
    expect(after.trend[0].saleCount).toBe(before.trend[0].saleCount);
    expect(after.trend[0].revenuePaise).toBe(before.trend[0].revenuePaise);
  });
});
