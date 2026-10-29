import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from './app.js';

const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('product import', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let tempDir: string;
  let accessToken: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'pos-import-test-'));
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
  });

  afterAll(async () => {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  const authHeaders = () => ({ authorization: `Bearer ${accessToken}` });

  it('imports pharmacy invoice lines and is idempotent on re-import', async () => {
    const payload = [
      {
        name: 'Imported Amlodipine 5mg',
        batchNumber: 'IMP-001',
        expiryDate: '2028-05-30',
        mrp: 53.65,
        saleRate: 5.9,
        quantity: 30,
        hsnCode: '300490',
        packSize: '10x10',
        gstRatePercent: 12,
      },
      {
        name: 'Imported Cetirizine 10mg',
        batchNumber: 'IMP-002',
        expiryDate: '2027-12-30',
        mrp: 17.66,
        saleRate: 2.77,
        quantity: 50,
      },
    ];

    const first = await app.inject({
      method: 'POST',
      url: '/v1/products/import',
      headers: authHeaders(),
      payload,
    });
    expect(first.statusCode).toBe(201);
    const firstSummary = first.json().data;
    expect(firstSummary.productsCreated).toBe(2);
    expect(firstSummary.batchesAdded).toBe(2);
    expect(firstSummary.failed).toBe(0);
    expect(firstSummary.results[0]?.barcode).toMatch(/^20\d{11}$/);

    const barcode = firstSummary.results[0]!.barcode as string;
    const scanned = await app.inject({
      method: 'GET',
      url: `/v1/products/search?barcode=${barcode}`,
      headers: authHeaders(),
    });
    expect(scanned.statusCode).toBe(200);
    expect(scanned.json().data[0].name).toBe('Imported Amlodipine 5mg');

    const search = await app.inject({
      method: 'GET',
      url: '/v1/products/search?q=Amlodipine',
      headers: authHeaders(),
    });
    expect(search.statusCode).toBe(200);
    const product = search.json().data[0];
    expect(product.isPharmacy).toBe(true);
    expect(product.mrpPaise).toBe(5365);
    expect(product.hsnCode).toBe('300490');
    expect(product.packSize).toBe('10x10');
    expect(product.gstRatePercent).toBe(12);

    const second = await app.inject({
      method: 'POST',
      url: '/v1/products/import',
      headers: authHeaders(),
      payload,
    });
    expect(second.statusCode).toBe(201);
    const secondSummary = second.json().data;
    expect(secondSummary.productsCreated).toBe(0);
    expect(secondSummary.batchesToppedUp).toBe(2);
    expect(secondSummary.failed).toBe(0);
  });

  it('rejects invalid import payloads', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/products/import',
      headers: authHeaders(),
      payload: [
        {
          name: 'Bad Med',
          batchNumber: 'X1',
          expiryDate: 'not-a-date',
          mrp: 10,
          saleRate: 5,
          quantity: 1,
        },
      ],
    });
    expect(res.statusCode).toBe(400);
  });
});
