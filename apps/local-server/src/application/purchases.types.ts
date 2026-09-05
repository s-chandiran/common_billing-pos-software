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
  totalPaise: number;
  productId: string | null;
  matchStatus: PurchaseMatchStatus;
  parseStatus: PurchaseParseStatus;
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
  totalPaise: number;
  productId: string | null;
  matchStatus: PurchaseMatchStatus;
  parseStatus: PurchaseParseStatus;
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
  purchaseCostPaise: number | null;
  quantity: number;
  purchaseUnit: string | null;
  packSize: number | null;
  baseUnit: string | null;
  baseQuantity: number | null;
  sellingPricePaise: number | null;
  parseStatus: PurchaseParseStatus;
}

export interface ConfirmItemInput {
  id: string;
  productId: string | null;
  matchStatus: 'MATCHED' | 'NEW';
  productName: string;
  hsnCode: string | null;
  batchNo: string;
  expDate: string;
  mrpPaise: number;
  purchaseCostPaise: number;
  sellingPricePaise: number;
  quantity: number;
  purchaseUnit: string;
  packSize: number;
  baseUnit: string;
  cgstPercent: number;
  sgstPercent: number;
}

export interface ConfirmSummary {
  productsCreated: number;
  batchesCreated: number;
  batchesUpdated: number;
}
