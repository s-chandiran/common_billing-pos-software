import { generateEan13, generateSku } from '@retail-pos/shared-utils';
import { isDuplicateKeyError, runInTransaction, type DbClient } from '../connection.js';
import { recordStockMovement } from '../stock-movement.js';
import { writeAuditLog } from '../audit-log.js';
import type mysql from 'mysql2/promise';
import type {
  ConfirmItemInput,
  ConfirmSummary,
  InsertInvoiceInput,
  InsertInvoiceItemInput,
  ItemPatch,
  ProductNameRow,
  PurchaseInvoiceItemRecord,
  PurchaseInvoiceRecord,
  PurchaseInvoiceStatus,
  PurchaseMatchStatus,
  PurchaseParseStatus,
} from '../../../application/purchases.types.js';

type InvoiceRow = {
  id: string;
  shop_id: string;
  bill_no: string;
  bill_date: string;
  supplier_name: string;
  supplier_gst: string | null;
  buyer_gst: string | null;
  file_name: string;
  file_path: string;
  status: PurchaseInvoiceStatus;
  total_items: number;
  subtotal_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  grand_total_paise: number;
  bill_discount_paise: number;
  net_amount_paise: number;
  validation_warnings: string | null;
  created_at: string;
  created_by: string;
  confirmed_at: string | null;
  confirmed_by: string | null;
  failed_reason: string | null;
};

type ItemRow = {
  id: string;
  invoice_id: string;
  s_no: number;
  hsn_code: string | null;
  product_name: string;
  batch_no: string;
  exp_date: string;
  mrp_paise: number;
  sale_rate_paise: number;
  purchase_cost_paise: number | null;
  cost_per_base_unit_paise: number | null;
  selling_price_paise: number | null;
  unit_selling_price_paise: number | null;
  quantity: number;
  purchase_unit: string | null;
  pack_size: number | null;
  base_unit: string | null;
  base_quantity: number | null;
  amount_paise: number;
  taxable_paise: number;
  cgst_percent: number;
  cgst_paise: number;
  sgst_percent: number;
  sgst_paise: number;
  igst_percent: number;
  igst_paise: number;
  source_cells: string | null;
  total_paise: number;
  product_id: string | null;
  match_status: PurchaseMatchStatus;
  parse_status: PurchaseParseStatus;
  // Manual-add + scheme/discount recording (039). Informational only.
  free_qty: number | null;
  scheme: string | null;
  scheme_percent: number | null;
  discount_percent: number | null;
  barcode_value: string | null;
  is_manual: number;
  // Snapshot of the linked products row (022), taken when product_id is set.
  product_sku: string | null;
  product_category_id: string | null;
  product_selling_price_paise: number | null;
  product_is_active: number | null;
  product_is_pharmacy: number | null;
  product_gst_rate_percent: number | null;
  product_hsn_code: string | null;
  product_pack_label: string | null;
  product_catalog_name: string | null;
  // FK ids into product_barcodes / product_qrcodes (023) — live references, not value copies.
  barcode_id: string | null;
  qrcode_id: string | null;
};

/**
 * The catalog snapshot columns, defined once. `i` is purchase_invoice_items, `p` is products.
 * Keep this list and `PRODUCT_SNAPSHOT_CLEAR` in step with migrations 022 and 023.
 *
 * A product may carry several barcodes/QR codes, so the code links pick the oldest
 * deterministically — the same rule the 023 backfill uses.
 */
const PRODUCT_SNAPSHOT_SET = `
  i.product_sku                 = p.sku,
  i.product_category_id         = p.category_id,
  i.product_selling_price_paise = p.selling_price_paise,
  i.product_is_active           = p.is_active,
  i.product_is_pharmacy         = p.is_pharmacy,
  i.product_gst_rate_percent    = p.gst_rate_percent,
  i.product_hsn_code            = p.hsn_code,
  i.product_pack_label          = p.pack_size,
  i.product_catalog_name        = p.name,
  i.barcode_id                  = (
    SELECT b.id FROM product_barcodes b
    WHERE b.product_id = p.id ORDER BY b.created_at, b.id LIMIT 1
  ),
  i.qrcode_id                   = (
    SELECT q.id FROM product_qrcodes q
    WHERE q.product_id = p.id ORDER BY q.created_at, q.id LIMIT 1
  )`;

