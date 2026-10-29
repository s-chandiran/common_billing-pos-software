import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from './app.js';

/** DB-backed: sale return/void correctness — accumulation across duplicate lines in one
 *  request, exact-remainder refund proration across several partial returns, the
 *  void-after-return guard, and idempotent retry. Mirrors the conventions in sales.test.ts. */
const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('sale return and void', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let tempDir: string;
  let accessToken: string;
  let terminalKey: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'pos-sales-return-test-'));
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

  /** Creates a retail (non-pharmacy — the return/void logic under test doesn't depend on
   *  pricing model) product with a non-round GST rate and opening stock, then sells a
   *  quantity with a small per-line discount — both chosen so the line's lineTotalPaise does
   *  NOT divide evenly by quantity, which is exactly the case the old `Math.round` proration
   *  got wrong. Returns the sold saleItemId and the item's original (pre-return) money fields
   *  to assert against. */
  async function createNonDivisibleSale() {
    const productRes = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: authHeaders(),
      payload: {
        name: `Return Test ${crypto.randomUUID().slice(0, 8)}`,
        sellingPricePaise: 333,
        gstRatePercent: 18,
      },
    });
    const productId = productRes.json().data.id;

    await app.inject({
      method: 'POST',
      url: '/v1/inventory/opening-stock',
      headers: authHeaders(),
      payload: { productId, quantity: 50 },
    });

    const saleRes = await app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: authHeaders(),
      payload: {
        clientTransactionId: crypto.randomUUID(),
        // quantity 7, discounted by 3 paise so the line total isn't a clean multiple of 7.
        items: [{ productId, quantity: 7, discountPaise: 3 }],
        payments: [{ method: 'CASH', amountPaise: 7 * 333 - 3 }],
      },
    });
    expect(saleRes.statusCode).toBe(201);
    const sale = saleRes.json().data;
    const item = sale.items[0];
    expect(item.quantity).toBe(7);
    // Confirms the fixture actually exercises the bug: a clean multiple would prove nothing.
    expect(item.lineTotalPaise % 7).not.toBe(0);

    return { productId, saleId: sale.id, saleItemId: item.id, original: item };
  }

  it('prorates refund exactly to the paisa across three partial returns, and flips to CANCELLED on completion', async () => {
    const { saleId, saleItemId, original } = await createNonDivisibleSale();

    const chunks = [2, 2, 3]; // sums to the full quantity of 7
    const refunded = { lineTotalPaise: 0, cgstPaise: 0, sgstPaise: 0, mrpPaise: 0 };

    for (const [index, qty] of chunks.entries()) {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/sales/${saleId}/returns`,
        headers: authHeaders(),
        payload: {
          clientTransactionId: crypto.randomUUID(),
          items: [{ saleItemId, quantity: qty }],
          reason: 'test partial return',
        },
      });
      expect(res.statusCode).toBe(201);
      const line = res.json().data.items[0];
      refunded.lineTotalPaise += line.lineTotalPaise;
      refunded.cgstPaise += line.cgstPaise;
      refunded.sgstPaise += line.sgstPaise;
      refunded.mrpPaise += line.mrpPaise;

      const detail = await app.inject({
        method: 'GET',
        url: `/v1/sales/${saleId}`,
        headers: authHeaders(),
      });
      const detailItem = detail.json().data.items.find((i: { saleItemId: string }) => i.saleItemId === saleItemId);
      const isLastChunk = index === chunks.length - 1;
      expect(detailItem.returnedQuantity).toBe(chunks.slice(0, index + 1).reduce((a, b) => a + b, 0));
      expect(detail.json().data.status).toBe(isLastChunk ? 'CANCELLED' : 'COMPLETED');
      expect(detail.json().data.hasReturns).toBe(true);
    }

    // The whole point: three independently-prorated chunks must sum back to the original
    // line's amounts exactly — no paisa lost or gained to rounding.
    expect(refunded.lineTotalPaise).toBe(original.lineTotalPaise);
    expect(refunded.cgstPaise).toBe(original.cgstPaise);
    expect(refunded.sgstPaise).toBe(original.sgstPaise);
    expect(refunded.mrpPaise).toBe(original.mrpPaise);
  });

  it('rejects a request that returns the same line twice summing past remaining, and leaves nothing changed', async () => {
    const { saleId, saleItemId } = await createNonDivisibleSale(); // quantity 7

    const res = await app.inject({
      method: 'POST',
      url: `/v1/sales/${saleId}/returns`,
      headers: authHeaders(),
      payload: {
        clientTransactionId: crypto.randomUUID(),
        // Neither line alone (4) exceeds remaining (7), but together (8) they do.
        items: [
          { saleItemId, quantity: 4 },
          { saleItemId, quantity: 4 },
        ],
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');

    const detail = await app.inject({ method: 'GET', url: `/v1/sales/${saleId}`, headers: authHeaders() });
    const detailItem = detail.json().data.items.find((i: { saleItemId: string }) => i.saleItemId === saleItemId);
    expect(detailItem.returnedQuantity).toBe(0);
    expect(detail.json().data.status).toBe('COMPLETED');
  });

  it('rejects a plain over-return and leaves nothing changed', async () => {
    const { saleId, saleItemId } = await createNonDivisibleSale(); // quantity 7

    const res = await app.inject({
      method: 'POST',
      url: `/v1/sales/${saleId}/returns`,
      headers: authHeaders(),
      payload: {
        clientTransactionId: crypto.randomUUID(),
        items: [{ saleItemId, quantity: 8 }],
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');

    const detail = await app.inject({ method: 'GET', url: `/v1/sales/${saleId}`, headers: authHeaders() });
    const detailItem = detail.json().data.items.find((i: { saleItemId: string }) => i.saleItemId === saleItemId);
    expect(detailItem.returnedQuantity).toBe(0);
  });

  it('blocks void once any return exists on the sale', async () => {
    const { saleId, saleItemId, productId } = await createNonDivisibleSale(); // quantity 7

    const returnRes = await app.inject({
      method: 'POST',
      url: `/v1/sales/${saleId}/returns`,
      headers: authHeaders(),
      payload: {
        clientTransactionId: crypto.randomUUID(),
        items: [{ saleItemId, quantity: 2 }],
      },
    });
    expect(returnRes.statusCode).toBe(201);

    const stockBefore = await app.inject({ method: 'GET', url: '/v1/inventory/stock', headers: authHeaders() });
    const beforeQty = stockBefore
      .json()
      .data.find((s: { productId: string }) => s.productId === productId).quantity;

    const voidRes = await app.inject({
      method: 'POST',
      url: `/v1/sales/${saleId}/void`,
      headers: authHeaders(),
      payload: { clientTransactionId: crypto.randomUUID() },
    });

    expect(voidRes.statusCode).toBe(409);
    expect(voidRes.json().error.message).toMatch(/already has a return/i);

    // Confirms it's refused outright, not partially applied: stock unchanged, sale still COMPLETED.
    const stockAfter = await app.inject({ method: 'GET', url: '/v1/inventory/stock', headers: authHeaders() });
    const afterQty = stockAfter
      .json()
      .data.find((s: { productId: string }) => s.productId === productId).quantity;
    expect(afterQty).toBe(beforeQty);

    const detail = await app.inject({ method: 'GET', url: `/v1/sales/${saleId}`, headers: authHeaders() });
    expect(detail.json().data.status).toBe('COMPLETED');
  });

  it('fully reverses stock and status when voiding an untouched COMPLETED sale', async () => {
    const { saleId, productId } = await createNonDivisibleSale(); // quantity 7

    const stockBefore = await app.inject({ method: 'GET', url: '/v1/inventory/stock', headers: authHeaders() });
    const beforeQty = stockBefore
      .json()
      .data.find((s: { productId: string }) => s.productId === productId).quantity;

    const voidRes = await app.inject({
      method: 'POST',
      url: `/v1/sales/${saleId}/void`,
      headers: authHeaders(),
      payload: { clientTransactionId: crypto.randomUUID(), reason: 'test void' },
    });
    expect(voidRes.statusCode).toBe(201);

    const stockAfter = await app.inject({ method: 'GET', url: '/v1/inventory/stock', headers: authHeaders() });
    const afterQty = stockAfter
      .json()
      .data.find((s: { productId: string }) => s.productId === productId).quantity;
    expect(afterQty).toBe(beforeQty + 7);

    const detail = await app.inject({ method: 'GET', url: `/v1/sales/${saleId}`, headers: authHeaders() });
    expect(detail.json().data.status).toBe('VOID');
  });

  it('returns the cached result on an idempotent return retry, creating no second return', async () => {
    const { saleId, saleItemId } = await createNonDivisibleSale(); // quantity 7
    const clientTransactionId = crypto.randomUUID();
    const payload = {
      clientTransactionId,
      items: [{ saleItemId, quantity: 3 }],
    };

    const first = await app.inject({
      method: 'POST',
      url: `/v1/sales/${saleId}/returns`,
      headers: authHeaders(),
      payload,
    });
    const second = await app.inject({
      method: 'POST',
      url: `/v1/sales/${saleId}/returns`,
      headers: authHeaders(),
      payload,
    });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.json().data.id).toBe(first.json().data.id);

    const detail = await app.inject({ method: 'GET', url: `/v1/sales/${saleId}`, headers: authHeaders() });
    const detailItem = detail.json().data.items.find((i: { saleItemId: string }) => i.saleItemId === saleItemId);
    // Retried, not duplicated: only the first return's 3 units are reflected, not 6.
    expect(detailItem.returnedQuantity).toBe(3);
  });
});
