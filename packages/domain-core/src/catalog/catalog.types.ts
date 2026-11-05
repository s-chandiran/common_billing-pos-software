import type { Paise } from '@retail-pos/shared-types';

export interface Category {
  id: string;
  shopId: string;
  name: string;
  parentId: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type DrugSchedule = 'NONE' | 'H' | 'H1' | 'X';

/** Which name pattern a single product-search query used. */
export type ProductNameMatch = 'PREFIX' | 'CONTAINS';

/**
 * How a product search was satisfied. A barcode/QR lookup is an identity lookup and never
 * participates in the PREFIX → CONTAINS fallback.
 *
 * Mirrored (deliberately, as a parallel contract) by `ProductMatchMode` in
 * `apps/web/src/api/pos-api.ts` — apps/web may not import domain-core. Keep the unions identical.
 */
export type ProductMatchMode = 'BARCODE' | ProductNameMatch;

export interface ProductSearchOutcome {
  products: Product[];
  matchMode: ProductMatchMode;
}

export interface MedicineDetails {
  genericName: string | null;
  manufacturer: string | null;
  composition: string | null;
  prescriptionRequired: boolean;
  drugSchedule: DrugSchedule;
}

export interface Product {
  id: string;
  shopId: string;
  categoryId: string | null;
  name: string;
  sku: string | null;
  sellingPricePaise: Paise;
  isActive: boolean;
  isPharmacy: boolean;
  gstRatePercent: number;
  hsnCode: string | null;
  packSize: string | null;
  /** Numeric tablets-per-strip, independent of the display label `packSize`. Null when strip pricing is not set. */
  unitsPerPack: number | null;
  /** Per-tablet selling price. May differ from sellingPricePaise / unitsPerPack — only the initial default is derived that way; once edited it is stored independently. */
  unitSellingPricePaise: Paise | null;
  barcodes: string[];
  /**
   * Set only when the lookup matched `product_batches.label_barcode`. The batch fields
   * on this product are that batch, and a sale of it must send this id so checkout does
   * not fall through to earliest-expiry. Absent on a normal product-barcode or name hit.
   */
  pinnedBatchId?: string;
  medicine?: MedicineDetails;
  /** Earliest-expiry, non-expired batch info — populated for pharmacy products on search/lookup. */
  batchNumber?: string | null;
  expiryDate?: string | null;
  mrpPaise?: Paise | null;
  /**
   * Earliest-batch strip/tablet pricing, present only when that batch has a COHERENT set
   * (unitsPerPack + sellingPricePaise + unitSellingPricePaise all set — see the batch-over-
   * product resolution rule in docs/BUSINESS_RULES.md). Never mix these with the product-level
   * unitsPerPack/unitSellingPricePaise fields above — when absent, callers fall back to the
   * complete product-level set instead, never a partial mix of batch + product fields.
   */
  batchSellingPricePaise?: Paise | null;
  batchUnitsPerPack?: number | null;
  batchUnitSellingPricePaise?: Paise | null;
  /**
   * Display snapshot of the earliest sellable batch (or the pinned label batch).
   * Inventory uses this for Pack, expiry, MRP, ex-GST selling price, and strip qty.
   * It is not the coherent-set used by checkout — those fields stay above.
   */
  catalogBatch?: CatalogStockBatch | null;
  /**
   * Units that checkout can actually sell right now.
   * Pharmacy: sum of non-expired batch quantities. Other products: inventory_balances.
   */
  availableQuantity?: number;
  /**
   * Lifetime units ever added to stock (sum of positive stock_movements —
   * opening stock, purchases, adjustments in, transfers in, sale returns).
   * Compare against availableQuantity to see how much has been sold/used.
   */
  totalReceivedQuantity?: number;
  createdAt: string;
  updatedAt: string;
}

/** Inventory-list snapshot of one batch. Display only; checkout must not read it. */
export interface CatalogStockBatch {
  /** The batch this catalog row summarises (earliest-expiring sellable batch). */
  batchNumber?: string;
  expiryDate: string;
  /** Per tablet, same storage as product_batches.mrp_paise. */
  mrpPaise: Paise;
  /** Exact strip MRP (migration 065); null on older batches — see ProductBatch.mrpPackPaise. */
  mrpPackPaise?: Paise | null;
  unitsPerPack: number | null;
  /** Whole-strip ex-GST selling price, same figure as the batch grid. */
  sellingPricePaise: Paise;
  quantity: number;
}

export interface ProductBatch {
  id: string;
  productId: string;
  batchNumber: string;
  expiryDate: string;
  purchasePricePaise: Paise;
  sellingPricePaise: Paise;
  mrpPaise: Paise;
  quantity: number;
  /** Numeric tablets-per-strip for this batch. Null when strip pricing is not set. */
  unitsPerPack: number | null;
  /** Per-tablet selling price for this batch. See Product.unitSellingPricePaise for the independence rule. */
  unitSellingPricePaise: Paise | null;
  /** Exact ex-GST amount of the purchase line this batch was created from (migration 054), and
   *  the base-unit quantity it covered. Null for older or topped-up batches. Display code must
   *  use these instead of `purchasePricePaise × quantity`, which is a rounded per-unit figure. */
  originalAmountPaise: Paise | null;
  originalBaseQuantity: number | null;
  /** Exact whole-pack (strip) MRP and purchase rate as invoiced (migration 065). Null for batches
   *  stocked before 065, or after a purchase-price edit — callers fall back to the rounded
   *  per-tablet figure × unitsPerPack and must show it as an estimate (pricing-engine.md R6). */
  mrpPackPaise: Paise | null;
  purchasePricePackPaise: Paise | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCategoryInput {
  shopId: string;
  name: string;
  parentId?: string | null;
}

export interface CreateProductInput {
  shopId: string;
  categoryId?: string | null;
  name: string;
  sku?: string | null;
  sellingPricePaise: Paise;
  barcodes?: string[];
  isPharmacy?: boolean;
  medicine?: MedicineDetails;
  hsnCode?: string | null;
  packSize?: string | null;
  gstRatePercent?: number;
  unitsPerPack?: number | null;
  unitSellingPricePaise?: Paise | null;
}

export interface CreateBatchInput {
  productId: string;
  batchNumber: string;
  expiryDate: string;
  purchasePricePaise: Paise;
  sellingPricePaise: Paise;
  mrpPaise: Paise;
  quantity: number;
  unitsPerPack?: number | null;
  unitSellingPricePaise?: Paise | null;
}

export interface PharmacyImportLineInput {
  name: string;
  batchNumber: string;
  expiryDate: string;
  mrpPaise: Paise;
  purchasePricePaise: Paise;
  sellingPricePaise?: Paise;
  quantity: number;
  freeQuantity?: number;
  hsnCode?: string | null;
  packSize?: string | null;
  /** Tablets per strip. `mrpPaise` is the whole-strip MRP and is stored per tablet. */
  unitsPerPack?: number | null;
  gstRatePercent?: number;
}

export type PharmacyImportAction = 'product_created' | 'batch_added' | 'batch_topped_up' | 'failed';

export interface PharmacyImportLineResult {
  lineIndex: number;
  name: string;
  batchNumber: string;
  action: PharmacyImportAction;
  productId?: string;
  barcode?: string;
  error?: string;
}

export interface PharmacyImportSummary {
  linesProcessed: number;
  productsCreated: number;
  batchesAdded: number;
  batchesToppedUp: number;
  failed: number;
  results: PharmacyImportLineResult[];
}

export interface CatalogRepository {
  createCategory(input: CreateCategoryInput & { id: string; createdAt: string; updatedAt: string }): Promise<Category>;
  listCategories(shopId: string): Promise<Category[]>;
  findCategory(shopId: string, id: string): Promise<Category | null>;

