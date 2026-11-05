import { randomInt } from 'node:crypto';
import type {
  CatalogRepository,
  Category,
  CatalogStockBatch,
  CreateBatchInput,
  CreateCategoryInput,
  CreateProductInput,
  MedicineDetails,
  Product,
  ProductBatch,
  ProductNameMatch,
} from '@retail-pos/domain-core';
import { isDuplicateKeyError, runInTransaction, type DbClient } from '../connection.js';
import { recordStockMovement } from '../stock-movement.js';
import type mysql from 'mysql2/promise';

type CategoryRow = {
  id: string;
  shop_id: string;
  name: string;
  parent_id: string | null;
  is_active: number;
  created_at: string;
  updated_at: string;
};

type ProductRow = {
  id: string;
  shop_id: string;
  category_id: string | null;
  name: string;
  sku: string | null;
  selling_price_paise: number;
  is_active: number;
  is_pharmacy: number;
  gst_rate_percent: number;
  hsn_code: string | null;
  pack_size: string | null;
  units_per_pack: number | null;
  unit_selling_price_paise: number | null;
  created_at: string;
  updated_at: string;
};

type LabelBatchPinRow = {
  id: string;
  product_id: string;
  batch_number: string;
  expiry_date: string;
  mrp_paise: number | string;
  selling_price_paise: number | string;
  units_per_pack: number | null;
  unit_selling_price_paise: number | string | null;
  mrp_pack_paise: number | string | null;
  quantity: number | string;
};

export interface LabelBatchView {
  productId: string;
  productName: string;
  batchId: string;
  batchNumber: string;
  expiryDate: string;
  /** Per tablet, same storage as product_batches.mrp_paise. */
  mrpPaise: number;
  unitsPerPack: number | null;
  quantity: number;
  /** Null until Print Labels assigns a code for this batch. */
  labelBarcode: string | null;
}

type BatchRow = {
  id: string;
  product_id: string;
  batch_number: string;
  expiry_date: string;
  purchase_price_paise: number;
  selling_price_paise: number;
  mrp_paise: number;
  quantity: number;
  units_per_pack: number | null;
  unit_selling_price_paise: number | null;
  original_amount_paise: number | string | null;
  original_base_quantity: number | string | null;
  mrp_pack_paise: number | string | null;
  purchase_price_pack_paise: number | string | null;
  created_at: string;
  updated_at: string;
};

/**
 * Builds the `name LIKE ?` pattern for one product-search pass. The typed text is escaped
 * first so LIKE's own wildcards are matched literally — an unescaped `%` used to turn the
 * search into "match every product". Pair every use with `ESCAPE '\\'` in the SQL.
 */
export function buildNameLikePattern(q: string, match: ProductNameMatch = 'PREFIX'): string {
  const escaped = q.replace(/[\\%_]/g, (c) => `\\${c}`);
  return match === 'CONTAINS' ? `%${escaped}%` : `${escaped}%`;
}

/** Extra AND-clause for the catalog list. Empty when `q` is blank. The same pattern is
 *  bound five times: name, HSN, product barcode, batch number, batch label barcode. */
function catalogListSearchClause(q: string | undefined): { sql: string; params: string[] } {
  const term = q?.trim();
  if (!term) return { sql: '', params: [] };
  const pattern = buildNameLikePattern(term, 'CONTAINS');
  return {
    sql: ` AND (
      p.name LIKE ? ESCAPE '\\\\'
      OR p.hsn_code LIKE ? ESCAPE '\\\\'
      OR EXISTS (
        SELECT 1 FROM product_barcodes b
        WHERE b.product_id = p.id AND b.barcode LIKE ? ESCAPE '\\\\'
      )
      OR EXISTS (
        SELECT 1 FROM product_batches pb
        WHERE pb.product_id = p.id AND pb.shop_id = p.shop_id
          AND (
            pb.batch_number LIKE ? ESCAPE '\\\\'
            OR pb.label_barcode LIKE ? ESCAPE '\\\\'
          )
      )
    )`,
    params: [pattern, pattern, pattern, pattern, pattern],
  };
}

export class SqliteCatalogRepository implements CatalogRepository {
  constructor(
    private readonly db: DbClient,
    private readonly pool: mysql.Pool,
  ) {}

  async createCategory(
    input: CreateCategoryInput & { id: string; createdAt: string; updatedAt: string },
  ): Promise<Category> {
    try {
      await this.db.run(
        `INSERT INTO categories (id, shop_id, name, parent_id, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)`,
        input.id,
        input.shopId,
        input.name,
        input.parentId ?? null,
        input.createdAt,
        input.updatedAt,
      );
    } catch (err: unknown) {
      if (isDuplicateKeyError(err)) {
        throw new Error('CONFLICT:category name exists');
      }
      throw err;
    }

    return (await this.findCategory(input.shopId, input.id))!;
  }

