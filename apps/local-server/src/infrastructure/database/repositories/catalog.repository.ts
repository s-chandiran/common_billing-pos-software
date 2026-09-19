import type {
  CatalogRepository,
  Category,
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
  created_at: string;
  updated_at: string;
};

type BatchRow = {
  id: string;
  product_id: string;
  batch_number: string;
  expiry_date: string;
  purchase_price_paise: number;
  selling_price_paise: number;
  mrp_paise: number;
  quantity: number;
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
          `INSERT INTO products (id, shop_id, category_id, name, sku, selling_price_paise, is_active, is_pharmacy, gst_rate_percent, hsn_code, pack_size, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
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
          input.createdAt,
          input.updatedAt,
        );

        for (const barcode of input.barcodes ?? []) {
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
        'name' | 'sku' | 'categoryId' | 'sellingPricePaise' | 'isActive' | 'gstRatePercent' | 'hsnCode' | 'packSize'
      >
    >,
    updatedAt: string,
  ): Promise<Product | null> {
    const existing = await this.findProduct(shopId, id);
    if (!existing) return null;

    await this.db.run(
      `UPDATE products SET name = ?, sku = ?, category_id = ?, selling_price_paise = ?, is_active = ?, gst_rate_percent = ?, hsn_code = ?, pack_size = ?, updated_at = ?
       WHERE id = ? AND shop_id = ?`,
      patch.name ?? existing.name,
      patch.sku !== undefined ? patch.sku : existing.sku,
      patch.categoryId !== undefined ? patch.categoryId : existing.categoryId,
      patch.sellingPricePaise ?? existing.sellingPricePaise,
      patch.isActive !== undefined ? (patch.isActive ? 1 : 0) : existing.isActive ? 1 : 0,
      patch.gstRatePercent ?? existing.gstRatePercent,
      patch.hsnCode !== undefined ? patch.hsnCode : existing.hsnCode,
      patch.packSize !== undefined ? patch.packSize : existing.packSize,
      updatedAt,
      id,
      shopId,
    );

    return this.findProduct(shopId, id);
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

  async listProducts(shopId: string, limit = 50): Promise<Product[]> {
    const rows = await this.db.all<ProductRow>(
      `SELECT * FROM products
       WHERE shop_id = ? AND is_active = 1
       ORDER BY name LIMIT ?`,
      shopId,
      limit,
    );

    return Promise.all(rows.map((r) => this.hydrateProduct(r)));
  }

  async searchProducts(
    shopId: string,
    query: { q?: string; barcode?: string; limit?: number; match?: ProductNameMatch },
  ): Promise<Product[]> {
    const limit = query.limit ?? 50;

    if (query.barcode) {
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
      `SELECT * FROM products
       WHERE shop_id = ? AND is_active = 1 AND name LIKE ? ESCAPE '\\\\'
       ORDER BY name LIMIT ?`,
      shopId,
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
            purchase_price_paise, selling_price_paise, mrp_paise, quantity, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
          input.id,
          product.shop_id,
          input.productId,
          input.batchNumber,
          input.expiryDate,
          input.purchasePricePaise,
          input.sellingPricePaise,
          input.mrpPaise,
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
    let earliestBatch: { batch_number: string; expiry_date: string; mrp_paise: number } | undefined;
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
        mrp_paise: number;
      }>(
        `SELECT batch_number, expiry_date, mrp_paise FROM product_batches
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
      barcodes: barcodes.map((b) => b.barcode),
      availableQuantity,
      totalReceivedQuantity,
      ...(medicine ? { medicine } : {}),
      ...(earliestBatch
        ? {
            batchNumber: earliestBatch.batch_number,
            expiryDate: earliestBatch.expiry_date,
            mrpPaise: earliestBatch.mrp_paise,
          }
        : {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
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
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
