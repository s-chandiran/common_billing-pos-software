import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'mysql2/promise';
import { buildApp } from './app.js';
import { assertWriteOffAllowed, isExpiredOn } from './application/stock-write-off.service.js';

// docs/domain/batch-integrity.md section 10.1 — pure rule checks (always run).
describe('write-off rules', () => {
  const batch = { quantity: 10, expiryDate: '2026-01-31' };

  it('compares the expiry date with the shop-local day', () => {
    expect(isExpiredOn('2026-01-31', '2026-02-01')).toBe(true);
    expect(isExpiredOn('2026-01-31', '2026-01-31')).toBe(false);
    expect(isExpiredOn(null, '2026-01-31')).toBe(false);
  });

  it('allows EXPIRED only after the expiry date', () => {
    expect(() => assertWriteOffAllowed({ quantity: 1, reasonCode: 'EXPIRED' }, batch, '2026-02-01')).not.toThrow();
    expect(() => assertWriteOffAllowed({ quantity: 1, reasonCode: 'EXPIRED' }, batch, '2026-01-31')).toThrow(
      /has not expired/,
    );
  });

  it('allows damage reasons on a batch that has not expired', () => {
    expect(() => assertWriteOffAllowed({ quantity: 2, reasonCode: 'BROKEN' }, batch, '2025-01-01')).not.toThrow();
    expect(() => assertWriteOffAllowed({ quantity: 2, reasonCode: 'LEAKED' }, batch, '2025-01-01')).not.toThrow();
  });

  it('requires a note for OTHER', () => {
    expect(() => assertWriteOffAllowed({ quantity: 1, reasonCode: 'OTHER', notes: '  ' }, batch, '2025-01-01')).toThrow(
      /note is required/,
    );
    expect(() =>
      assertWriteOffAllowed({ quantity: 1, reasonCode: 'OTHER', notes: 'water damage' }, batch, '2025-01-01'),
    ).not.toThrow();
  });

  it('refuses zero, fractional or more than the batch holds', () => {
    expect(() => assertWriteOffAllowed({ quantity: 0, reasonCode: 'BROKEN' }, batch, '2025-01-01')).toThrow();
    expect(() => assertWriteOffAllowed({ quantity: 1.5, reasonCode: 'BROKEN' }, batch, '2025-01-01')).toThrow();
    expect(() => assertWriteOffAllowed({ quantity: 11, reasonCode: 'BROKEN' }, batch, '2025-01-01')).toThrow(
      /only 10 left/,
    );
  });
});

const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

