import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from './app.js';

const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('reports vertical slice', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let db: Awaited<ReturnType<typeof buildApp>>['db'];
  let tempDir: string;
  let accessToken: string;
  let terminalKey: string;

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
    // Customer columns carry the bill's own snapshot; both keys always present (null = walk-in).
    expect(sale).toHaveProperty('customerName');
    expect(sale).toHaveProperty('customerPhone');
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

  describe('gst summary', () => {
    // A date no other suite writes to: the suites share one MySQL database and run
    // concurrently, so a delta over "today" would be flaky. Only this test touches 2020-03-15.
    const isolatedDay = '2020-03-15';
    const isolatedCreatedAt = '2020-03-15T06:00:00.000Z';

    const gstSummary = async (from: string, to: string) => {
      const res = await app.inject({
        method: 'GET',
        url: `/v1/reports/gst-summary?from=${from}&to=${to}`,
        headers: authHeaders(),
      });
      expect(res.statusCode).toBe(200);
      return res.json().data as {
        slabs: Array<{
          ratePercent: number;
          billCount: number;
          grossPaise: number;
          taxableValuePaise: number;
          cgstPaise: number;
          sgstPaise: number;
          totalTaxPaise: number;
        }>;
        totals: { billCount: number; grossPaise: number; taxableValuePaise: number; totalTaxPaise: number };
      };
    };

    async function createPharmacySale(pricePaise: number, gstRatePercent = 5) {
      const productRes = await app.inject({
        method: 'POST',
        url: '/v1/products',
        headers: authHeaders(),
        payload: { name: `Gst Med ${crypto.randomUUID().slice(0, 6)}`, sellingPricePaise: pricePaise, isPharmacy: true, gstRatePercent },
      });
      const productId = productRes.json().data.id;
      const batchRes = await app.inject({
        method: 'POST',
        url: `/v1/products/${productId}/batches`,
        headers: authHeaders(),
        payload: {
          batchNumber: 'GST-1',
          expiryDate: '2099-12-31',
          purchasePricePaise: 500,
          sellingPricePaise: pricePaise,
          mrpPaise: pricePaise,
          quantity: 0,
        },
      });
      await app.inject({
        method: 'POST',
        url: '/v1/inventory/opening-stock',
        headers: authHeaders(),
        payload: { productId, quantity: 5, batchId: batchRes.json().data.id },
      });
      const saleRes = await app.inject({
        method: 'POST',
        url: '/v1/sales',
        headers: authHeaders(),
        payload: {
          clientTransactionId: crypto.randomUUID(),
          items: [{ productId, quantity: 1 }],
          payments: [{ method: 'CASH', amountPaise: pricePaise }],
        },
      });
      expect(saleRes.statusCode).toBe(201);
      return saleRes.json().data.id as string;
    }

    it('splits a tax-inclusive bill into taxable value + CGST + SGST in its rate slab', async () => {
      const before = await gstSummary(isolatedDay, isolatedDay);
      const slab5 = (r: typeof before) => r.slabs.find((x) => x.ratePercent === 5);

      // 1050 paise at 5% inclusive: taxable 1000, CGST 25, SGST 25.
      const pharmacySaleId = await createPharmacySale(1050);
      await db.db.run('UPDATE sales SET created_at = ? WHERE id = ?', isolatedCreatedAt, pharmacySaleId);
      // Different rates on the same day land in their own slabs: 12% (1120 -> taxable 1000,
      // CGST 60, SGST 60) and 0% (no tax, taxable == gross).
      const twelveId = await createPharmacySale(1120, 12);
      await db.db.run('UPDATE sales SET created_at = ? WHERE id = ?', isolatedCreatedAt, twelveId);
      const zeroId = await createPharmacySale(900, 0);
      await db.db.run('UPDATE sales SET created_at = ? WHERE id = ?', isolatedCreatedAt, zeroId);

      const after = await gstSummary(isolatedDay, isolatedDay);

      expect((slab5(after)?.grossPaise ?? 0) - (slab5(before)?.grossPaise ?? 0)).toBe(1050);
      expect((slab5(after)?.taxableValuePaise ?? 0) - (slab5(before)?.taxableValuePaise ?? 0)).toBe(1000);
      expect((slab5(after)?.cgstPaise ?? 0) - (slab5(before)?.cgstPaise ?? 0)).toBe(25);
      expect((slab5(after)?.sgstPaise ?? 0) - (slab5(before)?.sgstPaise ?? 0)).toBe(25);
      expect((slab5(after)?.billCount ?? 0) - (slab5(before)?.billCount ?? 0)).toBe(1);

      const twelve = after.slabs.find((x) => x.ratePercent === 12);
      expect(twelve).toBeDefined();
      expect(twelve!.grossPaise).toBeGreaterThanOrEqual(1120);
      expect(twelve!.cgstPaise).toBe(twelve!.sgstPaise);

      const zero = after.slabs.find((x) => x.ratePercent === 0);
      expect(zero).toBeDefined();
      expect(zero!.totalTaxPaise).toBe(0);
      expect(zero!.taxableValuePaise).toBe(zero!.grossPaise);
      expect(after.slabs.map((x) => x.ratePercent)).toEqual([...after.slabs.map((x) => x.ratePercent)].sort((a, b) => a - b));

      // Every slab reconciles, and the totals row is the sum of the slabs.
      for (const slab of after.slabs) {
        expect(slab.taxableValuePaise + slab.cgstPaise + slab.sgstPaise).toBe(slab.grossPaise);
        expect(slab.totalTaxPaise).toBe(slab.cgstPaise + slab.sgstPaise);
      }
      expect(after.totals.grossPaise).toBe(after.slabs.reduce((n, s) => n + s.grossPaise, 0));
      expect(after.totals.totalTaxPaise).toBe(after.slabs.reduce((n, s) => n + s.totalTaxPaise, 0));
      // Distinct bills, not the sum of per-slab counts: a bill with mixed rates counts once.
      expect(after.totals.billCount).toBeLessThanOrEqual(after.slabs.reduce((n, s) => n + s.billCount, 0));
    });

    it('leaves out a bill that was fully returned or voided', async () => {
      const before = await gstSummary(isolatedDay, isolatedDay);
      const saleId = await createPharmacySale(2100);
      await db.db.run('UPDATE sales SET created_at = ?, status = ? WHERE id = ?', isolatedCreatedAt, 'VOID', saleId);

      const after = await gstSummary(isolatedDay, isolatedDay);
      expect(after.totals.grossPaise).toBe(before.totals.grossPaise);
      expect(after.totals.billCount).toBe(before.totals.billCount);
    });

    it('returns empty slabs and zero totals for a period with no bills', async () => {
      const report = await gstSummary('2019-01-01', '2019-01-31');
      expect(report.slabs).toEqual([]);
      expect(report.totals.billCount).toBe(0);
      expect(report.totals.grossPaise).toBe(0);
    });

    it('rejects an inverted range and a malformed date', async () => {
      const inverted = await app.inject({
        method: 'GET',
        url: '/v1/reports/gst-summary?from=2026-08-30&to=2026-08-01',
        headers: authHeaders(),
      });
      expect(inverted.statusCode).toBe(400);

      const malformed = await app.inject({
        method: 'GET',
        url: '/v1/reports/gst-summary?from=nope&to=2026-08-01',
        headers: authHeaders(),
      });
      expect(malformed.statusCode).toBeGreaterThanOrEqual(400);
      expect(malformed.statusCode).toBeLessThan(500);
    });
  });

  describe('dashboard custom range', () => {
    const get = (query: string) =>
      app.inject({ method: 'GET', url: `/v1/reports/dashboard${query}`, headers: authHeaders() });

    it('returns exactly the requested past days, zero-filled and consecutive', async () => {
      const res = await get('?from=2020-03-14&to=2020-03-16');
      expect(res.statusCode).toBe(200);
      const { trend } = res.json().data;
      expect(trend.map((p: { date: string }) => p.date)).toEqual(['2020-03-14', '2020-03-15', '2020-03-16']);
      for (const point of trend) {
        expect(point.saleCount).toBeGreaterThanOrEqual(0);
        if (point.saleCount === 0) expect(point.revenuePaise).toBe(0);
      }
    });

    it('a custom range overrides days', async () => {
      const res = await get('?days=30&from=2020-03-15&to=2020-03-15');
      expect(res.statusCode).toBe(200);
      expect(res.json().data.trend).toHaveLength(1);
    });

    it('rejects a half-given, inverted, or over-long range', async () => {
      expect((await get('?from=2020-03-14')).statusCode).toBe(400);
      expect((await get('?from=2020-03-16&to=2020-03-14')).statusCode).toBe(400);
      expect((await get('?from=2020-01-01&to=2020-06-01')).statusCode).toBe(400);
    });

    it('accepts exactly 90 days and rejects 91', async () => {
      expect((await get('?from=2020-01-01&to=2020-03-30')).statusCode).toBe(200);
      expect((await get('?from=2020-01-01&to=2020-03-31')).statusCode).toBe(400);
    });
  });
});