  async listCategories(shopId: string): Promise<Category[]> {
    const rows = await this.db.all<CategoryRow>(
      'SELECT * FROM categories WHERE shop_id = ? ORDER BY name',
      shopId,
    );
    return rows.map(mapCategory);
  }

  async findCategory(shopId: string, id: string): Promise<Category | null> {
    const row = await this.db.get<CategoryRow>(
      'SELECT * FROM categories WHERE shop_id = ? AND id = ?',
      shopId,
      id,
    );
    return row ? mapCategory(row) : null;
  }

  async createProduct(
    input: CreateProductInput & { id: string; createdAt: string; updatedAt: string },
  ): Promise<Product> {
    try {
      await runInTransaction(this.pool, async (tx) => {
        await tx.run(
          `INSERT INTO products (id, shop_id, category_id, name, sku, selling_price_paise, is_active, is_pharmacy, gst_rate_percent, hsn_code, pack_size, units_per_pack, unit_selling_price_paise, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
          input.id,
          input.shopId,
          input.categoryId ?? null,
          input.name,
          input.sku ?? null,
          input.sellingPricePaise,
          input.isPharmacy ? 1 : 0,
          input.gstRatePercent ?? 5,
          input.hsnCode ?? null,
          input.packSize ?? null,
          input.unitsPerPack ?? null,
          input.unitSellingPricePaise ?? null,
          input.createdAt,
          input.updatedAt,
        );

        for (const barcode of input.barcodes ?? []) {
          const labelHit = await tx.get<{ id: string }>(
            'SELECT id FROM product_batches WHERE label_barcode = ? LIMIT 1',
            barcode,
          );
          if (labelHit) throw new Error('CONFLICT:barcode exists');
          await tx.run(
            `INSERT INTO product_barcodes (id, product_id, barcode, created_at) VALUES (?, ?, ?, ?)`,
            crypto.randomUUID(),
            input.id,
            barcode,
            input.createdAt,
          );
        }

        if (input.isPharmacy && input.medicine) {
          await tx.run(
            `INSERT INTO medicine_details (product_id, generic_name, manufacturer, composition, prescription_required, drug_schedule, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            input.id,
            input.medicine.genericName,
            input.medicine.manufacturer,
            input.medicine.composition,
            input.medicine.prescriptionRequired ? 1 : 0,
            input.medicine.drugSchedule,
            input.createdAt,
            input.updatedAt,
          );
        }
      });
    } catch (err: unknown) {
      if (isDuplicateKeyError(err, 'barcode')) {
        throw new Error('CONFLICT:barcode exists');
      }
      if (isDuplicateKeyError(err)) {
        throw new Error('CONFLICT:sku exists');
      }
      throw err;
    }

    return (await this.findProduct(input.shopId, input.id))!;
  }

  async listBarcodes(shopId: string): Promise<string[]> {
    const rows = await this.db.all<{ barcode: string }>(
      `SELECT b.barcode
       FROM product_barcodes b
       JOIN products p ON p.id = b.product_id
       WHERE p.shop_id = ?`,
      shopId,
    );
    return rows.map((row) => row.barcode);
  }

  async addProductBarcode(productId: string, barcode: string, createdAt: string): Promise<void> {
    const labelHit = await this.db.get<{ id: string }>(
      'SELECT id FROM product_batches WHERE label_barcode = ? LIMIT 1',
      barcode,
    );
    if (labelHit) throw new Error('CONFLICT:barcode exists');
    try {
      await this.db.run(
        `INSERT INTO product_barcodes (id, product_id, barcode, created_at) VALUES (?, ?, ?, ?)`,
        crypto.randomUUID(),
        productId,
        barcode,
        createdAt,
      );
    } catch (err: unknown) {
      if (isDuplicateKeyError(err, 'barcode')) {
        throw new Error('CONFLICT:barcode exists');
      }
      throw err;
    }
  }

  async updateProduct(
    shopId: string,
    id: string,
    patch: Partial<
      Pick<
        Product,
        | 'name'
        | 'sku'
        | 'categoryId'
        | 'sellingPricePaise'
        | 'isActive'
        | 'gstRatePercent'
        | 'hsnCode'
        | 'packSize'
        | 'unitsPerPack'
        | 'unitSellingPricePaise'
      >
    >,
    updatedAt: string,
  ): Promise<Product | null> {
    const existing = await this.findProduct(shopId, id);
    if (!existing) return null;

    await this.db.run(
      `UPDATE products SET name = ?, sku = ?, category_id = ?, selling_price_paise = ?, is_active = ?, gst_rate_percent = ?, hsn_code = ?, pack_size = ?, units_per_pack = ?, unit_selling_price_paise = ?, updated_at = ?
       WHERE id = ? AND shop_id = ?`,
      patch.name ?? existing.name,
      patch.sku !== undefined ? patch.sku : existing.sku,
      patch.categoryId !== undefined ? patch.categoryId : existing.categoryId,
      patch.sellingPricePaise ?? existing.sellingPricePaise,
      patch.isActive !== undefined ? (patch.isActive ? 1 : 0) : existing.isActive ? 1 : 0,
      patch.gstRatePercent ?? existing.gstRatePercent,
      patch.hsnCode !== undefined ? patch.hsnCode : existing.hsnCode,
      patch.packSize !== undefined ? patch.packSize : existing.packSize,
      patch.unitsPerPack !== undefined ? patch.unitsPerPack : existing.unitsPerPack,
      patch.unitSellingPricePaise !== undefined ? patch.unitSellingPricePaise : existing.unitSellingPricePaise,
      updatedAt,
      id,
      shopId,
    );

    return this.findProduct(shopId, id);
  }

