import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { buildApp } from './app.js';
import { PurchasesRepository } from './infrastructure/database/repositories/purchases.repository.js';
import type { ConfirmItemInput, InsertInvoiceInput, InsertInvoiceItemInput } from './application/purchases.types.js';

/**
 * Batch integrity Phase 1 against a real MySQL database (docs/domain/batch-integrity.md §2.1):
 * the expiry check and the price-preserving top-up run inside purchase Confirm's transaction.
 * DB-backed — skipped without DB_*; run on a scratch database (pos_test), never pos_hospital.
 */
const dbConfigured = Boolean(process.env.DB_USER && process.env.DB_PASSWORD && process.env.DB_NAME);

describe.skipIf(!dbConfigured)('purchase confirm — batch integrity', () => {
  let built: Awaited<ReturnType<typeof buildApp>>;
  let repo: PurchasesRepository;
  let userId: string;
  const shopId = 'default';
  const batchNo = `BI-${randomUUID().slice(0, 8)}`;
  const productName = `Batch Integrity Test ${batchNo}`;
  let productId: string;

  beforeAll(async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'test-jwt-secret-min-16-chars';
    process.env.SEED_ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? 'admin123';
    built = await buildApp();
    await built.app.ready();
    repo = new PurchasesRepository(built.db.db, built.db.pool);
    const admin = await built.db.db.get<{ id: string }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
    userId = admin?.id ?? 'test-user';
  });

  afterAll(async () => {
    await built.app.close();
  });

  /** One-line invoice: inserts the invoice + item rows and confirms them in one transaction. */
  async function importLine(line: {
    matchStatus: 'NEW' | 'MATCHED';
    productId: string | null;
    batch: string;
    expDate: string;
    sellingPricePaise: number;
    strips: number;
  }) {
    const invoiceId = randomUUID();
    const itemId = randomUUID();
    const now = new Date().toISOString();
    const amountPaise = 1000 * line.strips;
    const invoice: InsertInvoiceInput = {
      id: invoiceId,
      shopId,
      billNo: `BILL-${invoiceId.slice(0, 8)}`,
      billDate: '2026-11-05',
      supplierName: 'Batch Test Supplier',
      supplierGst: '',
      buyerGst: '',
      fileName: 'test.csv',
      filePath: '',
      status: 'REVIEW',
      totalItems: 1,
      subtotalPaise: amountPaise,
      cgstPaise: 0,
      sgstPaise: 0,
      grandTotalPaise: amountPaise,
      billDiscountPaise: 0,
      netAmountPaise: amountPaise,
      validationWarnings: [],
      createdAt: now,
      createdBy: userId,
    };
    const item: InsertInvoiceItemInput = {
      id: itemId,
      invoiceId,
      sNo: 1,
      hsnCode: '30049099',
      productName,
      batchNo: line.batch,
      expDate: line.expDate,
      mrpPaise: 5000,
      saleRatePaise: line.sellingPricePaise,
      purchaseCostPaise: 1000,
      quantity: line.strips,
      amountPaise,
      taxablePaise: amountPaise,
      cgstPercent: 0,
      cgstPaise: 0,
      sgstPercent: 0,
      sgstPaise: 0,
      igstPercent: 0,
      igstPaise: 0,
      sourceCells: null,
      totalPaise: amountPaise,
      productId: line.productId,
      matchStatus: line.matchStatus,
      parseStatus: 'OK',
      freeQty: null,
      scheme: null,
      schemePercent: null,
      discountPercent: null,
      barcodeValue: null,
      isManual: false,
    };
    const confirmItem: ConfirmItemInput = {
      id: itemId,
      sNo: 1,
      productId: line.productId,
      matchStatus: line.matchStatus,
      productName,
      hsnCode: '30049099',
      batchNo: line.batch,
      expDate: line.expDate,
      mrpPaise: 5000,
      purchaseCostPaise: 1000,
      sellingPricePaise: line.sellingPricePaise,
      unitSellingPricePaise: null,
      quantity: line.strips,
      purchaseUnit: 'STRIP',
      packSize: 10,
      baseUnit: 'TABLET',
      amountPaise,
      cgstPercent: 0,
      sgstPercent: 0,
      igstPercent: 0,
      barcodeValue: null,
    };
    return repo.insertAndConfirm(invoice, [item], [], userId, now, [confirmItem]);
  }

  async function batchRow(batch: string) {
    return built.db.db.get<{ quantity: number; selling_price_paise: number; expiry_date: string }>(
      `SELECT quantity, selling_price_paise, expiry_date FROM product_batches
       WHERE shop_id = ? AND product_id = ? AND batch_number = ?`,
      shopId,
      productId,
      batch,
    );
  }

  it('creates the batch on first import', async () => {
    const summary = await importLine({
      matchStatus: 'NEW',
      productId: null,
      batch: batchNo,
      expDate: '2027-12-31',
      sellingPricePaise: 2000,
      strips: 2,
    });
    expect(summary.batchesCreated).toBe(1);
    const product = await built.db.db.get<{ id: string }>(
      `SELECT id FROM products WHERE shop_id = ? AND name = ?`,
      shopId,
      productName,
    );
    productId = product!.id;
    expect(Number((await batchRow(batchNo))!.quantity)).toBe(20);
  });

  it('same batch + same expiry adds stock and keeps the batch price (BI-1)', async () => {
    const summary = await importLine({
      matchStatus: 'MATCHED',
      productId,
      batch: batchNo,
      expDate: '2027-12-31',
      sellingPricePaise: 9999,
      strips: 3,
    });
    expect(summary.batchesUpdated).toBe(1);
    const row = await batchRow(batchNo);
    expect(Number(row!.quantity)).toBe(50);
    expect(Number(row!.selling_price_paise)).toBe(2000);
  });

  it('same batch + different expiry is refused and nothing is written', async () => {
    const invoicesBefore = await built.db.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM purchase_invoices WHERE shop_id = ?`,
      shopId,
    );
    await expect(
      importLine({
        matchStatus: 'MATCHED',
        productId,
        batch: batchNo,
        expDate: '2028-06-30',
        sellingPricePaise: 2000,
        strips: 1,
      }),
    ).rejects.toThrow(/already in stock with expiry 2027-12-31/);
    const row = await batchRow(batchNo);
    expect(Number(row!.quantity)).toBe(50);
    expect(String(row!.expiry_date)).toBe('2027-12-31');
    const invoicesAfter = await built.db.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM purchase_invoices WHERE shop_id = ?`,
      shopId,
    );
    expect(Number(invoicesAfter!.n)).toBe(Number(invoicesBefore!.n));
  });

  it('same product + a new batch number creates a separate batch', async () => {
    const otherBatch = `${batchNo}-B`;
    const summary = await importLine({
      matchStatus: 'MATCHED',
      productId,
      batch: otherBatch,
      expDate: '2028-06-30',
      sellingPricePaise: 2100,
      strips: 1,
    });
    expect(summary.batchesCreated).toBe(1);
    expect(Number((await batchRow(otherBatch))!.quantity)).toBe(10);
    expect(Number((await batchRow(batchNo))!.quantity)).toBe(50);
  });
});
