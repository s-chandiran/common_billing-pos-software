import { apiRequest, apiRequestBlob, apiRequestWithMeta, apiUpload } from './client.js';

export interface LoginResult {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
  user: {
    id: string;
    username: string;
    displayName: string;
    roleName: string;
    permissions: string[];
  };
  tenant: {
    id: string;
    code: string;
    displayName: string;
  };
  shop: {
    id: string;
  };
  /** Resolved server-side from the user's shop; null when the shop has no
   *  active terminal, in which case POST /v1/sales returns NO_ACTIVE_TERMINAL. */
  terminal: {
    id: string;
    name: string;
  } | null;
  licenseWarning?: {
    daysRemaining: number;
    message: string;
  };
}

export interface ProductSearchResult {
  id: string;
  name: string;
  sellingPricePaise: number;
  barcodes: string[];
  isPharmacy: boolean;
  gstRatePercent: number;
  batchNumber?: string | null;
  expiryDate?: string | null;
  mrpPaise?: number | null;
  availableQuantity?: number;
}

export interface SaleResult {
  id: string;
  invoiceNumber: string;
  clientTransactionId: string;
  status: string;
  subtotalPaise: number;
  totalPaise: number;
  mrpTotalPaise: number;
  items: Array<{
    id: string;
    productId: string;
    productName: string;
    batchId: string | null;
    batchNumber: string | null;
    expiryDate: string | null;
    quantity: number;
    unitPricePaise: number;
    lineTotalPaise: number;
    mrpPaise: number;
    cgstRatePercent: number;
    cgstPaise: number;
    sgstRatePercent: number;
    sgstPaise: number;
  }>;
  payments: Array<{ method: string; amountPaise: number }>;
  createdAt: string;
}

/**
 * Print-header configuration (Shop Settings → Print Header). Mirrors the server's
 * `ReceiptHeaderConfig` in local-server/src/infrastructure/receipt/header-config.ts;
 * the API always returns every field filled in, defaults included.
 */
export interface ReceiptHeaderConfig {
  tagline: string | null;
  email: string | null;
  website: string | null;
  documentTitle: string | null;
  footerNote: string | null;
  alignment: 'left' | 'center';
  showLogo: boolean;
  showAddress: boolean;
  showPhone: boolean;
  showEmail: boolean;
  showWebsite: boolean;
  showGst: boolean;
  showDrugLicense: boolean;
  showPatientBlock: boolean;
}

export interface ShopSettings {
  id: string;
  name: string;
  businessType: string;
  taxConfig: { defaultTaxPercent: number };
  invoicePrefix: string;
  address: string | null;
  phone: string | null;
  gstNumber: string | null;
  drugLicenseNumber: string | null;
  logoPath: string | null;
  receiptHeader: ReceiptHeaderConfig;
}

export interface DashboardTrendPoint {
  date: string;
  saleCount: number;
  revenuePaise: number;
  /** Units sold that day. */
  itemCount: number;
}

export interface DashboardTopProduct {
  name: string;
  quantity: number;
  revenuePaise: number;
}

export interface DashboardPaymentMethod {
  method: string;
  transactionCount: number;
  revenuePaise: number;
}

/** `CRITICAL` when quantity is at or below half the shop's low-stock threshold. */
export type DashboardStockStatus = 'CRITICAL' | 'LOW';

export interface DashboardLowStockItem {
  productId: string;
  name: string;
  quantity: number;
  status: DashboardStockStatus;
}

export interface DashboardExpiryItem {
  productId: string;
  name: string;
  batchNumber: string;
  expiryDate: string;
  /** Calendar days until expiry in shop time: -1 yesterday, 0 today, 1 tomorrow. */
  daysLeft: number;
  quantity: number;
}

/** Counts are distinct products; `items` are individual batches. */
export interface DashboardExpiry {
  expiredCount: number;
  within7Count: number;
  within30Count: number;
  items: DashboardExpiryItem[];
}

export interface DashboardRecentSale {
  id: string;
  invoiceNumber: string;
  totalPaise: number;
  createdAt: string;
  /** `'SPLIT'` for a bill settled with mixed tenders, `null` when unpaid. */
  paymentMethod: string | null;
}