const PRODUCT_SNAPSHOT_CLEAR = `
  product_sku                 = NULL,
  product_category_id         = NULL,
  product_selling_price_paise = NULL,
  product_is_active           = NULL,
  product_is_pharmacy         = NULL,
  product_gst_rate_percent    = NULL,
  product_hsn_code            = NULL,
  product_pack_label          = NULL,
  product_catalog_name        = NULL,
  barcode_id                  = NULL,
  qrcode_id                   = NULL`;

/**
 * Copy the catalog row onto the line item, or clear the snapshot when the item is no longer
 * matched. Reading products inside the caller's transaction keeps the snapshot consistent
 * with the product_id written in that same transaction. Callers must invoke this at every
 * point purchase_invoice_items.product_id changes.
 */
async function applyProductSnapshot(
  db: DbClient,
  itemId: string,
  productId: string | null,
): Promise<void> {
  if (!productId) {
    await db.run(`UPDATE purchase_invoice_items SET ${PRODUCT_SNAPSHOT_CLEAR} WHERE id = ?`, itemId);
    return;
  }
  await db.run(
    `UPDATE purchase_invoice_items i
     JOIN products p ON p.id = ?
     SET ${PRODUCT_SNAPSHOT_SET}
     WHERE i.id = ?`,
    productId,
    itemId,
  );
}

export class PurchasesRepository {
  constructor(
    private readonly db: DbClient,
    private readonly pool: mysql.Pool,
  ) {}

  async findBySupplierAndBill(
    shopId: string,
    supplierName: string,
    billNo: string,
  ): Promise<PurchaseInvoiceRecord | null> {
    const row = await this.db.get<InvoiceRow>(
      `SELECT * FROM purchase_invoices
       WHERE shop_id = ? AND supplier_name = ? AND bill_no = ?`,
      shopId,
      supplierName,
      billNo,
    );
    return row ? mapInvoice(row) : null;
  }

  /** Duplicate check by the supplier's GSTIN, which is more reliable than the printed name. */
  async findBySupplierGstAndBill(
    shopId: string,
    supplierGst: string,
    billNo: string,
  ): Promise<PurchaseInvoiceRecord | null> {
    const row = await this.db.get<InvoiceRow>(
      `SELECT * FROM purchase_invoices
       WHERE shop_id = ? AND supplier_gst = ? AND bill_no = ?
       LIMIT 1`,
      shopId,
      supplierGst,
      billNo,
    );
    return row ? mapInvoice(row) : null;
  }

  async getShopGstin(shopId: string): Promise<string | null> {
    const row = await this.db.get<{ gst_number: string | null }>(
      'SELECT gst_number FROM shops WHERE id = ?',
      shopId,
    );
    return row?.gst_number?.trim() || null;
  }

  async insertInvoice(input: InsertInvoiceInput): Promise<void> {
    await insertInvoiceRow(this.db, input);
  }

  async insertDraft(invoice: InsertInvoiceInput, items: InsertInvoiceItemInput[]): Promise<void> {
    await runInTransaction(this.pool, async (tx) => {
      await insertInvoiceRow(tx, invoice);
      await insertItemRows(tx, items);
    });
  }

  async insertItems(items: InsertInvoiceItemInput[]): Promise<void> {
    await insertItemRows(this.db, items);
  }

  async findInvoice(shopId: string, id: string): Promise<PurchaseInvoiceRecord | null> {
    const row = await this.db.get<InvoiceRow>(
      'SELECT * FROM purchase_invoices WHERE shop_id = ? AND id = ?',
      shopId,
      id,
    );
    return row ? mapInvoice(row) : null;
  }

