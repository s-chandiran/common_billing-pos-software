import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createConnection } from 'mysql2/promise';
import type { Product } from '@retail-pos/domain-core';
import { buildApp } from './app.js';
import { groupReorderItems, reorderIssue } from './application/sale-reorder.service.js';

/** Reorder / repeat purchase (docs/domain/sale-reorder.md). The pure rules always run; the API
 *  cases are DB-backed and skip without DB_*. Run serially against a scratch database. */

describe('groupReorderItems', () => {
  it('groups FEFO-split rows by product and subtracts returns (RO-2)', () => {
    const lines = groupReorderItems([
      { productId: 'a', productName: 'A', quantity: 6, returnedQuantity: 0 },
      { productId: 'b', productName: 'B', quantity: 2, returnedQuantity: 2 },
      { productId: 'a', productName: 'A', quantity: 4, returnedQuantity: 3 },
    ]);
    expect(lines).toEqual([
      { productId: 'a', productName: 'A', previousQuantity: 10, suggestedQuantity: 7 },
      { productId: 'b', productName: 'B', previousQuantity: 2, suggestedQuantity: 0 },
    ]);
  });
});

describe('reorderIssue', () => {
  const product = (over: Partial<Product>) => ({ isActive: true, availableQuantity: 10, ...over }) as Product;

  it('flags missing and inactive products', () => {
    expect(reorderIssue(null, 1)).toBe('INACTIVE');
    expect(reorderIssue(product({ isActive: false }), 1)).toBe('INACTIVE');
  });

  it('flags no sellable stock and short stock', () => {
    expect(reorderIssue(product({ availableQuantity: 0 }), 1)).toBe('OUT_OF_STOCK');
    expect(reorderIssue(product({ availableQuantity: 3 }), 5)).toBe('PARTIAL_STOCK');
    expect(reorderIssue(product({ availableQuantity: 5 }), 5)).toBeNull();
  });
});