// DB-backed: run on a scratch database (pos_test), never pos_hospital.
describe.skipIf(!dbConfigured)('stock write-off', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let token: string;
  let productId: string;
  let expiredBatchId: string;
  let liveBatchId: string;
  const tag = randomUUID().slice(0, 8);

  const headers = () => ({ authorization: `Bearer ${token}` });
  const writeOff = (batchId: string, payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: `/v1/inventory/batches/${batchId}/write-off`,
      headers: headers(),
      payload,
    });
  const batchQty = async (batchId: string) => {
    const res = await app.inject({ method: 'GET', url: `/v1/products/${productId}/batches`, headers: headers() });
    return (res.json().data as { id: string; quantity: number }[]).find((b) => b.id === batchId)!.quantity;
  };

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
    token = login.json().data.accessToken;

    const product = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: headers(),
      payload: { name: `Write-off Test ${tag}`, sellingPricePaise: 500, isPharmacy: true },
    });
    productId = product.json().data.id;

    const mk = async (batchNumber: string, expiryDate: string) => {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/products/${productId}/batches`,
        headers: headers(),
        payload: {
          batchNumber,
          expiryDate,
          purchasePricePaise: 300,
          sellingPricePaise: 500,
          mrpPaise: 500,
          quantity: 10,
        },
      });
      return res.json().data.id as string;
    };
    // POST /v1/products/:id/batches refuses a past expiry date (catalog.test.ts "rejects batch
    // with past expiry date"), so an already-expired batch for this test is created with a valid
    // future date via the API, then backdated directly in the DB — the write-off service only
    // ever reads expiry_date, never re-validates it through that schema.
    expiredBatchId = await mk(`WO-OLD-${tag}`, '2099-01-31');
    liveBatchId = await mk(`WO-NEW-${tag}`, '2099-12-31');

    const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME } = process.env;
    const connection = await createConnection({
      host: DB_HOST ?? '127.0.0.1',
      port: Number(DB_PORT ?? 3306),
      user: DB_USER,
      password: DB_PASSWORD,
      database: DB_NAME,
    });
    try {
      await connection.query('UPDATE product_batches SET expiry_date = ? WHERE id = ?', [
        '2020-01-31',
        expiredBatchId,
      ]);
    } finally {
      await connection.end();
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('requires a login', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/v1/inventory/batches/${liveBatchId}/write-off`,
      payload: { quantity: 1, reasonCode: 'BROKEN', clientRequestId: randomUUID() },
    });
    expect(res.statusCode).toBe(401);
  });

  it('refuses EXPIRED on a batch that has not expired, and writes nothing', async () => {
    const res = await writeOff(liveBatchId, { quantity: 1, reasonCode: 'EXPIRED', clientRequestId: randomUUID() });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.body).toMatch(/has not expired/);
    expect(await batchQty(liveBatchId)).toBe(10);
  });

  it('refuses OTHER without a note', async () => {
    const res = await writeOff(liveBatchId, { quantity: 1, reasonCode: 'OTHER', clientRequestId: randomUUID() });
    expect(res.statusCode).toBe(400);
    expect(await batchQty(liveBatchId)).toBe(10);
  });

  it('refuses more than the batch holds', async () => {
    const res = await writeOff(expiredBatchId, { quantity: 11, reasonCode: 'EXPIRED', clientRequestId: randomUUID() });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.body).toMatch(/only 10 left/);
    expect(await batchQty(expiredBatchId)).toBe(10);
  });

  it('writes off an expired batch once, even when the request is repeated', async () => {
    const clientRequestId = randomUUID();
    const first = await writeOff(expiredBatchId, { quantity: 4, reasonCode: 'EXPIRED', clientRequestId });
    expect(first.statusCode).toBe(201);
    expect(first.json().data.quantity).toBe(4);
    expect(await batchQty(expiredBatchId)).toBe(6);

    const repeat = await writeOff(expiredBatchId, { quantity: 4, reasonCode: 'EXPIRED', clientRequestId });
    expect(repeat.statusCode).toBe(200);
    expect(repeat.json().data.id).toBe(first.json().data.id);
    expect(await batchQty(expiredBatchId)).toBe(6);
  });

  it('writes off damaged stock from a live batch as a DAMAGE movement', async () => {
    const res = await writeOff(liveBatchId, {
      quantity: 3,
      reasonCode: 'BROKEN',
      notes: 'dropped',
      clientRequestId: randomUUID(),
    });
    expect(res.statusCode).toBe(201);
    expect(await batchQty(liveBatchId)).toBe(7);

    const movements = await app.inject({
      method: 'GET',
      url: `/v1/inventory/products/${productId}/movements`,
      headers: headers(),
    });
    const types = (movements.json().data as { movementType: string; quantityChange: number }[])
      .filter((m) => m.quantityChange < 0)
      .map((m) => m.movementType);
    expect(types).toContain('EXPIRED');
    expect(types).toContain('DAMAGE');
  });

  it('keeps the balance in step with the ledger and lists the write-offs', async () => {
    const reconcile = await app.inject({
      method: 'GET',
      url: `/v1/inventory/products/${productId}/reconcile`,
      headers: headers(),
    });
    expect(reconcile.json().data.matches).toBe(true);
    expect(reconcile.json().data.balance).toBe(13);

    const list = await app.inject({
      method: 'GET',
      url: `/v1/inventory/write-offs?productId=${productId}`,
      headers: headers(),
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().meta.total).toBe(2);
  });

  it('answers 404 for a batch that does not exist', async () => {
    const res = await writeOff(randomUUID(), { quantity: 1, reasonCode: 'BROKEN', clientRequestId: randomUUID() });
    expect(res.statusCode).toBe(404);
  });
});