  async listInvoices(
    shopId: string,
    limit: number,
    offset: number,
  ): Promise<{ rows: PurchaseInvoiceRecord[]; total: number }> {
    const rows = await this.db.all<InvoiceRow>(
      `SELECT * FROM purchase_invoices WHERE shop_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      shopId,
      limit,
      offset,
    );
    const countRow = await this.db.get<{ total: number }>(
      'SELECT COUNT(*) AS total FROM purchase_invoices WHERE shop_id = ?',
      shopId,
    );
    return { rows: rows.map(mapInvoice), total: Number(countRow?.total ?? 0) };
  }

  async listItems(invoiceId: string): Promise<PurchaseInvoiceItemRecord[]> {
    const rows = await this.db.all<ItemRow>(
      'SELECT * FROM purchase_invoice_items WHERE invoice_id = ? ORDER BY s_no',
      invoiceId,
    );
    return rows.map(mapItem);
  }

  async listProductNames(shopId: string): Promise<ProductNameRow[]> {
    return this.db.all<ProductNameRow>(
      `SELECT p.id, p.name, p.sku,
         (SELECT b.barcode FROM product_barcodes b WHERE b.product_id = p.id ORDER BY b.created_at LIMIT 1) AS barcode
       FROM products p
       WHERE p.shop_id = ? AND p.is_active = 1`,
      shopId,
    );
  }

  /** Batch number + expiry of the given products, shop-scoped. Feeds Purchase Review's
   *  "batch already exists with another expiry" warning. */
  async listBatchesForProducts(
    shopId: string,
    productIds: string[],
  ): Promise<Array<{ productId: string; batchNumber: string; expiryDate: string }>> {
    if (productIds.length === 0) return [];
    const placeholders = productIds.map(() => '?').join(', ');
    const rows = await this.db.all<{ product_id: string; batch_number: string; expiry_date: string }>(
      `SELECT product_id, batch_number, expiry_date FROM product_batches
       WHERE shop_id = ? AND product_id IN (${placeholders})`,
      shopId,
      ...productIds,
    );
    return rows.map((row) => ({
      productId: row.product_id,
      batchNumber: row.batch_number,
      expiryDate: String(row.expiry_date).slice(0, 10),
    }));
  }

  async updateItems(invoiceId: string, patches: ItemPatch[]): Promise<void> {
    await runInTransaction(this.pool, async (tx) => {
      await applyItemPatches(tx, invoiceId, patches);
    });
  }

  /**
   * Same as updateItems(), plus brand-new manually-added rows (inserts) and an optional
   * whole-invoice totals update, all in one transaction — used when the reviewer has added
   * lines by hand on a saved REVIEW draft.
   */
  async addAndUpdateItems(
    invoiceId: string,
    inserts: InsertInvoiceItemInput[],
    patches: ItemPatch[],
    totals?: { billDiscountPaise: number; netAmountPaise: number },
  ): Promise<void> {
    await runInTransaction(this.pool, async (tx) => {
      if (inserts.length > 0) await insertItemRows(tx, inserts);
      await applyItemPatches(tx, invoiceId, patches);
      if (totals) {
        await tx.run(
          `UPDATE purchase_invoices SET bill_discount_paise = ?, net_amount_paise = ? WHERE id = ?`,
          totals.billDiscountPaise,
          totals.netAmountPaise,
          invoiceId,
        );
      }
    });
  }

  /**
   * Insert the invoice and its lines, then confirm them, in one transaction.
   * A failed confirm rolls the invoice back — nothing is left in REVIEW.
   */
  async insertAndConfirm(
    invoice: InsertInvoiceInput,
    items: InsertInvoiceItemInput[],
    patches: ItemPatch[],
    userId: string,
    confirmedAt: string,
    confirmItems: ConfirmItemInput[],
  ): Promise<ConfirmSummary> {
    return runInTransaction(this.pool, async (tx) => {
      await insertInvoiceRow(tx, invoice);
      await insertItemRows(tx, items);
      await applyItemPatches(tx, invoice.id, patches);
      return confirmWithin(tx, invoice.shopId, invoice.id, userId, confirmedAt, confirmItems);
    });
  }

  async confirm(
    shopId: string,
    invoiceId: string,
    userId: string,
    confirmedAt: string,
    items: ConfirmItemInput[],
  ): Promise<ConfirmSummary> {
    return runInTransaction(this.pool, (tx) =>
      confirmWithin(tx, shopId, invoiceId, userId, confirmedAt, items),
    );
  }
}

async function applyItemPatches(db: DbClient, invoiceId: string, patches: ItemPatch[]): Promise<void> {
  for (const patch of patches) {
    await db.run(
      `UPDATE purchase_invoice_items SET
        product_id = ?, match_status = ?, product_name = ?, hsn_code = ?,
        batch_no = ?, exp_date = ?, mrp_paise = ?, sale_rate_paise = ?,
        cgst_percent = ?, sgst_percent = ?, igst_percent = ?,
        purchase_cost_paise = ?, quantity = ?, purchase_unit = ?, pack_size = ?,
        base_unit = ?, base_quantity = ?, selling_price_paise = ?, unit_selling_price_paise = ?,
        parse_status = ?, free_qty = ?, scheme = ?, scheme_percent = ?, discount_percent = ?,
        barcode_value = ?
       WHERE id = ? AND invoice_id = ?`,
      patch.productId,
      patch.matchStatus,
      patch.productName,
      patch.hsnCode,
      patch.batchNo,
      patch.expDate,
      patch.mrpPaise,
      patch.saleRatePaise,
      patch.cgstPercent,
      patch.sgstPercent,
      patch.igstPercent,
      patch.purchaseCostPaise,
      patch.quantity,
      patch.purchaseUnit,
      patch.packSize,
      patch.baseUnit,
      patch.baseQuantity,
      patch.sellingPricePaise,
      patch.unitSellingPricePaise,
      patch.parseStatus,
      patch.freeQty,
      patch.scheme,
      patch.schemePercent,
      patch.discountPercent,
      patch.barcodeValue,
      patch.id,
      invoiceId,
    );
    await applyProductSnapshot(db, patch.id, patch.productId);
  }
}

async function confirmWithin(
  tx: DbClient,
  shopId: string,
  invoiceId: string,
  userId: string,
  confirmedAt: string,
  items: ConfirmItemInput[],
): Promise<ConfirmSummary> {
      const invoice = await tx.get<InvoiceRow>(
        'SELECT * FROM purchase_invoices WHERE shop_id = ? AND id = ? FOR UPDATE',
        shopId,
        invoiceId,
      );
      if (!invoice) throw new Error('NOT_FOUND:invoice');
      if (invoice.status !== 'REVIEW') throw new Error('CONFLICT:invoice is not in REVIEW');

      const usedBarcodes = new Set(
        (
          await tx.all<{ barcode: string }>(
            `SELECT b.barcode FROM product_barcodes b
             JOIN products p ON p.id = b.product_id
             WHERE p.shop_id = ?`,
            shopId,
          )
        ).map((row) => row.barcode),
      );
      const usedSkus = new Set(
        (
          await tx.all<{ sku: string }>(`SELECT sku FROM products WHERE shop_id = ? AND sku IS NOT NULL`, shopId)
        ).map((row) => row.sku),
      );

      let productsCreated = 0;
      let batchesCreated = 0;
      let batchesUpdated = 0;

      for (const item of items) {
        try {
          let productId = item.productId;
          // Same bounded-rounding precedent as costPerBase/mrpPerBase below: only the initial
          // default is derived this way. Once a reviewer has typed an explicit Tablet Price,
          // item.unitSellingPricePaise carries that value and this division never runs again.
          const unitSellingPrice =
            item.unitSellingPricePaise ?? Math.round(item.sellingPricePaise / item.packSize);
          if (item.matchStatus === 'NEW') {
            productId = crypto.randomUUID();
            let barcode: string;
            if (item.barcodeValue) {
              if (usedBarcodes.has(item.barcodeValue)) {
                throw new Error(`VALIDATION_ERROR:Barcode ${item.barcodeValue} is already in use`);
              }
              barcode = item.barcodeValue;
            } else {
              barcode = generateEan13(usedBarcodes);
            }
            usedBarcodes.add(barcode);
            const sku = generateSku(usedSkus);
            usedSkus.add(sku);
            // A row carries either CGST+SGST (intrastate) or IGST (interstate), never both, so
            // summing all three is safe — it's just whichever one the row actually used.
            const gstRate = item.cgstPercent + item.sgstPercent + item.igstPercent;
            const packLabel = `${item.packSize} ${item.baseUnit}`;
            await tx.run(
              `INSERT INTO products (
                id, shop_id, category_id, name, sku, selling_price_paise, is_active, is_pharmacy,
                gst_rate_percent, hsn_code, pack_size, units_per_pack, unit_selling_price_paise,
                created_at, updated_at
              ) VALUES (?, ?, NULL, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?, ?)`,
              productId,
              shopId,
              item.productName,
              sku,
              item.sellingPricePaise,
              gstRate,
              item.hsnCode,
              packLabel,
              item.packSize,
              unitSellingPrice,
              confirmedAt,
              confirmedAt,
            );
            await tx.run(
              `INSERT INTO product_barcodes (id, product_id, barcode, created_at) VALUES (?, ?, ?, ?)`,
              crypto.randomUUID(),
              productId,
              barcode,
              confirmedAt,
            );
            await tx.run(
              `INSERT INTO medicine_details (
                product_id, generic_name, manufacturer, composition, prescription_required,
                drug_schedule, created_at, updated_at
              ) VALUES (?, ?, ?, ?, 0, 'NONE', ?, ?)`,
              productId,
              item.productName,
              'Credence Pharma',
              item.productName,
              confirmedAt,
              confirmedAt,
            );
            productsCreated += 1;
          }

          if (!productId) throw new Error('VALIDATION_ERROR:product is required');

          // Bounded rounding (≤0.5 paise per base unit), not float drift: a per-unit paise value
          // can't always divide the line amount exactly. `purchase_invoice_items.purchase_cost_paise`
          // and `amount_paise` stay the imported figures — never rebuild the line total from
          // cost_per_base_unit_paise * base_quantity.
          const baseQuantity = item.quantity * item.packSize;
          const stripToTablet = item.purchaseUnit === 'STRIP' && item.baseUnit === 'TABLET';
          const costPerBase = stripToTablet
            ? Math.round(item.amountPaise / baseQuantity)
            : Math.round(item.purchaseCostPaise / item.packSize);
          const mrpPerBase = Math.round(item.mrpPaise / item.packSize);
          // The exact pack (strip) figures as invoiced — migration 065, docs/domain/pricing-engine.md
          // D3/R6. The per-base figures above are rounded and cannot give the strip back exactly
          // (₹53.65 ÷ 10 → 537 → ₹53.70), so the pricing engine reads these instead.
          const mrpPackPaise = item.mrpPaise;
          const purchasePricePackPaise = item.purchaseCostPaise;

          // Batch identity (docs/domain/batch-integrity.md §2): a batch number identifies one batch
          // of one product, with ONE expiry. Locked so a concurrent confirm can't race the check.
          const existingBatch = await tx.get<{ id: string; expiry_date: string }>(
            `SELECT id, expiry_date FROM product_batches
             WHERE shop_id = ? AND product_id = ? AND batch_number = ?
             FOR UPDATE`,
            shopId,
            productId,
            item.batchNo,
          );

          // Same product + batch number + DIFFERENT expiry is never merged — refused here, inside
          // the Confirm transaction, so no screen or script can bypass it. The whole invoice rolls back.
          if (existingBatch && String(existingBatch.expiry_date).slice(0, 10) !== item.expDate) {
            throw new Error(
              `VALIDATION_ERROR:Item ${item.sNo} (${item.productName}): batch ${item.batchNo} is already in stock ` +
                `with expiry ${String(existingBatch.expiry_date).slice(0, 10)}, but this invoice says ${item.expDate}. ` +
                'One batch number cannot have two expiry dates — correct the batch number or the expiry.',
            );
          }

          let batchId: string;
          if (existingBatch) {
            // Same product + batch + expiry → add stock only (BI-1, approved 2026-11-05): the batch
            // keeps its existing prices, MRP and tablets per strip, so stock already on the shelf
            // never changes price because of a new invoice. Prices change only through Edit Batch.
            // This invoice's own purchase cost stays on its purchase_invoice_items row below.
            batchId = existingBatch.id;
            await tx.run(
              `UPDATE product_batches SET updated_at = ? WHERE id = ? AND shop_id = ?`,
              confirmedAt,
              batchId,
              shopId,
            );
            batchesUpdated += 1;
          } else {
            // A NEW batch of an existing product (MATCHED) re-syncs the product's catalog price and
            // strip size from this invoice, as before; a top-up (above) leaves them untouched (BI-1).
            // Strip rows also store the whole-strip selling price (tablet price × tablets per strip).
            if (item.matchStatus === 'MATCHED') {
              if (stripToTablet) {
                await tx.run(
                  `UPDATE products SET selling_price_paise = ?, units_per_pack = ?, unit_selling_price_paise = ? WHERE id = ? AND shop_id = ?`,
                  item.sellingPricePaise,
                  item.packSize,
                  unitSellingPrice,
                  productId,
                  shopId,
                );
              } else {
                await tx.run(
                  `UPDATE products SET units_per_pack = ?, unit_selling_price_paise = ? WHERE id = ? AND shop_id = ?`,
                  item.packSize,
                  unitSellingPrice,
                  productId,
                  shopId,
                );
              }
            }

            batchId = crypto.randomUUID();
            // original_amount_paise/original_base_quantity capture this purchase line's exact,
            // pre-rounding figures — the batch is brand new here, so quantity (set via
            // recordStockMovement right below) exactly equals baseQuantity until anything sells,
            // letting getInventoryReport() value this batch exactly rather than reconstructing a
            // total from the rounded costPerBase. Deliberately left NULL on the UPDATE
            // (existingBatch) branch above — a topped-up batch no longer corresponds to one
            // purchase line, so claiming exactness there would be wrong.
            await tx.run(
              `INSERT INTO product_batches (
                id, shop_id, product_id, batch_number, expiry_date,
                purchase_price_paise, selling_price_paise, mrp_paise, quantity,
                units_per_pack, unit_selling_price_paise, mrp_pack_paise, purchase_price_pack_paise,
                original_amount_paise, original_base_quantity, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
              batchId,
              shopId,
              productId,
              item.batchNo,
              item.expDate,
              costPerBase,
              item.sellingPricePaise,
              mrpPerBase,
              item.packSize,
              unitSellingPrice,
              mrpPackPaise,
              purchasePricePackPaise,
              item.amountPaise,
              baseQuantity,
              confirmedAt,
              confirmedAt,
            );
            batchesCreated += 1;
          }

          await recordStockMovement(tx, {
            movementId: crypto.randomUUID(),
            shopId,
            productId,
            batchId,
            movementType: 'PURCHASE',
            quantityChange: baseQuantity,
            referenceType: 'PURCHASE_INVOICE',
            referenceId: invoiceId,
            createdBy: userId,
            createdAt: confirmedAt,
          });

          await tx.run(
            `UPDATE purchase_invoice_items
             SET product_id = ?, cost_per_base_unit_paise = ?, base_quantity = ?,
                 selling_price_paise = ?, purchase_cost_paise = ?, unit_selling_price_paise = ?
             WHERE id = ?`,
            productId,
            costPerBase,
            baseQuantity,
            item.sellingPricePaise,
            item.purchaseCostPaise,
            unitSellingPrice,
            item.id,
          );

          // Runs after the product exists: for matchStatus 'NEW' it was inserted moments ago
          // in this same transaction.
          await applyProductSnapshot(tx, item.id, productId);
        } catch (err: unknown) {
          const rawMsg = err instanceof Error ? err.message : String(err);
          // A well-formed CONFLICT:/NOT_FOUND:/VALIDATION_ERROR: error (thrown above in this
          // same try block) already carries all the context it needs — pass it through
          // unchanged rather than double-wrapping it. Anything else (a raw mysql2 error, a
          // duplicate-key violation on a constraint not checked up front, or any other
          // unexpected exception) previously propagated completely untyped, surfacing to the
          // client as an opaque "An unexpected error occurred" with no indication of which of
          // the invoice's many lines caused it — only visible by reading the server's own logs.
          // Tag it with the item instead, so Confirm always reports a real, actionable message
          // naming the exact line.
          if (/^(CONFLICT|NOT_FOUND|VALIDATION_ERROR):/.test(rawMsg)) throw err;
          const detail = isDuplicateKeyError(err)
            ? `duplicate value conflicts with an existing record (${(err as { sqlMessage?: string }).sqlMessage ?? rawMsg})`
            : rawMsg;
          throw new Error(`VALIDATION_ERROR:Item ${item.sNo} (${item.productName}): ${detail}`);
        }
      }

      const locked = await tx.run(
        `UPDATE purchase_invoices
         SET status = 'CONFIRMED', confirmed_at = ?, confirmed_by = ?
         WHERE id = ? AND shop_id = ? AND status = 'REVIEW'`,
        confirmedAt,
        userId,
        invoiceId,
        shopId,
      );
      if (locked.changes !== 1) {
        throw new Error('CONFLICT:invoice is not in REVIEW');
      }

      // Invoice-level event only — stock movement gets its own STOCK_ADJUSTED record from
      // recordStockMovement() above, per item; don't duplicate that here.
      await writeAuditLog(tx, {
        shopId,
        userId,
        action: 'PURCHASE_INVOICE_CONFIRMED',
        entityType: 'purchase_invoice',
        entityId: invoiceId,
        metadata: { productsCreated, batchesCreated, batchesUpdated },
      });

  return { productsCreated, batchesCreated, batchesUpdated };
}