const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('reorder via GET /v1/sales/:id/reorder-preview and POST /v1/sales', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let accessToken: string;
  let terminalKey: string;
  let productId: string;
  const price = 1000;

  const headers = () => ({ authorization: `Bearer ${accessToken}`, 'x-terminal-key': terminalKey });

  async function sql<T = unknown>(query: string, params: unknown[]): Promise<T[]> {
    const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME } = process.env;
    const connection = await createConnection({
      host: DB_HOST ?? '127.0.0.1',
      port: Number(DB_PORT ?? 3306),
      user: DB_USER,
      password: DB_PASSWORD,
      database: DB_NAME,
    });
    try {
      const [rows] = await connection.query(query, params);
      return rows as T[];
    } finally {
      await connection.end();
    }
  }

  async function newProduct(stock: number) {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/products',
      headers: headers(),
      payload: { name: `Reorder Test ${randomUUID().slice(0, 8)}`, sellingPricePaise: price, gstRatePercent: 0 },
    });
    const id = res.json().data.id as string;
    if (stock > 0) {
      await app.inject({
        method: 'POST',
        url: '/v1/inventory/opening-stock',
        headers: headers(),
        payload: { productId: id, quantity: stock },
      });
    }
    return id;
  }

  async function sell(items: Array<{ productId: string; quantity: number; unit?: number }>, extra: Record<string, unknown> = {}, clientTransactionId = randomUUID()) {
    const total = items.reduce((sum, i) => sum + (i.unit ?? price) * i.quantity, 0);
    return app.inject({
      method: 'POST',
      url: '/v1/sales',
      headers: headers(),
      payload: {
        clientTransactionId,
        items: items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
        payments: [{ method: 'CASH', amountPaise: total }],
        ...extra,
      },
    });
  }

  const preview = (saleId: string) =>
    app.inject({ method: 'GET', url: `/v1/sales/${saleId}/reorder-preview`, headers: headers() });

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
    accessToken = login.json().data.accessToken;

    const reg = await app.inject({
      method: 'POST',
      url: '/v1/terminals/register',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: {},
    });
    terminalKey = reg.json().data.deviceKey;
    productId = await newProduct(200);
  });

  afterAll(async () => {
    await app.close();
  });

  it('exposes productId on bill detail lines', async () => {
    const sale = (await sell([{ productId, quantity: 1 }])).json().data;
    const detail = (await app.inject({ method: 'GET', url: `/v1/sales/${sale.id}`, headers: headers() })).json().data;
    expect(detail.items[0].productId).toBe(productId);
  });

  it('previews current price and stock, subtracting returned quantity', async () => {
    const sale = (await sell([{ productId, quantity: 3 }])).json().data;
    const detail = (await app.inject({ method: 'GET', url: `/v1/sales/${sale.id}`, headers: headers() })).json().data;
    const ret = await app.inject({
      method: 'POST',
      url: `/v1/sales/${sale.id}/returns`,
      headers: headers(),
      payload: { clientTransactionId: randomUUID(), items: [{ saleItemId: detail.items[0].saleItemId, quantity: 1 }] },
    });
    expect(ret.statusCode).toBe(201);

    const res = await preview(sale.id);
    expect(res.statusCode).toBe(200);
    const data = res.json().data;
    expect(data.source.invoiceNumber).toBe(sale.invoiceNumber);
    expect(data.lines).toHaveLength(1);
    expect(data.lines[0]).toMatchObject({ productId, previousQuantity: 3, suggestedQuantity: 2, issue: null });
    expect(data.lines[0].product.id).toBe(productId);
  });

  it('uses the current selling price, not the source bill price (AT-11)', async () => {
    const pid = await newProduct(20);
    const sale = (await sell([{ productId: pid, quantity: 1 }])).json().data;
    await sql('UPDATE products SET selling_price_paise = ? WHERE id = ?', [1500, pid]);

    const line = (await preview(sale.id)).json().data.lines[0];
    expect(line.product.sellingPricePaise).toBe(1500);

    const reorder = await sell([{ productId: pid, quantity: 1, unit: 1500 }], { reorderSourceSaleId: sale.id });
    expect(reorder.statusCode).toBe(201);
    expect(reorder.json().data.totalPaise).toBe(1500);
  });

  it('flags inactive and out-of-stock products', async () => {
    const inactive = await newProduct(5);
    const drained = await newProduct(1);
    const sale = (await sell([{ productId: inactive, quantity: 1 }, { productId: drained, quantity: 1 }])).json().data;
    await sql('UPDATE products SET is_active = 0 WHERE id = ?', [inactive]);

    const lines = (await preview(sale.id)).json().data.lines as Array<{ productId: string; issue: string | null }>;
    expect(lines.find((l) => l.productId === inactive)?.issue).toBe('INACTIVE');
    expect(lines.find((l) => l.productId === drained)?.issue).toBe('OUT_OF_STOCK');
  });

  it('charges a new invoice, writes the audit link and leaves the source untouched', async () => {
    const source = (await sell([{ productId, quantity: 2 }])).json().data;
    const clientTransactionId = randomUUID();

    const first = await sell([{ productId, quantity: 2 }], { reorderSourceSaleId: source.id }, clientTransactionId);
    expect(first.statusCode).toBe(201);
    const reorder = first.json().data;
    expect(reorder.invoiceNumber).not.toBe(source.invoiceNumber);
    expect(reorder.parentSaleId).toBeNull();

    // Idempotent retry: same result, no second sale, no second audit row.
    const retry = await sell([{ productId, quantity: 2 }], { reorderSourceSaleId: source.id }, clientTransactionId);
    expect(retry.json().data.id).toBe(reorder.id);

    const audits = await sql<{ metadata_json: string | object }>(
      "SELECT metadata_json FROM audit_logs WHERE action = 'SALE_REORDER_CREATED' AND entity_id = ?",
      [reorder.id],
    );
    expect(audits).toHaveLength(1);
    const meta = typeof audits[0]!.metadata_json === 'string' ? JSON.parse(audits[0]!.metadata_json) : audits[0]!.metadata_json;
    expect(meta).toMatchObject({ sourceSaleId: source.id, sourceInvoiceNumber: source.invoiceNumber });

    const sourceDetail = (await app.inject({ method: 'GET', url: `/v1/sales/${source.id}`, headers: headers() })).json().data;
    expect(sourceDetail.status).toBe('COMPLETED');
    expect(sourceDetail.totalPaise).toBe(price * 2);
    expect(sourceDetail.items[0].quantity).toBe(2);
  });

  it('allows a voided bill as a reorder source (RO-3)', async () => {
    const source = (await sell([{ productId, quantity: 1 }])).json().data;
    const voided = await app.inject({
      method: 'POST',
      url: `/v1/sales/${source.id}/void`,
      headers: headers(),
      payload: { clientTransactionId: randomUUID(), reason: 'test' },
    });
    expect(voided.statusCode).toBe(201);
    expect((await preview(source.id)).statusCode).toBe(200);
    expect((await sell([{ productId, quantity: 1 }], { reorderSourceSaleId: source.id })).statusCode).toBe(201);
  });

  it('404s an unknown source on preview and on charge', async () => {
    expect((await preview(randomUUID())).statusCode).toBe(404);
    expect((await sell([{ productId, quantity: 1 }], { reorderSourceSaleId: randomUUID() })).statusCode).toBe(404);
  });

  it('finds bills by patient phone and treats % literally', async () => {
    const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    const sale = (await sell([{ productId, quantity: 1 }], { patientName: 'Reorder Phone', patientPhone: phone })).json().data;

    const byPhone = await app.inject({ method: 'GET', url: `/v1/sales?q=${phone}`, headers: headers() });
    expect(byPhone.json().data.items.map((r: { id: string }) => r.id)).toContain(sale.id);

    const wildcard = await app.inject({ method: 'GET', url: `/v1/sales?q=${encodeURIComponent('%')}`, headers: headers() });
    expect(wildcard.json().data.total).toBe(0);
  });
});