export interface DashboardAnalytics {
  todaysSaleCount: number;
  todaysRevenuePaise: number;
  totalProducts: number;
  lowStockCount: number;
  criticalStockCount: number;
  lowStockThreshold: number;
  inventoryValuePaise: number;
  trend: DashboardTrendPoint[];
  topProducts: DashboardTopProduct[];
  paymentMethods: DashboardPaymentMethod[];
  lowStockItems: DashboardLowStockItem[];
  expiry: DashboardExpiry;
  recentSales: DashboardRecentSale[];
}

export interface UpdateShopSettingsInput {
  name?: string;
  address?: string | null;
  phone?: string | null;
  gstNumber?: string | null;
  drugLicenseNumber?: string | null;
  invoicePrefix?: string;
  /** Partial: only the keys sent are changed, the rest keep their stored value. */
  receiptHeader?: Partial<ReceiptHeaderConfig>;
}

export function login(tenantCode: string, username: string, password: string) {
  return apiRequest<LoginResult>('/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify(tenantCode ? { tenantCode, username, password } : { username, password }),
  });
}

export interface SignupInput {
  tenantCode: string;
  displayName: string;
  adminUsername: string;
  adminPassword: string;
  contactName?: string | undefined;
  contactPhone?: string | undefined;
  contactEmail?: string | undefined;
}

/** Self-service pharmacy signup — returns the same shape as login() since the
 *  new pharmacy is logged straight in on success. */