  /** Removes the catalog row, its batches, and its stock. Sale lines keep their product id,
   *  so a product that has been billed is refused. Purchase-invoice links are cleared; the
   *  invoice text snapshot stays. */
  async deleteProduct(shopId: string, productId: string): Promise<boolean> {
    return runInTransaction(this.pool, async (tx) => {
      const existing = await tx.get<{ id: string }>(
        'SELECT id FROM products WHERE id = ? AND shop_id = ?',
        productId,
        shopId,
      );
      if (!existing) return false;

      const sold = await tx.get<{ id: string }>(
        `SELECT si.id AS id FROM sale_items si
         JOIN sales s ON s.id = si.sale_id
         WHERE si.product_id = ? AND s.shop_id = ?
         LIMIT 1`,
        productId,
        shopId,
      );
      if (sold) {
        throw new Error('CONFLICT:This product is on a sale and cannot be deleted');
      }

      const returned = await tx.get<{ id: string }>(
        `SELECT sri.id AS id FROM sale_return_items sri
         JOIN sale_returns sr ON sr.id = sri.sale_return_id
         WHERE sri.product_id = ? AND sr.shop_id = ?
         LIMIT 1`,
        productId,
        shopId,
      );
      if (returned) {
        throw new Error('CONFLICT:This product is on a sale return and cannot be deleted');
      }

      await tx.run(
        `UPDATE purchase_invoice_items
         SET product_id = NULL, barcode_id = NULL, qrcode_id = NULL
         WHERE product_id = ?
           AND invoice_id IN (SELECT id FROM purchase_invoices WHERE shop_id = ?)`,
        productId,
        shopId,
      );
      await tx.run(
        'DELETE FROM stock_movements WHERE product_id = ? AND shop_id = ?',
        productId,
        shopId,
      );
      await tx.run(
        'DELETE FROM inventory_balances WHERE product_id = ? AND shop_id = ?',
        productId,
        shopId,
      );
      await tx.run(
        'DELETE FROM product_batches WHERE product_id = ? AND shop_id = ?',
        productId,
        shopId,
      );
      const removed = await tx.run('DELETE FROM products WHERE id = ? AND shop_id = ?', productId, shopId);
      return removed.changes > 0;
    });
  }

  async findProduct(shopId: string, id: string): Promise<Product | null> {
    const row = await this.db.get<ProductRow>(
      'SELECT * FROM products WHERE shop_id = ? AND id = ?',
      shopId,
      id,
    );
    if (!row) return null;
    return this.hydrateProduct(row);
  }

  async findProductByName(shopId: string, name: string): Promise<Product | null> {
    const row = await this.db.get<ProductRow>(
      `SELECT * FROM products
       WHERE shop_id = ? AND is_active = 1 AND LOWER(name) = LOWER(?)
       LIMIT 1`,
      shopId,
      name.trim(),
    );
    if (!row) return null;
    return this.hydrateProduct(row);
  }

  async listProducts(
    shopId: string,
    query: { limit?: number; offset?: number; q?: string } = {},
  ): Promise<{ products: Product[]; total: number }> {
    const limit = query.limit ?? 100;
    const offset = query.offset ?? 0;
    const search = catalogListSearchClause(query.q);
    const where = `FROM products p WHERE p.shop_id = ? AND p.is_active = 1${search.sql}`;
    const whereParams: unknown[] = [shopId, ...search.params];

    const countRow = await this.db.get<{ total: number | string }>(
      `SELECT COUNT(*) AS total ${where}`,
      ...whereParams,
    );
    const total = Math.trunc(Number(countRow?.total ?? 0));

    const rows = await this.db.all<ProductRow>(
      `SELECT p.* ${where} ORDER BY p.name LIMIT ? OFFSET ?`,
      ...whereParams,
      limit,
      offset,
    );
    const products = await Promise.all(rows.map((row) => this.hydrateProduct(row)));
    return { products, total };
  }

