export type PurchaseInvoiceStatus = 'REVIEW' | 'CONFIRMED' | 'FAILED';
export type PurchaseMatchStatus = 'MATCHED' | 'UNMATCHED' | 'NEW' | 'SKIPPED';
export type PurchaseParseStatus = 'OK' | 'REVIEW_REQUIRED';

export interface PurchaseInvoiceRecord {
  id: string;
  shopId: string;
  billNo: string;
  billDate: string;
  supplierName: string;
  supplierGst: string | null;
  buyerGst: string | null;
  fileName: string;
  filePath: string;
  status: PurchaseInvoiceStatus;
  totalItems: number;
  subtotalPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  grandTotalPaise: number;
  /** Whole-invoice discount entered by the reviewer. 0 when none. */
  billDiscountPaise: number;
  /** "Total printed on the bill" — defaults to grandTotalPaise - billDiscountPaise, overridable. */
  netAmountPaise: number;
  validationWarnings: string[];
  createdAt: string;
  createdBy: string;
  confirmedAt: string | null;
  confirmedBy: string | null;
  failedReason: string | null;
}

export interface PurchaseInvoiceItemRecord {
  id: string;
  invoiceId: string;
  sNo: number;
  hsnCode: string | null;
  productName: string;
  batchNo: string;
  expDate: string;
  mrpPaise: number;
  saleRatePaise: number;
  purchaseCostPaise: number | null;
  costPerBaseUnitPaise: number | null;
  sellingPricePaise: number | null;
  /** Per-tablet ("Tablet Price") value. Defaults from sellingPricePaise/packSize on the
   *  review screen until a reviewer edits it, then is stored independently — see
   *  docs/BUSINESS_RULES.md § strip/tablet pricing. */
  unitSellingPricePaise: number | null;
  quantity: number;
  purchaseUnit: string | null;
  packSize: number | null;
  baseUnit: string | null;
  baseQuantity: number | null;
  amountPaise: number;
  taxablePaise: number;
  cgstPercent: number;
  cgstPaise: number;
  sgstPercent: number;
  sgstPaise: number;
  igstPercent: number;
  igstPaise: number;
  sourceCells: Record<string, string> | null;
  totalPaise: number;
  productId: string | null;
  matchStatus: PurchaseMatchStatus;
  parseStatus: PurchaseParseStatus;
  // Informational only (migration 039) — never fed into purchaseCostPaise/sellingPricePaise
  // arithmetic; the reviewer still sets Purchase Cost directly.
  freeQty: number | null;
  scheme: string | null;
  schemePercent: number | null;
  discountPercent: number | null;
  /** Reviewer-typed barcode override for a NEW-match manual row. Consumed once at Confirm to
   *  seed product_barcodes; ignored for MATCHED rows, which keep their existing product's barcode. */
  barcodeValue: string | null;
  /** True when this row was added by hand on the Review screen rather than parsed from the PDF. */
  isManual: boolean;
  // Snapshot of the linked `products` row, taken when productId was set (migration 022).
  // Read-only and server-derived: never accepted from a client patch, so these fields are
  // deliberately absent from InsertInvoiceItemInput / ItemPatch / ConfirmItemInput.
  // All null when the item is UNMATCHED or SKIPPED.
  productSku: string | null;
  productCategoryId: string | null;
  productSellingPricePaise: number | null;
  productIsActive: boolean | null;
  productIsPharmacy: boolean | null;
  productGstRatePercent: number | null;
  productHsnCode: string | null;
  /** products.pack_size — a human label like "10 TAB", not the numeric packSize above. */
  productPackLabel: string | null;
  /** products.name — the catalog name, as opposed to `productName` above, which is the
   *  vendor's text parsed off the invoice PDF. */
  productCatalogName: string | null;
  // Code links (migration 023). Unlike the snapshot columns above these are live foreign keys
  // into product_barcodes / product_qrcodes, so the value they resolve to can change later.
  // Null when the item is unmatched, or when the product has no code of that kind.
  barcodeId: string | null;
  qrcodeId: string | null;
}

export interface ProductNameRow {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
}

export interface InsertInvoiceInput {
  id: string;
  shopId: string;
  billNo: string;
  billDate: string;
  supplierName: string;
  supplierGst: string;
  buyerGst: string;
  fileName: string;
  filePath: string;
  status: PurchaseInvoiceStatus;
  totalItems: number;
  subtotalPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  grandTotalPaise: number;
  billDiscountPaise: number;
  netAmountPaise: number;
  validationWarnings: string[];
  createdAt: string;
  createdBy: string;
  failedReason?: string | null;
}

export interface InsertInvoiceItemInput {
  id: string;
  invoiceId: string;
  sNo: number;
  hsnCode: string;
  productName: string;
  batchNo: string;
  expDate: string;
  mrpPaise: number;
  saleRatePaise: number;
  purchaseCostPaise: number | null;
  quantity: number;
  amountPaise: number;
  taxablePaise: number;
  cgstPercent: number;
  cgstPaise: number;
  sgstPercent: number;
  sgstPaise: number;
  igstPercent: number;
  igstPaise: number;
  sourceCells: Record<string, string> | null;
  totalPaise: number;
  productId: string | null;
  matchStatus: PurchaseMatchStatus;
  parseStatus: PurchaseParseStatus;
  freeQty: number | null;
  scheme: string | null;
  schemePercent: number | null;
  discountPercent: number | null;
  barcodeValue: string | null;
  isManual: boolean;
}

export interface ItemPatch {
  id: string;
  productId: string | null;
  matchStatus: PurchaseMatchStatus;
  productName: string;
  hsnCode: string | null;
  batchNo: string;
  expDate: string;
  mrpPaise: number;
  saleRatePaise: number;
  cgstPercent: number;
  sgstPercent: number;
  /** Interstate purchases only — mutually exclusive with cgstPercent/sgstPercent on a given row. */
  igstPercent: number;
  purchaseCostPaise: number | null;
  quantity: number;
  purchaseUnit: string | null;
  packSize: number | null;
  baseUnit: string | null;
  baseQuantity: number | null;
  sellingPricePaise: number | null;
  unitSellingPricePaise: number | null;
  parseStatus: PurchaseParseStatus;
  freeQty: number | null;
  scheme: string | null;
  schemePercent: number | null;
  discountPercent: number | null;
  barcodeValue: string | null;
}

export interface ConfirmItemInput {
  id: string;
  /** The invoice's own line number — used only to name the line in an error message
   *  (confirmWithin()'s per-item catch), never as a lookup key. */
  sNo: number;
  productId: string | null;
  matchStatus: 'MATCHED' | 'NEW';
  productName: string;
  hsnCode: string | null;
  batchNo: string;
  expDate: string;
  mrpPaise: number;
  purchaseCostPaise: number;
  sellingPricePaise: number;
  unitSellingPricePaise: number | null;
  quantity: number;
  purchaseUnit: string;
  packSize: number;
  baseUnit: string;
  /** Line amount in paise. Strip rows divide this by tablet quantity for unit cost.
   *  The amount itself is not rewritten. */
  amountPaise: number;
  cgstPercent: number;
  sgstPercent: number;
  /** Interstate purchases only — mutually exclusive with cgstPercent/sgstPercent on a given row. */
  igstPercent: number;
  /** Manual-add only: overrides the auto-generated barcode for a NEW-match product.
   *  Ignored for MATCHED, which keeps its existing product's barcode. */
  barcodeValue: string | null;
}

export interface ConfirmSummary {
  productsCreated: number;
  batchesCreated: number;
  batchesUpdated: number;
}
