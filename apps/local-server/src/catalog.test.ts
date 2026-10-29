import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from './app.js';

const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('catalog vertical slice', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let tempDir: string;
  let accessToken: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'pos-catalog-test-'));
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

  it('creates category → product with barcode → batch → search by barcode', async () => {
    const categoryRes = await app.inject({
      method: 'POST',
      url: '/v1/categories',
      headers: authHeaders(),
      payload: { name: 'Medicines' },
    });
    expect(categoryRes.statusCode).toBe(201);

    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: authHeaders(),
      payload: {
        name: 'Paracetamol 500mg',
        sellingPricePaise: 2500,
        barcodes: ['8901234567890'],
        isPharmacy: true,
        medicine: {
          genericName: 'Paracetamol',
          manufacturer: 'ABC Pharma',
          prescriptionRequired: false,
          drugSchedule: 'H',
        },
      },
    });
    expect(productRes.statusCode).toBe(201);
    const product = productRes.json().data;
    expect(product.sellingPricePaise).toBe(2500);
    expect(product.barcodes).toContain('8901234567890');
    expect(product.medicine.drugSchedule).toBe('H');

    const batchRes = await app.inject({
      method: 'POST',
      url: `/v1/products/${product.id}/batches`,
      headers: authHeaders(),
      payload: {
        batchNumber: 'BATCH-A',
        expiryDate: '2027-12-31',
        purchasePricePaise: 1500,
        sellingPricePaise: 2500,
        mrpPaise: 3000,
        quantity: 100,
      },
    });
    expect(batchRes.statusCode).toBe(201);
    expect(batchRes.json().data.quantity).toBe(100);
    expect(batchRes.json().data.mrpPaise).toBe(3000);

    const searchRes = await app.inject({
      method: 'GET',
      url: '/v1/products/search?barcode=8901234567890',
      headers: authHeaders(),
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().data).toHaveLength(1);
    expect(searchRes.json().data[0].id).toBe(product.id);
    expect(searchRes.json().data[0].availableQuantity).toBe(100);
  });

  it('rejects batch with past expiry date', async () => {
    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: authHeaders(),
      payload: {
        name: 'Test Med',
        sellingPricePaise: 1000,
        isPharmacy: true,
      },
    });
    const productId = productRes.json().data.id;

    const batchRes = await app.inject({
      method: 'POST',
      url: `/v1/products/${productId}/batches`,
      headers: authHeaders(),
      payload: {
        batchNumber: 'EXPIRED',
        expiryDate: '2020-01-01',
        purchasePricePaise: 500,
        sellingPricePaise: 1000,
        mrpPaise: 1200,
        quantity: 10,
      },
    });
    expect(batchRes.statusCode).toBe(400);
  });

  it('stores a selling price above MRP unchanged', async () => {
    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: authHeaders(),
      payload: {
        name: 'Over MRP Med',
        sellingPricePaise: 1000,
        isPharmacy: true,
      },
    });
    const productId = productRes.json().data.id;

    const batchRes = await app.inject({
      method: 'POST',
      url: `/v1/products/${productId}/batches`,
      headers: authHeaders(),
      payload: {
        batchNumber: 'OVER-MRP',
        expiryDate: '2027-12-31',
        purchasePricePaise: 500,
        sellingPricePaise: 1500,
        mrpPaise: 1000,
        quantity: 10,
      },
    });
    expect(batchRes.statusCode).toBe(201);
    expect(batchRes.json().data.sellingPricePaise).toBe(1500);
    expect(batchRes.json().data.mrpPaise).toBe(1000);
  });

  it('round-trips each drug schedule value', async () => {
    for (const drugSchedule of ['NONE', 'H', 'H1', 'X'] as const) {
      const productRes = await app.inject({
        method: 'POST',
        url: '/v1/products',
        headers: authHeaders(),
        payload: {
          name: `Schedule ${drugSchedule} Med`,
          sellingPricePaise: 1000,
          isPharmacy: true,
          medicine: { drugSchedule },
        },
      });
      expect(productRes.statusCode).toBe(201);
      expect(productRes.json().data.medicine.drugSchedule).toBe(drugSchedule);
    }
  });

  it('rejects float paise at API boundary', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: authHeaders(),
      payload: {
        name: 'Bad Price Product',
        sellingPricePaise: 25.5,
      },
    });
    expect(res.statusCode).toBe(400);
  });
});