  async searchProducts(
    shopId: string,
    query: { q?: string; barcode?: string; limit?: number; match?: ProductNameMatch },
  ): Promise<Product[]> {
    const limit = query.limit ?? 50;

    if (query.barcode) {
      // A shelf sticker is checked first so it pins that batch. A product barcode or QR
      // that is not a label code still resolves the product and leaves FEFO to pick the batch.
      const labelBatch = await this.db.get<LabelBatchPinRow>(
        `SELECT b.id, b.product_id, b.batch_number, b.expiry_date, b.mrp_paise,
                b.selling_price_paise, b.units_per_pack, b.unit_selling_price_paise, b.mrp_pack_paise, b.quantity
         FROM product_batches b
         JOIN products p ON p.id = b.product_id AND p.shop_id = b.shop_id
         WHERE b.shop_id = ? AND p.is_active = 1 AND b.label_barcode = ?
         LIMIT 1`,
        shopId,
        query.barcode,
      );
      if (labelBatch) {
        const row = await this.db.get<ProductRow>(
          'SELECT * FROM products WHERE shop_id = ? AND id = ? AND is_active = 1',
          shopId,
          labelBatch.product_id,
        );
        if (!row) return [];
        const product = await this.hydrateProduct(row);
        return [await this.pinProductToBatch(product, labelBatch)];
      }

      const row = await this.db.get<ProductRow>(
        `SELECT p.* FROM products p
         WHERE p.shop_id = ? AND p.is_active = 1
           AND (
             EXISTS (SELECT 1 FROM product_barcodes b WHERE b.product_id = p.id AND b.barcode = ?)
             OR EXISTS (SELECT 1 FROM product_qrcodes q WHERE q.product_id = p.id AND q.qrcode = ?)
           )
         LIMIT ?`,
        shopId,
        query.barcode,
        query.barcode,
        limit,
      );
      if (!row) return [];
      return [await this.hydrateProduct(row)];
    }

    const pattern = buildNameLikePattern(query.q ?? '', query.match ?? 'PREFIX');
    const rows = await this.db.all<ProductRow>(
      `SELECT * FROM products p
       WHERE p.shop_id = ? AND p.is_active = 1
         AND (
           p.name LIKE ? ESCAPE '\\\\'
           OR EXISTS (
             SELECT 1 FROM product_batches b
             WHERE b.product_id = p.id AND b.shop_id = p.shop_id
               AND b.batch_number LIKE ? ESCAPE '\\\\'
           )
         )
       ORDER BY p.name LIMIT ?`,
      shopId,
      pattern,
      pattern,
      limit,
    );

    return Promise.all(rows.map((r) => this.hydrateProduct(r)));
  }

