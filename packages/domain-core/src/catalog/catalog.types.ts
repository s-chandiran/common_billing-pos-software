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
  barcodes: string[];
  medicine?: MedicineDetails;
  /** Earliest-expiry, non-expired batch info — populated for pharmacy products on search/lookup. */
  batchNumber?: string | null;
  expiryDate?: string | null;
  mrpPaise?: Paise | null;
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

export interface ProductBatch {
  id: string;
  productId: string;
  batchNumber: string;
  expiryDate: string;
  purchasePricePaise: Paise;
  sellingPricePaise: Paise;
  mrpPaise: Paise;
  quantity: number;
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
}

export interface CreateBatchInput {
  productId: string;
  batchNumber: string;
  expiryDate: string;
  purchasePricePaise: Paise;
  sellingPricePaise: Paise;
  mrpPaise: Paise;
  quantity: number;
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
        'name' | 'sku' | 'categoryId' | 'sellingPricePaise' | 'isActive' | 'gstRatePercent' | 'hsnCode' | 'packSize'
      >
    >,
    updatedAt: string,
  ): Promise<Product | null>;
  findProduct(shopId: string, id: string): Promise<Product | null>;
  findProductByName(shopId: string, name: string): Promise<Product | null>;
  listProducts(shopId: string, limit?: number): Promise<Product[]>;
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
}