  createProduct(input: CreateProductInput & { id: string; createdAt: string; updatedAt: string }): Promise<Product>;
  updateProduct(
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
  ): Promise<Product | null>;
  findProduct(shopId: string, id: string): Promise<Product | null>;
  findProductByName(shopId: string, name: string): Promise<Product | null>;
  /** Active products, one page. `q` is a contains-match on name, HSN, batch number, product
   *  barcode, or batch label barcode. Blank `q` is the full active catalog. */
  listProducts(
    shopId: string,
    query?: { limit?: number; offset?: number; q?: string },
  ): Promise<{ products: Product[]; total: number }>;
  /**
   * Runs exactly one query per call. `match` picks the name pattern: 'PREFIX' (default) for
   * `name LIKE 'term%'`, 'CONTAINS' for `name LIKE '%term%'`. Deciding whether to run the
   * second pass is CatalogService's job, never the repository's.
   */
  searchProducts(
    shopId: string,
    query: { q?: string; barcode?: string; limit?: number; match?: ProductNameMatch },
  ): Promise<Product[]>;
  listBarcodes(shopId: string): Promise<string[]>;
  addProductBarcode(productId: string, barcode: string, createdAt: string): Promise<void>;

  createBatch(input: CreateBatchInput & { id: string; createdAt: string; updatedAt: string }): Promise<ProductBatch>;
  listBatches(productId: string): Promise<ProductBatch[]>;
  findBatch(id: string): Promise<ProductBatch | null>;
  incrementBatchQuantity(id: string, delta: number, updatedAt: string): Promise<ProductBatch>;
  /**
   * Updates a batch's descriptive/pricing fields only — never `quantity`, which moves
   * exclusively through `recordStockMovement` (see `incrementBatchQuantity`). Returns null
   * when the batch doesn't exist for that shop/product (a foreign id, never another
   * pharmacy's batch).
   */
  updateBatch(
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
      >
    >,
    updatedAt: string,
  ): Promise<ProductBatch | null>;
}