  async createBatch(
    input: CreateBatchInput & { id: string; createdAt: string; updatedAt: string },
  ): Promise<ProductBatch> {
    const product = await this.db.get<{ shop_id: string }>(
      'SELECT shop_id FROM products WHERE id = ?',
      input.productId,
    );

    if (!product) {
      throw new Error('NOT_FOUND:product');
    }

    try {
      // Batch is inserted empty; the opening quantity is applied through
      // recordStockMovement so product_batches, stock_movements and
      // inventory_balances always move together.
      await runInTransaction(this.pool, async (tx) => {
        await tx.run(
          `INSERT INTO product_batches (
            id, shop_id, product_id, batch_number, expiry_date,
            purchase_price_paise, selling_price_paise, mrp_paise, quantity,
            units_per_pack, unit_selling_price_paise, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
          input.id,
          product.shop_id,
          input.productId,
          input.batchNumber,
          input.expiryDate,
          input.purchasePricePaise,
          input.sellingPricePaise,
          input.mrpPaise,
          input.unitsPerPack ?? null,
          input.unitSellingPricePaise ?? null,
          input.createdAt,
          input.updatedAt,
        );

        if (input.quantity !== 0) {
          await recordStockMovement(tx, {
            movementId: crypto.randomUUID(),
            shopId: product.shop_id,
            productId: input.productId,
            batchId: input.id,
            movementType: 'PURCHASE',
            quantityChange: input.quantity,
            referenceType: 'BATCH_CREATE',
            referenceId: input.id,
            createdAt: input.createdAt,
          });
        }
      });
    } catch (err: unknown) {
      if (isDuplicateKeyError(err)) {
        throw new Error('CONFLICT:batch number exists');
      }
      throw err;
    }

    return (await this.findBatch(input.id))!;
  }

  async incrementBatchQuantity(id: string, delta: number, updatedAt: string): Promise<ProductBatch> {
    const batch = await this.db.get<{ shop_id: string; product_id: string }>(
      'SELECT shop_id, product_id FROM product_batches WHERE id = ?',
      id,
    );
    if (!batch) throw new Error('NOT_FOUND:batch');

    if (delta !== 0) {
      // recordStockMovement owns the product_batches.quantity update, so the
      // batch, the ledger and inventory_balances stay in sync.
      await runInTransaction(this.pool, (tx) =>
        recordStockMovement(tx, {
          movementId: crypto.randomUUID(),
          shopId: batch.shop_id,
          productId: batch.product_id,
          batchId: id,
          movementType: delta > 0 ? 'PURCHASE' : 'ADJUSTMENT_OUT',
          quantityChange: delta,
          referenceType: 'BATCH_TOPUP',
          referenceId: id,
          createdAt: updatedAt,
        }),
      );
    }

    const updated = await this.findBatch(id);
    if (!updated) throw new Error('NOT_FOUND:batch');
    return updated;
  }

  async updateBatch(
    shopId: string,
    productId: string,
    batchId: string,
    patch: Partial<
      Pick<
        ProductBatch,
        | 'batchNumber'
        | 'expiryDate'
        | 'purchasePricePaise'
        | 'sellingPricePaise'
        | 'mrpPaise'
        | 'unitsPerPack'
        | 'unitSellingPricePaise'
        | 'mrpPackPaise'
      >
    >,
    updatedAt: string,
    db: DbClient = this.db,
  ): Promise<ProductBatch | null> {
    const existing = await db.get<BatchRow>(
      'SELECT * FROM product_batches WHERE id = ? AND shop_id = ? AND product_id = ?',
      batchId,
      shopId,
      productId,
    );
    if (!existing) return null;

    // Deliberately never touches `quantity` — that only ever moves through
    // recordStockMovement (see incrementBatchQuantity), so product_batches, stock_movements
    // and inventory_balances stay in sync.
    try {
      const nextPurchasePrice = patch.purchasePricePaise ?? existing.purchase_price_paise;
      // original_amount_paise/original_base_quantity (migration 054) describe the purchase line
      // at its ORIGINAL price. Editing the purchase price makes them stale, and a stale "exact"
      // figure is worse than the rounded estimate, so a price change clears both. MySQL evaluates
      // SET assignments left to right, so these must stay BEFORE `purchase_price_paise = ?`.
      // purchase_price_pack_paise (migration 065) is the exact strip rate as invoiced; a manual
      // per-tablet price change makes it stale too, so it is cleared the same way.
      await db.run(
        `UPDATE product_batches SET
           original_amount_paise = IF(? <> purchase_price_paise, NULL, original_amount_paise),
           original_base_quantity = IF(? <> purchase_price_paise, NULL, original_base_quantity),
           purchase_price_pack_paise = IF(? <> purchase_price_paise, NULL, purchase_price_pack_paise),
           batch_number = ?, expiry_date = ?, purchase_price_paise = ?,
           selling_price_paise = ?, mrp_paise = ?, mrp_pack_paise = ?, units_per_pack = ?,
           unit_selling_price_paise = ?, updated_at = ?
         WHERE id = ? AND shop_id = ? AND product_id = ?`,
        nextPurchasePrice,
        nextPurchasePrice,
        nextPurchasePrice,
        patch.batchNumber ?? existing.batch_number,
        patch.expiryDate ?? existing.expiry_date,
        nextPurchasePrice,
        patch.sellingPricePaise ?? existing.selling_price_paise,
        patch.mrpPaise ?? existing.mrp_paise,
        patch.mrpPackPaise !== undefined ? patch.mrpPackPaise : existing.mrp_pack_paise,
        patch.unitsPerPack !== undefined ? patch.unitsPerPack : existing.units_per_pack,
        patch.unitSellingPricePaise !== undefined
          ? patch.unitSellingPricePaise
          : existing.unit_selling_price_paise,
        updatedAt,
        batchId,
        shopId,
        productId,
      );
    } catch (err: unknown) {
      if (isDuplicateKeyError(err)) {
        throw new Error('CONFLICT:batch number exists');
      }
      throw err;
    }

    const row = await db.get<BatchRow>('SELECT * FROM product_batches WHERE id = ?', batchId);
    return row ? mapBatch(row) : null;
  }

  /** Batch price edit and the product catalog mirror commit together. A failed product
   *  write rolls the batch change back, so the Products PRICE column cannot lag the batch. */
  async updateBatchAndMirrorProduct(
    shopId: string,
    productId: string,
    batchId: string,
    patch: Parameters<SqliteCatalogRepository['updateBatch']>[3],
    productPatch: {
      sellingPricePaise: number;
      unitsPerPack: number | null;
      unitSellingPricePaise: number | null;
      packSize?: string | null;
    },
    updatedAt: string,
  ): Promise<ProductBatch | null> {
    return runInTransaction(this.pool, async (tx) => {
      const batch = await this.updateBatch(shopId, productId, batchId, patch, updatedAt, tx);
      if (!batch) return null;

      const sets = [
        'selling_price_paise = ?',
        'units_per_pack = ?',
        'unit_selling_price_paise = ?',
        'updated_at = ?',
      ];
      const params: unknown[] = [
        productPatch.sellingPricePaise,
        productPatch.unitsPerPack,
        productPatch.unitSellingPricePaise,
        updatedAt,
      ];
      if (productPatch.packSize !== undefined) {
        sets.push('pack_size = ?');
        params.push(productPatch.packSize);
      }
      params.push(productId, shopId);
      await tx.run(`UPDATE products SET ${sets.join(', ')} WHERE id = ? AND shop_id = ?`, ...params);
      return batch;
    });
  }

  /**
   * POS batch picker (docs/domain/batch-integrity.md, Phase 2): every sellable batch of one product
   * — not expired, quantity > 0 — earliest expiry first (FEFO order), each returned as the product
   * pinned to that batch, exactly like a shelf-sticker scan (`pinProductToBatch()`), so the till
   * adds it with `pinnedBatchId` and `POST /v1/sales` re-validates that batch. Shop-scoped.
   */
  async listSellableBatchProducts(shopId: string, productId: string): Promise<Product[]> {
    const row = await this.db.get<ProductRow>(
      'SELECT * FROM products WHERE shop_id = ? AND id = ? AND is_active = 1',
      shopId,
      productId,
    );
    if (!row) return [];
    const today = new Date().toISOString().slice(0, 10);
    const batches = await this.db.all<LabelBatchPinRow>(
      `SELECT id, product_id, batch_number, expiry_date, mrp_paise, selling_price_paise, units_per_pack,
              unit_selling_price_paise, mrp_pack_paise, quantity
       FROM product_batches
       WHERE shop_id = ? AND product_id = ? AND quantity > 0 AND expiry_date >= ?
       ORDER BY expiry_date ASC, created_at ASC, id ASC`,
      shopId,
      productId,
      today,
    );
    if (batches.length === 0) return [];
    const product = await this.hydrateProduct(row);
    return Promise.all(batches.map((batch) => this.pinProductToBatch(product, batch)));
  }

  async listBatches(productId: string): Promise<ProductBatch[]> {
    const rows = await this.db.all<BatchRow>(
      'SELECT * FROM product_batches WHERE product_id = ? ORDER BY expiry_date',
      productId,
    );
    return rows.map(mapBatch);
  }

  async findBatch(id: string): Promise<ProductBatch | null> {
    const row = await this.db.get<BatchRow>('SELECT * FROM product_batches WHERE id = ?', id);
    return row ? mapBatch(row) : null;
  }

  private async hydrateProduct(row: ProductRow): Promise<Product> {
    const barcodes = await this.db.all<{ barcode: string }>(
      'SELECT barcode FROM product_barcodes WHERE product_id = ?',
      row.id,
    );

    const today = new Date().toISOString().slice(0, 10);
    let availableQuantity = 0;
    let medicine: MedicineDetails | undefined;
    let earliestBatch:
      | {
          batch_number: string;
          expiry_date: string;
          mrp_paise: number | string;
          selling_price_paise: number | string;
          units_per_pack: number | null;
          unit_selling_price_paise: number | string | null;
          quantity: number | string;
        }
      | undefined;
    if (row.is_pharmacy) {
      const med = await this.db.get<{
        generic_name: string | null;
        manufacturer: string | null;
        composition: string | null;
        prescription_required: number;
        drug_schedule: MedicineDetails['drugSchedule'];
      }>('SELECT * FROM medicine_details WHERE product_id = ?', row.id);
      if (med) {
        medicine = {
          genericName: med.generic_name,
          manufacturer: med.manufacturer,
          composition: med.composition,
          prescriptionRequired: med.prescription_required === 1,
          drugSchedule: med.drug_schedule,
        };
      }

      earliestBatch = await this.db.get<{
        batch_number: string;
        expiry_date: string;
        mrp_paise: number | string;
        selling_price_paise: number | string;
        units_per_pack: number | null;
        unit_selling_price_paise: number | string | null;
        mrp_pack_paise: number | string | null;
        quantity: number | string;
      }>(
        `SELECT batch_number, expiry_date, mrp_paise, selling_price_paise, units_per_pack,
                unit_selling_price_paise, mrp_pack_paise, quantity
         FROM product_batches
         WHERE shop_id = ? AND product_id = ? AND quantity > 0 AND expiry_date >= ?
         ORDER BY expiry_date ASC LIMIT 1`,
        row.shop_id,
        row.id,
        today,
      );

      const stock = await this.db.get<{ qty: number }>(
        `SELECT COALESCE(SUM(quantity), 0) AS qty FROM product_batches
         WHERE shop_id = ? AND product_id = ? AND quantity > 0 AND expiry_date >= ?`,
        row.shop_id,
        row.id,
        today,
      );
      const batchQuantity = Math.trunc(Number(stock?.qty ?? 0));

      // A pharmacy sale has to pass BOTH gates: FEFO allocates out of product_batches, then
      // recordStockMovement decrements inventory_balances. Reporting only the batch sum lets
      // the POS advertise stock the sale path will refuse — the item adds to the cart, prices
      // correctly, and the whole bill fails at Charge with a shortage on a product the screen
      // still shows as in stock. Taking the lower of the two makes "available" mean sellable,
      // so an unledgered batch reads as out of stock at scan time instead of at checkout.
      const ledger = await this.db.get<{ qty: number }>(
        `SELECT COALESCE(quantity, 0) AS qty FROM inventory_balances
         WHERE shop_id = ? AND product_id = ?`,
        row.shop_id,
        row.id,
      );
      const ledgerQuantity = Math.trunc(Number(ledger?.qty ?? 0));

      availableQuantity = Math.min(batchQuantity, ledgerQuantity);
    } else {
      const stock = await this.db.get<{ qty: number }>(
        `SELECT COALESCE(quantity, 0) AS qty FROM inventory_balances
         WHERE shop_id = ? AND product_id = ?`,
        row.shop_id,
        row.id,
      );
      availableQuantity = Math.trunc(Number(stock?.qty ?? 0));
    }

    const received = await this.db.get<{ qty: number }>(
      `SELECT COALESCE(SUM(quantity_change), 0) AS qty FROM stock_movements
       WHERE shop_id = ? AND product_id = ? AND quantity_change > 0`,
      row.shop_id,
      row.id,
    );
    const totalReceivedQuantity = Math.trunc(Number(received?.qty ?? 0));

    return {
      id: row.id,
      shopId: row.shop_id,
      categoryId: row.category_id,
      name: row.name,
      sku: row.sku,
      sellingPricePaise: row.selling_price_paise,
      isActive: row.is_active === 1,
      isPharmacy: row.is_pharmacy === 1,
      gstRatePercent: Number(row.gst_rate_percent),
      hsnCode: row.hsn_code ?? null,
      packSize: row.pack_size ?? null,
      unitsPerPack: row.units_per_pack ?? null,
      unitSellingPricePaise: row.unit_selling_price_paise ?? null,
      barcodes: barcodes.map((b) => b.barcode),
      availableQuantity,
      totalReceivedQuantity,
      ...(medicine ? { medicine } : {}),
      ...(earliestBatch
        ? {
            batchNumber: earliestBatch.batch_number,
            expiryDate: earliestBatch.expiry_date,
            mrpPaise: Number(earliestBatch.mrp_paise),
          }
        : {}),
      // Coherent-set rule: only surface the batch's strip/tablet pricing when the batch
      // itself has a complete set (unitsPerPack + sellingPricePaise + unitSellingPricePaise).
      // A batch missing any of these must never be mixed with the product-level fields above
      // — callers fall back to the product-level set as a whole instead.
      ...(earliestBatch && earliestBatch.units_per_pack != null && earliestBatch.unit_selling_price_paise != null
        ? {
            batchSellingPricePaise: Number(earliestBatch.selling_price_paise),
            batchUnitsPerPack: Math.trunc(Number(earliestBatch.units_per_pack)),
            batchUnitSellingPricePaise: Number(earliestBatch.unit_selling_price_paise),
          }
        : {}),
      ...(earliestBatch ? { catalogBatch: toCatalogBatch(earliestBatch) } : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /**
   * In-stock batches for the Barcode Labels screen. Read-only: a missing label code stays
   * null until `assignLabelBarcodes` runs for the batches the operator actually prints.
   */
  async listLabelBatches(shopId: string): Promise<LabelBatchView[]> {
    const rows = await this.db.all<{
      batch_id: string;
      batch_number: string;
      expiry_date: string;
      mrp_paise: number | string;
      units_per_pack: number | null;
      quantity: number | string;
      label_barcode: string | null;
      product_id: string;
      product_name: string;
    }>(
      `SELECT b.id AS batch_id, b.batch_number, b.expiry_date, b.mrp_paise, b.units_per_pack,
              b.quantity, b.label_barcode, p.id AS product_id, p.name AS product_name
       FROM product_batches b
       JOIN products p ON p.id = b.product_id AND p.shop_id = b.shop_id
       WHERE b.shop_id = ? AND b.quantity > 0 AND p.is_active = 1
       ORDER BY p.name, b.expiry_date, b.batch_number`,
      shopId,
    );

    return rows.map((row) => ({
      productId: row.product_id,
      productName: row.product_name,
      batchId: row.batch_id,
      batchNumber: row.batch_number,
      expiryDate: row.expiry_date,
      mrpPaise: Number(row.mrp_paise),
      unitsPerPack: row.units_per_pack == null ? null : Math.trunc(Number(row.units_per_pack)),
      quantity: Math.trunc(Number(row.quantity)),
      labelBarcode: row.label_barcode,
    }));
  }

  /**
   * Assigns an NXB code to each of these batches that does not have one yet.
   * Every id must be a batch of this shop; a foreign id throws NOT_FOUND.
   */
  async assignLabelBarcodes(
    shopId: string,
    batchIds: string[],
  ): Promise<Array<{ batchId: string; labelBarcode: string }>> {
    const unique = [...new Set(batchIds)];
    const placeholders = unique.map(() => '?').join(', ');
    const rows = await this.db.all<{ id: string; label_barcode: string | null }>(
      `SELECT id, label_barcode FROM product_batches
       WHERE shop_id = ? AND id IN (${placeholders})`,
      shopId,
      ...unique,
    );
    if (rows.length !== unique.length) throw new Error('NOT_FOUND:batch');

    const assigned: Array<{ batchId: string; labelBarcode: string }> = [];
    for (const row of rows) {
      const labelBarcode = row.label_barcode ?? (await this.assignLabelBarcode(shopId, row.id));
      assigned.push({ batchId: row.id, labelBarcode });
    }
    return assigned;
  }

  private async assignLabelBarcode(shopId: string, batchId: string): Promise<string> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = `NXB${String(randomInt(0, 1_000_000)).padStart(6, '0')}`;
      const taken = await this.db.get<{ ok: number }>(
        `SELECT 1 AS ok FROM product_batches WHERE label_barcode = ?
         UNION ALL SELECT 1 FROM product_barcodes WHERE barcode = ?
         UNION ALL SELECT 1 FROM product_qrcodes WHERE qrcode = ?
         LIMIT 1`,
        code,
        code,
        code,
      );
      if (taken) continue;
      try {
        const result = await this.db.run(
          `UPDATE product_batches
           SET label_barcode = ?, updated_at = ?
           WHERE id = ? AND shop_id = ? AND label_barcode IS NULL`,
          code,
          new Date().toISOString(),
          batchId,
          shopId,
        );
        if (result.changes === 1) return code;
      } catch (err: unknown) {
        if (!isDuplicateKeyError(err, 'label_barcode')) throw err;
        continue;
      }
      const existing = await this.db.get<{ label_barcode: string | null }>(
        'SELECT label_barcode FROM product_batches WHERE id = ? AND shop_id = ?',
        batchId,
        shopId,
      );
      if (existing?.label_barcode) return existing.label_barcode;
    }
    throw new Error('CONFLICT:could not assign a label barcode');
  }

  /** Overlay a label-barcode hit onto a hydrated product so the cart pins that batch. */
  private async pinProductToBatch(product: Product, batch: LabelBatchPinRow): Promise<Product> {
    const today = new Date().toISOString().slice(0, 10);
    const ledger = await this.db.get<{ qty: number | string }>(
      `SELECT COALESCE(quantity, 0) AS qty FROM inventory_balances
       WHERE shop_id = ? AND product_id = ?`,
      product.shopId,
      product.id,
    );
    const batchQty = Math.trunc(Number(batch.quantity));
    const sellable = batch.expiry_date >= today ? batchQty : 0;
    const ledgerQuantity = Math.trunc(Number(ledger?.qty ?? 0));
    const unitsPerPack = batch.units_per_pack == null ? null : Math.trunc(Number(batch.units_per_pack));
    const unitSelling = batch.unit_selling_price_paise == null ? null : Number(batch.unit_selling_price_paise);
    const coherent = unitsPerPack != null && unitSelling != null;
    return {
      ...product,
      pinnedBatchId: batch.id,
      batchNumber: batch.batch_number,
      expiryDate: batch.expiry_date,
      mrpPaise: Number(batch.mrp_paise),
      availableQuantity: Math.min(sellable, ledgerQuantity),
      batchSellingPricePaise: coherent ? Number(batch.selling_price_paise) : null,
      batchUnitsPerPack: coherent ? unitsPerPack : null,
      batchUnitSellingPricePaise: coherent ? unitSelling : null,
      catalogBatch: toCatalogBatch(batch),
    };
  }
}

function toCatalogBatch(batch: {
  batch_number: string;
  expiry_date: string;
  mrp_paise: number | string;
  selling_price_paise: number | string;
  units_per_pack: number | null;
  mrp_pack_paise?: number | string | null;
  quantity: number | string;
}): CatalogStockBatch {
  return {
    batchNumber: batch.batch_number,
    expiryDate: batch.expiry_date,
    mrpPaise: Number(batch.mrp_paise),
    mrpPackPaise: batch.mrp_pack_paise == null ? null : Number(batch.mrp_pack_paise),
    unitsPerPack: batch.units_per_pack == null ? null : Math.trunc(Number(batch.units_per_pack)),
    sellingPricePaise: Number(batch.selling_price_paise),
    quantity: Math.trunc(Number(batch.quantity)),
  };
}

function mapCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    shopId: row.shop_id,
    name: row.name,
    parentId: row.parent_id,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapBatch(row: BatchRow): ProductBatch {
  return {
    id: row.id,
    productId: row.product_id,
    batchNumber: row.batch_number,
    expiryDate: row.expiry_date,
    purchasePricePaise: row.purchase_price_paise,
    sellingPricePaise: row.selling_price_paise,
    mrpPaise: row.mrp_paise,
    quantity: row.quantity,
    unitsPerPack: row.units_per_pack ?? null,
    unitSellingPricePaise: row.unit_selling_price_paise ?? null,
    // BIGINT can arrive from mysql2 as a string; NULL stays NULL.
    originalAmountPaise: row.original_amount_paise == null ? null : Number(row.original_amount_paise),
    originalBaseQuantity: row.original_base_quantity == null ? null : Number(row.original_base_quantity),
    mrpPackPaise: row.mrp_pack_paise == null ? null : Number(row.mrp_pack_paise),
    purchasePricePackPaise: row.purchase_price_pack_paise == null ? null : Number(row.purchase_price_pack_paise),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