async function insertInvoiceRow(db: DbClient, input: InsertInvoiceInput): Promise<void> {
  try {
    await db.run(
      `INSERT INTO purchase_invoices (
        id, shop_id, bill_no, bill_date, supplier_name, supplier_gst, buyer_gst,
        file_name, file_path, status, total_items, subtotal_paise, cgst_paise, sgst_paise,
        grand_total_paise, bill_discount_paise, net_amount_paise, validation_warnings,
        created_at, created_by, failed_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.id,
      input.shopId,
      input.billNo,
      input.billDate,
      input.supplierName,
      input.supplierGst || null,
      input.buyerGst || null,
      input.fileName,
      input.filePath,
      input.status,
      input.totalItems,
      input.subtotalPaise,
      input.cgstPaise,
      input.sgstPaise,
      input.grandTotalPaise,
      input.billDiscountPaise,
      input.netAmountPaise,
      input.validationWarnings.length > 0 ? JSON.stringify(input.validationWarnings) : null,
      input.createdAt,
      input.createdBy,
      input.failedReason ?? null,
    );
  } catch (err: unknown) {
    if (isDuplicateKeyError(err)) {
      throw new Error('CONFLICT:duplicate invoice');
    }
    throw err;
  }
}

async function insertItemRows(db: DbClient, items: InsertInvoiceItemInput[]): Promise<void> {
  for (const item of items) {
    await db.run(
      `INSERT INTO purchase_invoice_items (
        id, invoice_id, s_no, hsn_code, product_name, batch_no, exp_date,
        mrp_paise, sale_rate_paise, purchase_cost_paise, quantity,
        amount_paise, taxable_paise, cgst_percent, cgst_paise, sgst_percent, sgst_paise,
        igst_percent, igst_paise, source_cells,
        total_paise, product_id, match_status, parse_status,
        free_qty, scheme, scheme_percent, discount_percent, barcode_value, is_manual
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      item.id,
      item.invoiceId,
      item.sNo,
      item.hsnCode || null,
      item.productName,
      item.batchNo,
      item.expDate,
      item.mrpPaise,
      item.saleRatePaise,
      item.purchaseCostPaise,
      item.quantity,
      item.amountPaise,
      item.taxablePaise,
      item.cgstPercent,
      item.cgstPaise,
      item.sgstPercent,
      item.sgstPaise,
      item.igstPercent,
      item.igstPaise,
      item.sourceCells ? JSON.stringify(item.sourceCells) : null,
      item.totalPaise,
      item.productId,
      item.matchStatus,
      item.parseStatus,
      item.freeQty,
      item.scheme,
      item.schemePercent,
      item.discountPercent,
      item.barcodeValue,
      item.isManual ? 1 : 0,
    );
    await applyProductSnapshot(db, item.id, item.productId);
  }
}

function mapInvoice(row: InvoiceRow): PurchaseInvoiceRecord {
  let validationWarnings: string[] = [];
  if (row.validation_warnings) {
    try {
      const parsed: unknown = JSON.parse(row.validation_warnings);
      if (Array.isArray(parsed)) validationWarnings = parsed.map((value) => String(value));
    } catch {
      validationWarnings = [row.validation_warnings];
    }
  }

  return {
    id: row.id,
    shopId: row.shop_id,
    billNo: row.bill_no,
    billDate: row.bill_date,
    supplierName: row.supplier_name,
    supplierGst: row.supplier_gst,
    buyerGst: row.buyer_gst,
    fileName: row.file_name,
    filePath: row.file_path,
    status: row.status,
    totalItems: row.total_items,
    subtotalPaise: Number(row.subtotal_paise),
    cgstPaise: Number(row.cgst_paise),
    sgstPaise: Number(row.sgst_paise),
    grandTotalPaise: Number(row.grand_total_paise),
    billDiscountPaise: Number(row.bill_discount_paise),
    netAmountPaise: Number(row.net_amount_paise),
    validationWarnings,
    createdAt: row.created_at,
    createdBy: row.created_by,
    confirmedAt: row.confirmed_at,
    confirmedBy: row.confirmed_by,
    failedReason: row.failed_reason,
  };
}

function parseSourceCells(value: string | null): Record<string, string> | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const cells: Record<string, string> = {};
    for (const [key, cell] of Object.entries(parsed)) {
      if (typeof cell === 'string') cells[key] = cell;
    }
    return cells;
  } catch {
    return null;
  }
}