export function signup(input: SignupInput) {
  return apiRequest<LoginResult>('/v1/auth/signup', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/**
 * How the server satisfied a product search. Deliberately a parallel contract to
 * `ProductMatchMode` in `packages/domain-core/src/catalog/catalog.types.ts` — apps/web may not
 * import domain-core (one-way dependency rule). Keep the two unions identical.
 */
export type ProductMatchMode = 'BARCODE' | 'PREFIX' | 'CONTAINS';

export async function searchProducts(
  token: string,
  params: { q?: string; barcode?: string; limit?: number },
): Promise<{ products: ProductSearchResult[]; matchMode: ProductMatchMode }> {
  const usp = new URLSearchParams();
  if (params.q) usp.set('q', params.q);
  if (params.barcode) usp.set('barcode', params.barcode);
  if (params.limit) usp.set('limit', String(params.limit));
  const { data, meta } = await apiRequestWithMeta<
    ProductSearchResult[],
    { matchMode?: ProductMatchMode }
  >(`/v1/products/search?${usp}`, { token });
  return { products: data, matchMode: meta?.matchMode ?? 'PREFIX' };
}

export async function searchByBarcode(token: string, barcode: string) {
  const { products } = await searchProducts(token, { barcode });
  return products;
}

export function createSale(
  token: string,
  payload: {
    clientTransactionId: string;
    items: Array<{ productId: string; quantity: number }>;
    payments: Array<{ method: 'CASH' | 'CARD' | 'UPI'; amountPaise: number }>;
    doctorName?: string;
  },
) {
  return apiRequest<SaleResult>('/v1/sales', {
    method: 'POST',
    token,
    body: JSON.stringify(payload),
  });
}

export function getSettings(token: string) {
  return apiRequest<ShopSettings>('/v1/settings', { token });
}

export function updateSettings(token: string, patch: UpdateShopSettingsInput) {
  return apiRequest<ShopSettings>('/v1/settings', {
    method: 'PUT',
    token,
    body: JSON.stringify(patch),
  });
}

export function uploadShopLogo(token: string, file: File) {
  return apiUpload<ShopSettings>('/v1/settings/logo', token, file);
}

// --- Integration settings (SUPER_ADMIN only) ---------------------------------
//
// Deliberately separate endpoints from /v1/settings above: the server gates these on the
// SUPER_ADMIN role AND the `settings.integrations` permission, because they carry a
// pharmacy's WhatsApp credentials. The shop is taken from the access token on the server
// — there is no shopId to send, and sending one would be rejected by a .strict() schema.

/** A secret setting is never returned as a value. `isSet` says whether one is stored and
 *  `hint` is the last four characters, for display only. */
export type IntegrationSetting =
  | { key: string; isSecret: true; isSet: boolean; hint: string | null }
  | { key: string; isSecret: false; value: unknown };

export type IntegrationGroup = 'whatsapp' | 'notifications';

export interface WhatsappSettingsPatch {
  enabled?: boolean;
  provider?: 'meta_cloud' | null;
  phone_number_id?: string | null;
  access_token?: string | null;
  template_name?: string | null;
  template_lang?: string | null;
  attach_pdf?: boolean;
  graph_version?: string | null;
}

export interface WhatsappTestResult {
  ok: boolean;
  reason?: string;
  providerMessageId?: string | null;
  detail?: string;
}

export function getIntegrationSettings(token: string, group: IntegrationGroup) {
  return apiRequest<IntegrationSetting[]>(`/v1/settings/integrations/${group}`, { token });
}

/** A key omitted from the patch keeps its stored value — which is how the form submits
 *  without the operator re-typing a saved access token. An explicit null clears a key. */
export function updateIntegrationSettings(
  token: string,
  group: IntegrationGroup,
  patch: WhatsappSettingsPatch | Record<string, unknown>,
) {
  return apiRequest<IntegrationSetting[]>(`/v1/settings/integrations/${group}`, {
    method: 'PUT',
    token,
    body: JSON.stringify(patch),
  });
}

/** Explicit recipient, typed by the operator. Never a customer's number. */
export function sendWhatsappTest(token: string, recipient: string) {
  return apiRequest<WhatsappTestResult>('/v1/settings/integrations/whatsapp/test', {
    method: 'POST',
    token,
    body: JSON.stringify({ recipient }),
  });
}

export interface CatalogProduct {
  id: string;
  name: string;
  sku: string | null;
  sellingPricePaise: number;
  isPharmacy: boolean;
  gstRatePercent?: number;
  hsnCode?: string | null;
  packSize?: string | null;
  barcodes: string[];
  /** Units currently sellable (non-expired batch stock for pharmacy, inventory_balances otherwise). */
  availableQuantity?: number;
  /** Lifetime units ever added to stock (purchases, opening stock, adjustments in, returns). */
  totalReceivedQuantity?: number;
}

export interface PharmacyImportLineInput {
  name: string;
  batchNumber: string;
  expiryDate: string;
  mrp: number;
  saleRate: number;
  quantity: number;
  freeQuantity?: number;
  hsnCode?: string;
  packSize?: string;
  gstRatePercent?: number;
}

export interface ProductImportSummary {
  linesProcessed: number;
  productsCreated: number;
  batchesAdded: number;
  batchesToppedUp: number;
  failed: number;
  results: Array<{
    lineIndex: number;
    name: string;
    batchNumber: string;
    action: 'product_created' | 'batch_added' | 'batch_topped_up' | 'failed';
    productId?: string;
    barcode?: string;
    error?: string;
  }>;
}

export interface ProductPdfImportSummary extends ProductImportSummary {
  parseWarnings: string[];
  linesSkipped: number;
  linesFound: number;
}

/** `days` is the analytics window: 1 = today, omitted = the server default of 14. */
export function getDashboardAnalytics(token: string, days?: number) {
  const query = days ? `?days=${days}` : '';
  return apiRequest<DashboardAnalytics>(`/v1/reports/dashboard${query}`, { token });
}

export function listProducts(token: string) {
  return apiRequest<CatalogProduct[]>('/v1/products', { token });
}

export interface ProductBatch {
  id: string;
  productId: string;
  batchNumber: string;
  expiryDate: string;
  purchasePricePaise: number;
  sellingPricePaise: number;
  mrpPaise: number;
  quantity: number;
  createdAt: string;
  updatedAt: string;
}

export function listProductBatches(token: string, productId: string) {
  return apiRequest<ProductBatch[]>(`/v1/products/${productId}/batches`, { token });
}

export interface UpdateProductInput {
  name?: string;
  sku?: string | null;
  categoryId?: string | null;
  sellingPricePaise?: number;
  hsnCode?: string | null;
  packSize?: string | null;
  isActive?: boolean;
}

export function updateProduct(token: string, id: string, patch: UpdateProductInput) {
  return apiRequest<CatalogProduct>(`/v1/products/${id}`, {
    method: 'PATCH',
    token,
    body: JSON.stringify(patch),
  });
}

export function importProducts(token: string, lines: PharmacyImportLineInput[]) {
  return apiRequest<ProductImportSummary>('/v1/products/import', {
    method: 'POST',
    token,
    body: JSON.stringify(lines),
  });
}

export function importProductsFromPdf(token: string, file: File) {
  return apiUpload<ProductPdfImportSummary>('/v1/products/import/pdf', token, file);
}

/** The invoice as a PDF file, for the Download PDF button. */
export function fetchInvoicePdfBlob(token: string, saleId: string): Promise<Blob> {
  return apiRequestBlob(`/v1/sales/${saleId}/invoice.pdf?download=1`, token);
}

/**
 * The printable A4 invoice as HTML — what the Print button prints. Fetched
 * (rather than pointed at with an iframe src) because the API is
 * Bearer-authenticated and an iframe cannot send an Authorization header.
 */
export async function fetchInvoiceHtml(token: string, saleId: string): Promise<string> {
  const blob = await apiRequestBlob(`/v1/sales/${saleId}/invoice.html`, token);
  return blob.text();
}

/** The 80mm thermal-roll slip, for roll printers. Same fetch-then-print path. */
export async function fetchReceiptHtml(token: string, saleId: string): Promise<string> {
  const blob = await apiRequestBlob(`/v1/sales/${saleId}/receipt.html`, token);
  return blob.text();
}

export type SaleStatus = 'COMPLETED' | 'CANCELLED' | 'VOID';

/** One row of the Sales screen's bill list. */
export interface SaleListItem {
  id: string;
  invoiceNumber: string;
  status: SaleStatus;
  createdAt: string;
  totalPaise: number;
  patientName: string | null;
  doctorName: string | null;
  itemCount: number;
  paymentMethods: string[];
}

export interface SaleListResult {
  items: SaleListItem[];
  page: number;
  pageSize: number;
  total: number;
}

export interface SaleListParams {
  q?: string;
  from?: string;
  to?: string;
  status?: SaleStatus;
  page?: number;
  pageSize?: number;
}

export function listSales(token: string, params: SaleListParams = {}) {
  const usp = new URLSearchParams();
  if (params.q) usp.set('q', params.q);
  if (params.from) usp.set('from', params.from);
  if (params.to) usp.set('to', params.to);
  if (params.status) usp.set('status', params.status);
  if (params.page) usp.set('page', String(params.page));
  if (params.pageSize) usp.set('pageSize', String(params.pageSize));
  const query = usp.toString();
  return apiRequest<SaleListResult>(`/v1/sales${query ? `?${query}` : ''}`, { token });
}

export type GenderCode = 'M' | 'F' | 'O';

export interface Customer {
  id: string;
  shopId: string;
  name: string;
  phone: string | null;
  email: string | null;
  age: number | null;
  address: string | null;
  gender: GenderCode | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerInput {
  name: string;
  phone: string;
  email?: string | null;
  age?: number | null;
  address?: string | null;
  gender?: GenderCode | null;
}

export function listCustomers(token: string, params: { q?: string; limit?: number } = {}) {
  const usp = new URLSearchParams();
  if (params.q) usp.set('q', params.q);
  if (params.limit) usp.set('limit', String(params.limit));
  const query = usp.toString();
  return apiRequest<Customer[]>(`/v1/customers${query ? `?${query}` : ''}`, { token });
}

export function createCustomer(token: string, input: CustomerInput) {
  return apiRequest<Customer>('/v1/customers', {
    method: 'POST',
    token,
    body: JSON.stringify(input),
  });
}

export function updateCustomer(token: string, id: string, patch: Partial<CustomerInput>) {
  return apiRequest<Customer>(`/v1/customers/${id}`, {
    method: 'PATCH',
    token,
    body: JSON.stringify(patch),
  });
}

/** Soft delete — the API flips is_active, it does not remove the row. */
export function deleteCustomer(token: string, id: string) {
  return apiRequest<Customer>(`/v1/customers/${id}`, { method: 'DELETE', token });
}

export type PurchaseMatchStatus = 'MATCHED' | 'UNMATCHED' | 'NEW' | 'SKIPPED';
export type PurchaseParseStatus = 'OK' | 'REVIEW_REQUIRED';
export type PurchaseUnit = 'STRIP' | 'BOTTLE' | 'BOX' | 'TUBE' | 'SACHET' | 'UNIT';
export type PurchaseBaseUnit = 'TABLET' | 'ML' | 'G' | 'CAPSULE' | 'UNIT';

export interface PurchaseImportUploadResult {
  importId: string;
  billNo: string;
  billDate: string;
  supplierName: string;
  itemCount: number;
  validationWarnings: string[];
  matchSummary: { matched: number; unmatched: number; created: number; skipped: number };
}

export interface PurchaseInvoiceItemView {
  id: string;
  sNo: number;
  hsnCode: string | null;
  productName: string;
  batchNo: string;
  expDate: string;
  mrpPaise: number;
  saleRatePaise: number;
  purchaseCostPaise: number | null;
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
  matchedProduct: { id: string; name: string; sku: string | null; barcode: string | null } | null;
  matchCandidates: Array<{ id: string; name: string }>;
  // Read-only snapshot of the linked catalog row, taken server-side when productId was set.
  // Never sent back in PurchaseItemPatch. All null while the row is UNMATCHED / SKIPPED.
  productSku: string | null;
  productCategoryId: string | null;
  productSellingPricePaise: number | null;
  productIsActive: boolean | null;
  productIsPharmacy: boolean | null;
  productGstRatePercent: number | null;
  productHsnCode: string | null;
  /** products.pack_size — a label like "10 TAB", not the numeric packSize above. */
  productPackLabel: string | null;
  /** products.name — the catalog name, not `productName`, which is the vendor's parsed text. */
  productCatalogName: string | null;
  // Live FK ids into product_barcodes / product_qrcodes, not value snapshots. Null when the
  // row is unmatched or the product carries no code of that kind.
  barcodeId: string | null;
  qrcodeId: string | null;
}

export interface PurchaseInvoiceView {
  invoice: {
    id: string;
    billNo: string;
    billDate: string;
    supplierName: string;
    status: string;
    grandTotalPaise: number;
    validationWarnings: string[];
    createdAt: string;
  };
  items: PurchaseInvoiceItemView[];
  matchSummary: PurchaseImportUploadResult['matchSummary'];
}

export interface PurchaseConfirmSummary {
  productsCreated: number;
  batchesCreated: number;
  batchesUpdated: number;
}

export interface PurchaseItemPatch {
  id: string;
  productId?: string | null;
  matchStatus: PurchaseMatchStatus;
  productName: string;
  hsnCode?: string | null;
  batchNo: string;
  expDate: string;
  mrpPaise: number;
  saleRatePaise: number;
  cgstPercent: number;
  sgstPercent: number;
  purchaseCostPaise?: number | null;
  quantity: number;
  purchaseUnit?: PurchaseUnit | null;
  packSize?: number | null;
  baseUnit?: PurchaseBaseUnit | null;
  sellingPricePaise?: number | null;
  parseStatus?: PurchaseParseStatus;
}

export interface PurchaseInvoiceSummary {
  id: string;
  billNo: string;
  billDate: string;
  supplierName: string;
  fileName: string;
  status: string;
  totalItems: number;
  grandTotalPaise: number;
  createdAt: string;
  confirmedAt: string | null;
  failedReason: string | null;
}

export interface PurchaseInvoiceListResult {
  items: PurchaseInvoiceSummary[];
  page: number;
  pageSize: number;
  total: number;
}

export function uploadPurchaseInvoice(token: string, file: File) {
  return apiUpload<PurchaseImportUploadResult>('/v1/purchases/import/upload', token, file);
}

export function listPurchaseInvoices(token: string, page: number, pageSize: number) {
  return apiRequest<PurchaseInvoiceListResult>(
    `/v1/purchases/import?page=${page}&pageSize=${pageSize}`,
    { token },
  );
}

export function getPurchaseInvoice(token: string, id: string) {
  return apiRequest<PurchaseInvoiceView>(`/v1/purchases/import/${id}`, { token });
}

export function updatePurchaseInvoiceItems(token: string, id: string, items: PurchaseItemPatch[]) {
  return apiRequest<PurchaseInvoiceView>(`/v1/purchases/import/${id}/items`, {
    method: 'PUT',
    token,
    body: JSON.stringify({ items }),
  });
}

export function confirmPurchaseInvoice(token: string, id: string) {
  return apiRequest<PurchaseConfirmSummary>(`/v1/purchases/import/${id}/confirm`, {
    method: 'POST',
    token,
  });
}