function mapItem(row: ItemRow): PurchaseInvoiceItemRecord {
  return {
    id: row.id,
    invoiceId: row.invoice_id,
    sNo: row.s_no,
    hsnCode: row.hsn_code,
    productName: row.product_name,
    batchNo: row.batch_no,
    expDate: row.exp_date,
    mrpPaise: Number(row.mrp_paise),
    saleRatePaise: Number(row.sale_rate_paise),
    purchaseCostPaise: row.purchase_cost_paise == null ? null : Number(row.purchase_cost_paise),
    costPerBaseUnitPaise:
      row.cost_per_base_unit_paise == null ? null : Number(row.cost_per_base_unit_paise),
    sellingPricePaise: row.selling_price_paise == null ? null : Number(row.selling_price_paise),
    unitSellingPricePaise:
      row.unit_selling_price_paise == null ? null : Number(row.unit_selling_price_paise),
    quantity: row.quantity,
    purchaseUnit: row.purchase_unit,
    packSize: row.pack_size,
    baseUnit: row.base_unit,
    baseQuantity: row.base_quantity,
    amountPaise: Number(row.amount_paise),
    taxablePaise: Number(row.taxable_paise),
    cgstPercent: Number(row.cgst_percent),
    cgstPaise: Number(row.cgst_paise),
    sgstPercent: Number(row.sgst_percent),
    sgstPaise: Number(row.sgst_paise),
    igstPercent: Number(row.igst_percent ?? 0),
    igstPaise: Number(row.igst_paise ?? 0),
    sourceCells: parseSourceCells(row.source_cells),
    totalPaise: Number(row.total_paise),
    productId: row.product_id,
    matchStatus: row.match_status,
    parseStatus: row.parse_status,
    freeQty: row.free_qty,
    scheme: row.scheme,
    schemePercent: row.scheme_percent == null ? null : Number(row.scheme_percent),
    discountPercent: row.discount_percent == null ? null : Number(row.discount_percent),
    barcodeValue: row.barcode_value,
    isManual: row.is_manual === 1,
    productSku: row.product_sku,
    productCategoryId: row.product_category_id,
    productSellingPricePaise:
      row.product_selling_price_paise == null ? null : Number(row.product_selling_price_paise),
    productIsActive: row.product_is_active == null ? null : row.product_is_active === 1,
    productIsPharmacy: row.product_is_pharmacy == null ? null : row.product_is_pharmacy === 1,
    productGstRatePercent:
      row.product_gst_rate_percent == null ? null : Number(row.product_gst_rate_percent),
    productHsnCode: row.product_hsn_code,
    productPackLabel: row.product_pack_label,
    productCatalogName: row.product_catalog_name,
    barcodeId: row.barcode_id,
    qrcodeId: row.qrcode_id,
  };
}
