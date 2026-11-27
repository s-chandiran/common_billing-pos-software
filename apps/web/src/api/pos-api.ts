import { ApiError, apiRequest, apiRequestBlob, apiRequestWithMeta, apiUpload } from './client.js';
import { getTerminalKey } from '../lib/terminal-key.js';
import { API_BASE } from './api-base.js';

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
  /** Plan badge info — present for VALID and GRACE license states alike.
   *  Omitted for a system tenant or when license enforcement is disabled. */
  license?: {
    planCode: string | null;
    planName: string | null;
    expiresAt: string;
  };
}

/** Correct credentials, but the pharmacy's licence has expired and this user may renew it. */
export interface RenewalOnlyLoginResult {
  renewalOnly: true;
  renewalToken: string;
  expiresInSeconds: number;
  user: { id: string; username: string; displayName: string; roleName: string };
  tenant: { id: string; code: string; displayName: string };
  shop: { id: string };
  license?: { planCode: string | null; planName: string | null; expiresAt: string };
  message: string;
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
  /** Product-level strip/tablet pricing (nullable — most products never set this). */
  unitsPerPack?: number | null;
  unitSellingPricePaise?: number | null;
  /**
   * Earliest-batch strip/tablet pricing, present only when that batch has a COHERENT set.
   * Never mix these with the product-level fields above — when absent, fall back to the
   * complete product-level set instead of a partial mix. See docs/BUSINESS_RULES.md.
   */
  batchSellingPricePaise?: number | null;
  batchUnitsPerPack?: number | null;
  batchUnitSellingPricePaise?: number | null;
  /** Set when the barcode was a batch shelf sticker. Checkout must send this as batchId. */
  pinnedBatchId?: string;
}

export interface SaleResult {
  id: string;
  invoiceNumber: string;
  clientTransactionId: string;
  status: string;
  subtotalPaise: number;
  totalPaise: number;
  mrpTotalPaise: number;
  storeCreditAppliedPaise: number;
  loyaltyPointsRedeemed: number;
  loyaltyDiscountPaise: number;
  loyaltyPointsEarned: number;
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
  loyalty: LoyaltySettings;
}

/** Loyalty programme settings (docs/domain/customer-loyalty.md); off until the shop enables it. */
export interface LoyaltySettings {
  enabled: boolean;
  /** Points earned per Rs 100 of the sale total. */
  pointsPer100: number;
  /** Value of one redeemed point, in paise (100 = Rs 1). */
  pointValuePaise: number;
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
  /** The bill's patient name / phone snapshot; null for a walk-in. */
  customerName: string | null;
  customerPhone: string | null;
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
  loyalty?: Partial<LoyaltySettings>;
}

export function login(tenantCode: string, username: string, password: string) {
  return apiRequest<LoginResult | RenewalOnlyLoginResult>('/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify(tenantCode ? { tenantCode, username, password } : { username, password }),
  });
}

/** Email-first login (self-signed-up pharmacy owners): no Pharmacy Code, no username.
 *  `users.email` is globally unique, so the email alone resolves the account and tenant. */
export function loginWithEmail(email: string, password: string) {
  return apiRequest<LoginResult | RenewalOnlyLoginResult>('/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

/** `{ found: true }` only when exactly one active user has this email or phone.
 *  The username is not included. */
export function lookupForgotContact(contact: string) {
  return apiRequest<{ found: boolean }>('/v1/auth/forgot/lookup', {
    method: 'POST',
    body: JSON.stringify({ contact }),
  });
}

export function sendForgotCode(contact: string) {
  return apiRequest<{ sent: true; message: string }>('/v1/auth/forgot/send-code', {
    method: 'POST',
    body: JSON.stringify({ contact }),
  });
}

/** Sets a new password. Returns the username and the account's loginMode ('EMAIL' for
 *  self-signup owners, 'LEGACY' for Pharmacy Code + Username accounts) so the UI can tell
 *  the person how to sign in. Does not return a session. */
export function confirmForgotPassword(contact: string, code: string, newPassword: string) {
  return apiRequest<{ username: string; loginMode: 'EMAIL' | 'LEGACY' }>('/v1/auth/forgot/confirm', {
    method: 'POST',
    body: JSON.stringify({ contact, code, newPassword }),
  });
}

/** No tenantCode: the server generates the Pharmacy Code. No adminUsername: the admin
 *  account logs in with email + password, and `users.username` is server-derived from
 *  contactEmail. Email and phone must already be verified through
 *  sendSignupCode()/verifySignupCode(). */
export interface SignupInput {
  displayName: string;
  adminPassword: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
}

export type SignupChannel = 'email' | 'phone';

/** Always resolves with the same generic message whether or not the address is already
 *  registered — the UI must not imply either way. */
export function sendSignupCode(channel: SignupChannel, target: string) {
  return apiRequest<{ sent: true; message: string }>('/v1/auth/signup/send-code', {
    method: 'POST',
    body: JSON.stringify({ channel, target }),
  });
}

/** Whether the server requires the mobile number to be verified by a one-time code
 *  (SIGNUP_VERIFY_PHONE). When false, only the email is verified. */
export function getSignupConfig() {
  return apiRequest<{ verifyPhone: boolean }>('/v1/auth/signup/config');
}

/** Is the email / mobile already registered? Called when the Account step is submitted. */
export function checkSignupAvailability(email: string, phone: string) {
  return apiRequest<{ emailTaken: boolean; phoneTaken: boolean }>('/v1/auth/signup/check-availability', {
    method: 'POST',
    body: JSON.stringify({ email, phone }),
  });
}

export function verifySignupCode(channel: SignupChannel, target: string, code: string) {
  return apiRequest<{ verified: true }>('/v1/auth/signup/verify-code', {
    method: 'POST',
    body: JSON.stringify({ channel, target, code }),
  });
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

/** POS batch picker: sellable batches of one product (FEFO order), each already pinned to its batch. */
export function listSellableBatches(token: string, productId: string) {
  return apiRequest<ProductSearchResult[]>(`/v1/products/${productId}/sellable-batches`, { token });
}

export async function searchByBarcode(token: string, barcode: string) {
  const { products } = await searchProducts(token, { barcode });
  return products;
}

// --- Phone Scanner (QR pairing + live relay) ---
// The desktop-side calls (`token`, Bearer-authenticated) go through apiRequest like
// everything else. The phone-side calls are unauthenticated by JWT — the session id +
// `t` token in the URL are the credential — so they use plain fetch against API_BASE,
// mirroring lib/auth-refresh.ts, never the authenticated client.ts wrapper.

export interface ScannerSession {
  id: string;
  expiresAt: string;
  phoneUrl: string;
  qrDataUrl: string;
}

export function createScannerSession(token: string) {
  return apiRequest<ScannerSession>('/v1/scanner/sessions', { method: 'POST', token });
}

export interface ScannerEvent {
  id: number;
  code: string;
  matched: boolean;
  createdAt: string;
}

export interface ScannerEventsPoll {
  status: 'PENDING' | 'ACTIVE' | 'CLOSED' | 'EXPIRED';
  paired: boolean;
  events: ScannerEvent[];
}

export function pollScannerEvents(token: string, sessionId: string, afterId: number) {
  return apiRequest<ScannerEventsPoll>(
    `/v1/scanner/sessions/${sessionId}/events?afterId=${afterId}`,
    { token },
  );
}

export function closeScannerSession(token: string, sessionId: string) {
  return apiRequest<{ closed: true }>(`/v1/scanner/sessions/${sessionId}/close`, {
    method: 'POST',
    token,
  });
}

interface PhoneEnvelope<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

async function phoneFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const json = (await res.json()) as PhoneEnvelope<T>;
  if (!json.success) {
    throw new ApiError(json.error?.message ?? 'Request failed', json.error?.code);
  }
  return json.data as T;
}

export interface PhoneScanInfo {
  shopId: string;
  shopName: string;
  status: 'ACTIVE';
  expiresAt: string;
}

export function getPhoneScanInfo(sessionId: string, t: string) {
  return phoneFetch<PhoneScanInfo>(
    `/v1/scanner/sessions/${sessionId}/phone-info?t=${encodeURIComponent(t)}`,
  );
}

export function submitPhoneScan(sessionId: string, t: string, code: string) {
  return phoneFetch<{ accepted: true; matched: boolean; productName: string | null }>(
    `/v1/scanner/sessions/${sessionId}/scan?t=${encodeURIComponent(t)}`,
    { method: 'POST', body: JSON.stringify({ code }) },
  );
}

export function createSale(
  token: string,
  payload: {
    clientTransactionId: string;
    items: Array<{
      productId: string;
      quantity: number;
      unitPricePaise?: number;
      discountPaise?: number;
      batchId?: string;
    }>;
    payments: Array<{ method: 'CASH' | 'CARD' | 'UPI'; amountPaise: number }>;
    /** Pure payment-method substitute; requires customerId. See docs/domain/customer-store-credit.md. */
    storeCreditAppliedPaise?: number;
    /** Points to redeem; the server derives the rupee value. Requires customerId. */
    loyaltyPointsRedeemed?: number;
    /** Reorder: the earlier bill this sale was started from — audit link only
     *  (docs/domain/sale-reorder.md). */
    reorderSourceSaleId?: string;
    /** Appends these items to this completed same-day bill (same invoice number). Replaces
     *  the older add-on-as-new-sale `parentSaleId`. */
    appendToSaleId?: string;
    doctorName?: string;
    customerId?: string;
    patientName?: string;
    patientPhone?: string;
    patientAge?: number | null;
    patientAddress?: string | null;
  },
) {
  // The server derives the sale's terminal from this key; the body never names one.
  const terminalKey = getTerminalKey();
  return apiRequest<SaleResult>('/v1/sales', {
    method: 'POST',
    token,
    ...(terminalKey ? { headers: { 'X-Terminal-Key': terminalKey } } : {}),
    body: JSON.stringify(payload),
  });
}

export interface ReturnSaleLine {
  saleItemId: string;
  productId: string;
  batchId: string | null;
  quantity: number;
  lineTotalPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  mrpPaise: number;
}

export type RefundMethod = 'CASH' | 'CARD' | 'UPI' | 'STORE_CREDIT';

export interface ReturnSaleResult {
  id: string;
  returnNumber: string;
  saleId: string;
  totalRefundPaise: number;
  refundMethod: RefundMethod;
  items: ReturnSaleLine[];
  createdAt: string;
}

/** `sales.return` + a registered terminal (same gate as createSale) — see sales.routes.ts.
 *  STORE_CREDIT requires the sale to carry a customer; the server 400s otherwise. */
export function returnSale(
  token: string,
  saleId: string,
  payload: {
    clientTransactionId: string;
    items: Array<{ saleItemId: string; quantity: number }>;
    reason?: string | null;
    refundMethod?: RefundMethod;
  },
) {
  const terminalKey = getTerminalKey();
  return apiRequest<ReturnSaleResult>(`/v1/sales/${encodeURIComponent(saleId)}/returns`, {
    method: 'POST',
    token,
    ...(terminalKey ? { headers: { 'X-Terminal-Key': terminalKey } } : {}),
    body: JSON.stringify(payload),
  });
}

export interface VoidSaleResult {
  id: string;
  voidNumber: string;
  saleId: string;
  createdAt: string;
}

/** `sales.void` + a registered terminal (same gate as createSale). Refused with 409 CONFLICT
 *  when the sale already has a return — see the voidSaleAtomic guard in sales.repository.ts. */
export function voidSale(
  token: string,
  saleId: string,
  payload: { clientTransactionId: string; reason?: string | null },
) {
  const terminalKey = getTerminalKey();
  return apiRequest<VoidSaleResult>(`/v1/sales/${encodeURIComponent(saleId)}/void`, {
    method: 'POST',
    token,
    ...(terminalKey ? { headers: { 'X-Terminal-Key': terminalKey } } : {}),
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

export interface LogoHistoryEntry {
  id: string;
  fileName: string;
  originalName: string | null;
  uploadedBy: string | null;
  uploadedByName: string | null;
  uploadedAt: string;
  isCurrent: boolean;
}

export function listLogoHistory(token: string) {
  return apiRequest<LogoHistoryEntry[]>('/v1/settings/logo/history', { token });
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

export type IntegrationGroup = 'whatsapp' | 'notifications' | 'email';

export interface WhatsappSettingsPatch {
  enabled?: boolean;
  provider?: 'meta_cloud' | null;
  phone_number_id?: string | null;
  access_token?: string | null;
  app_secret?: string | null;
  template_name?: string | null;
  template_lang?: string | null;
  refill_template_name?: string | null;
  attach_pdf?: boolean;
  message_format?: WhatsappMessageFormat | null;
  graph_version?: string | null;
}

/** Which body variables the approved invoice template takes. */
export type WhatsappMessageFormat = 'bill_number' | 'savings';

/** `notifications` group. Bill message (on_sale_completed / min_total_paise) and monthly
 *  refill reminder are independent. Send day is 1-28; hour is shop-local. */
export interface NotificationsSettingsPatch {
  on_sale_completed?: boolean;
  min_total_paise?: number;
  refill_enabled?: boolean;
  refill_send_day?: number;
  refill_send_hour?: number;
  refill_send_minute?: number;
}

export interface RefillReminderStatus {
  counts: Record<'pending' | 'sending' | 'sent' | 'failed' | 'skipped', number>;
  recent: Array<{
    id: number;
    status: string;
    recipient: string;
    customerName: string;
    period: string;
    lastError: string | null;
    createdAt: string;
    sentAt: string | null;
  }>;
  configIssues: string[];
  lastRun: { at: string; outcome: string; enqueued: number } | null;
}

export interface RefillCandidate {
  id: string;
  name: string;
  /** E.164, validated by the server. */
  phone: string;
  medicines: string;
  autoSentThisMonth: boolean;
}

/** Opted-in customers for the manual click-to-chat reminder. Shop-scoped; no Cloud API needed. */
export function listRefillCandidates(token: string) {
  return apiRequest<{ shopName: string; items: RefillCandidate[] }>('/v1/customers/refill-reminders', {
    token,
  });
}

/** Records that the WhatsApp link was OPENED. The POS cannot know whether staff pressed Send. */
export function logManualRefillOpened(token: string, customerId: string) {
  return apiRequest<{ recorded: boolean }>(`/v1/customers/${customerId}/refill-reminders/manual`, {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export function getRefillReminderStatus(token: string) {
  return apiRequest<RefillReminderStatus>('/v1/settings/integrations/refill-reminders', { token });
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
  patch:
    | WhatsappSettingsPatch
    | EmailSettingsPatch
    | NotificationsSettingsPatch
    | Record<string, unknown>,
) {
  return apiRequest<IntegrationSetting[]>(`/v1/settings/integrations/${group}`, {
    method: 'PUT',
    token,
    body: JSON.stringify(patch),
  });
}

export type WhatsappDeliveryState = 'accepted' | 'sent' | 'delivered' | 'read' | 'failed';

/** One message's delivery status as reported by Meta's webhook. */
export interface WhatsappDeliveryStatus {
  providerMessageId: string;
  source: 'bill' | 'refill' | 'test';
  recipient: string;
  status: WhatsappDeliveryState;
  errorCode: number | null;
  errorTitle: string | null;
  errorHint: string | null;
  statusAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WhatsappDeliveryReport {
  /** `/v1/webhooks/whatsapp/<shopId>` — prefix with the API origin for Meta. */
  webhookPath: string;
  messages: WhatsappDeliveryStatus[];
}

export function getWhatsappDeliveryStatus(token: string) {
  return apiRequest<WhatsappDeliveryReport>(
    '/v1/settings/integrations/whatsapp/delivery-status',
    { token },
  );
}

/** Explicit recipient, typed by the operator. Never a customer's number. */
export function sendWhatsappTest(token: string, recipient: string) {
  return apiRequest<WhatsappTestResult>('/v1/settings/integrations/whatsapp/test', {
    method: 'POST',
    token,
    body: JSON.stringify({ recipient }),
  });
}

export interface EmailSettingsPatch {
  report_enabled?: boolean;
  report_hour?: number;
  smtp_host?: string | null;
  smtp_port?: number;
  smtp_secure?: boolean;
  smtp_user?: string | null;
  smtp_password?: string | null;
  from_address?: string | null;
  from_name?: string | null;
  md_recipient?: string | null;
}

export interface EmailCheckResult {
  ok: boolean;
  detail: string;
}

export interface EmailReportStatus {
  reportDate: string;
  status: string;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
}

export function testEmailConnection(token: string) {
  return apiRequest<EmailCheckResult>('/v1/settings/integrations/email/test-connection', {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export function getEmailReportStatus(token: string) {
  return apiRequest<EmailReportStatus | null>('/v1/settings/integrations/email/report', { token });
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
  /**
   * Soonest sellable batch, for the catalog row only. Absent when the product has no
   * in-stock, unexpired batch. Checkout does not read this.
   */
  catalogBatch?: {
    /** The batch this catalog row summarises (earliest-expiring sellable batch). */
    batchNumber?: string;
    expiryDate: string;
    /** Per tablet. */
    mrpPaise: number;
    /** Exact strip MRP (migration 065); null on older batches — fall back and mark as estimate. */
    mrpPackPaise?: number | null;
    unitsPerPack: number | null;
    /** Whole-strip ex-GST selling price. */
    sellingPricePaise: number;
    quantity: number;
  } | null;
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
  /** What the shop charges the customer. Optional — omitted, the server defaults it to `mrp`. */
  sellingPrice?: number;
  quantity: number;
  freeQuantity?: number;
  hsnCode?: string;
  packSize?: string;
  unitsPerPack?: number;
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

/**
 * The analytics window: a number of days ending today (1 = today, omitted = the server
 * default of 14), or an explicit inclusive `{ from, to }` range of shop-local days (max 90).
 */
export function getDashboardAnalytics(token: string, period?: number | { from: string; to: string }) {
  const query =
    typeof period === 'object'
      ? `?from=${period.from}&to=${period.to}`
      : period
        ? `?days=${period}`
        : '';
  return apiRequest<DashboardAnalytics>(`/v1/reports/dashboard${query}`, { token });
}

export interface SaleDetail {
  id: string;
  invoiceNumber: string;
  status: SaleStatus;
  createdAt: string;
  subtotalPaise: number;
  discountPaise: number;
  taxPaise: number;
  totalPaise: number;
  /** Null for a walk-in sale. Store credit as a refund method is only offered when set. */
  customerId: string | null;
  patientName: string | null;
  /** Returned by findSaleWithItems; used to pre-fill an add-on bill's customer. */
  patientPhone: string | null;
  patientAge: number | null;
  patientAddress: string | null;
  doctorName: string | null;
  items: Array<{
    saleItemId: string;
    productId: string;
    productName: string;
    batchNumber: string | null;
    expiryDate: string | null;
    quantity: number;
    unitPricePaise: number;
    lineTotalPaise: number;
    cgstRatePercent: number;
    sgstRatePercent: number;
    /** Sum of this line's prior returns, 0 if never returned. Display only — the return/void
     *  endpoints always recompute from a fresh server-side read, never trust this. */
    returnedQuantity: number;
    /** For the strip-equivalent hint (quantity / unitsPerPack); null when the product has no
     *  strip pricing. */
    unitsPerPack: number | null;
  }>;
  payments: Array<{ method: string; amountPaise: number }>;
  /** True once any line on this sale has a return. Gates the Void button — void is refused
   *  server-side once this is true (see the voidSaleAtomic guard). */
  hasReturns: boolean;
  /** Server-computed: COMPLETED and created on today's shop-local day. Gates "+ Add items";
   *  the sale transaction re-checks it. */
  canAppendItems: boolean;
}

export function getSale(token: string, saleId: string) {
  return apiRequest<SaleDetail>(`/v1/sales/${encodeURIComponent(saleId)}`, { token });
}

/** Why a reorder line cannot be added as suggested (docs/domain/sale-reorder.md BR-RO-008). */
export type ReorderIssue = 'INACTIVE' | 'OUT_OF_STOCK' | 'PARTIAL_STOCK';

export interface ReorderPreviewLine {
  productId: string;
  /** Name as printed on the source bill. */
  productName: string;
  /** Today's product (price, sellable stock); null when it no longer exists in this shop. */
  product: ProductSearchResult | null;
  previousQuantity: number;
  /** Sold minus returned (base units). */
  suggestedQuantity: number;
  issue: ReorderIssue | null;
}

export interface ReorderPreview {
  source: {
    id: string;
    invoiceNumber: string;
    createdAt: string;
    customerId: string | null;
    patientName: string | null;
    patientPhone: string | null;
    patientAge: number | null;
    patientAddress: string | null;
    doctorName: string | null;
  };
  lines: ReorderPreviewLine[];
}

/** Read-only: copies product + quantity from an earlier bill with today's price and stock.
 *  Gated `sales.create` server-side. */
export function getReorderPreview(token: string, saleId: string) {
  return apiRequest<ReorderPreview>(`/v1/sales/${encodeURIComponent(saleId)}/reorder-preview`, { token });
}

export interface CatalogListResult {
  items: CatalogProduct[];
  page: number;
  pageSize: number;
  total: number;
}

export function listProducts(
  token: string,
  params: { q?: string; page?: number; pageSize?: number } = {},
) {
  const usp = new URLSearchParams();
  if (params.q) usp.set('q', params.q);
  if (params.page) usp.set('page', String(params.page));
  if (params.pageSize) usp.set('pageSize', String(params.pageSize));
  const query = usp.toString();
  return apiRequest<CatalogListResult>(`/v1/products${query ? `?${query}` : ''}`, { token });
}

export interface LabelBatch {
  productId: string;
  productName: string;
  batchId: string;
  batchNumber: string;
  expiryDate: string;
  /** Per tablet. The sticker shows this times unitsPerPack (or the value itself when unset). */
  mrpPaise: number;
  unitsPerPack: number | null;
  quantity: number;
  /** Null until Print Labels assigns a code for this batch. */
  labelBarcode: string | null;
}

export function listLabelBatches(token: string) {
  return apiRequest<LabelBatch[]>('/v1/products/label-batches', { token });
}

export function assignLabelBarcodes(token: string, batchIds: string[]) {
  return apiRequest<Array<{ batchId: string; labelBarcode: string }>>('/v1/products/label-batches', {
    method: 'POST',
    token,
    body: JSON.stringify({ batchIds }),
  });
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
  /** Numeric tablets-per-strip for this batch. Null when strip pricing is not set. */
  unitsPerPack: number | null;
  /** Per-tablet selling price for this batch. Null when strip pricing is not set. */
  unitSellingPricePaise: number | null;
  /** Exact ex-GST amount of the purchase line this batch came from (null for older/topped-up batches). */
  originalAmountPaise: number | null;
  originalBaseQuantity: number | null;
  /** Exact whole-pack (strip) MRP and purchase rate as invoiced (migration 065). Null on older
   *  batches or after a purchase-price edit — show the per-tablet × units fallback as an estimate. */
  mrpPackPaise: number | null;
  purchasePricePackPaise: number | null;
  createdAt: string;
  updatedAt: string;
}

/** PATCH /v1/products/:productId/batches/:batchId — descriptive/pricing fields only.
 *  Deliberately no `quantity` — that only ever moves through `adjustStock()`. */
export interface UpdateBatchInput {
  batchNumber?: string;
  expiryDate?: string;
  purchasePricePaise?: number;
  sellingPricePaise?: number;
  mrpPaise?: number;
  /** Exact strip MRP; when sent the server derives mrpPaise (per tablet) from it. */
  mrpPackPaise?: number;
  unitsPerPack?: number | null;
  unitSellingPricePaise?: number | null;
}

export function updateBatch(token: string, productId: string, batchId: string, patch: UpdateBatchInput) {
  return apiRequest<ProductBatch>(`/v1/products/${productId}/batches/${batchId}`, {
    method: 'PATCH',
    token,
    body: JSON.stringify(patch),
  });
}

export type AdjustmentDirection = 'IN' | 'OUT';

export interface AdjustStockInput {
  productId: string;
  direction: AdjustmentDirection;
  quantity: number;
  batchId?: string | null;
  notes?: string | null;
}

export interface StockMovementResult {
  id: string;
  productId: string;
  batchId: string | null;
  movementType: string;
  quantityBefore: number;
  quantityChange: number;
  quantityAfter: number;
  createdAt: string;
}

export function adjustStock(token: string, input: AdjustStockInput) {
  return apiRequest<StockMovementResult>('/v1/inventory/adjustments', {
    method: 'POST',
    token,
    body: JSON.stringify(input),
  });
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

export function deleteProduct(token: string, id: string) {
  return apiRequest<{ id: string }>(`/v1/products/${id}`, { method: 'DELETE', token });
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
  customerId?: string;
  page?: number;
  pageSize?: number;
}

export function listSales(token: string, params: SaleListParams = {}) {
  const usp = new URLSearchParams();
  if (params.q) usp.set('q', params.q);
  if (params.from) usp.set('from', params.from);
  if (params.to) usp.set('to', params.to);
  if (params.status) usp.set('status', params.status);
  if (params.customerId) usp.set('customerId', params.customerId);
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
  /** Consent to the monthly WhatsApp refill reminder. Default false. */
  refillOptIn: boolean;
  refillOptInAt: string | null;
  refillOptOutAt: string | null;
  /** Running store-credit balance owed to the customer. Never negative. */
  creditBalancePaise: number;
  /** Running loyalty-point balance. Never negative. */
  loyaltyPoints: number;
  /** Points earned, net of returns/voids. Floored at 0; unaffected by redemption. */
  loyaltyEarnedNet: number;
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
  refillOptIn?: boolean;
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

/** Soft delete — the API flips is_active, it does not remove the row. Refused (409) while
 *  the customer has an outstanding store-credit balance. */
export function deleteCustomer(token: string, id: string) {
  return apiRequest<Customer>(`/v1/customers/${id}`, { method: 'DELETE', token });
}

export interface CreditLedgerEntry {
  id: string;
  direction: 'EARNED' | 'SPENT';
  amountPaise: number;
  saleId: string | null;
  saleReturnId: string | null;
  createdAt: string;
}

export interface CreditLedgerResult {
  items: CreditLedgerEntry[];
  total: number;
}

export function listCustomerCreditLedger(
  token: string,
  customerId: string,
  params: { page?: number; pageSize?: number } = {},
) {
  const usp = new URLSearchParams();
  if (params.page) usp.set('page', String(params.page));
  if (params.pageSize) usp.set('pageSize', String(params.pageSize));
  const query = usp.toString();
  return apiRequest<CreditLedgerResult>(
    `/v1/customers/${customerId}/credit-ledger${query ? `?${query}` : ''}`,
    { token },
  );
}

export type LoyaltyEntryType = 'EARN' | 'REDEEM' | 'EARN_REVERSAL' | 'REDEEM_RESTORE';

export interface LoyaltyLedgerEntry {
  id: string;
  entryType: LoyaltyEntryType;
  /** Signed: positive added to the balance, negative taken from it. */
  pointsChange: number;
  balanceAfter: number;
  saleId: string | null;
  invoiceNumber: string | null;
  createdAt: string;
}

export interface LoyaltyLedgerResult {
  items: LoyaltyLedgerEntry[];
  total: number;
}

export function listCustomerLoyaltyLedger(
  token: string,
  customerId: string,
  params: { page?: number; pageSize?: number } = {},
) {
  const usp = new URLSearchParams();
  if (params.page) usp.set('page', String(params.page));
  if (params.pageSize) usp.set('pageSize', String(params.pageSize));
  const query = usp.toString();
  return apiRequest<LoyaltyLedgerResult>(
    `/v1/customers/${customerId}/loyalty-ledger${query ? `?${query}` : ''}`,
    { token },
  );
}

export type PurchaseMatchStatus ='MATCHED' | 'UNMATCHED' | 'NEW' | 'SKIPPED';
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
  /** Per-tablet ("Tablet Price"). Defaults from sellingPricePaise/packSize on this screen
   *  until edited; once edited it is stored independently and never silently recalculated. */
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
  /** Interstate purchases only — mutually exclusive with cgstPercent/sgstPercent on a given row. */
  igstPercent: number;
  igstPaise: number;
  totalPaise: number;
  productId: string | null;
  matchStatus: PurchaseMatchStatus;
  parseStatus: PurchaseParseStatus;
  // Informational only — never fed into purchaseCostPaise/sellingPricePaise arithmetic.
  freeQty: number | null;
  scheme: string | null;
  schemePercent: number | null;
  discountPercent: number | null;
  /** Manual-add only: overrides the auto-generated barcode for a NEW-match row. */
  barcodeValue: string | null;
  /** True when this row was added by hand rather than parsed from the PDF. */
  isManual: boolean;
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
  /** True when a GST e-invoice QR was read and merged (unverified; differences are in validationWarnings). */
  qrRead?: boolean;
  invoice: {
    id: string;
    billNo: string;
    billDate: string;
    supplierName: string;
    supplierGst?: string | null;
    buyerGst?: string | null;
    status: string;
    grandTotalPaise: number;
    billDiscountPaise: number;
    netAmountPaise: number;
    validationWarnings: string[];
    createdAt: string;
  };
  items: PurchaseInvoiceItemView[];
  matchSummary: PurchaseImportUploadResult['matchSummary'];
  /** Batches already in stock (number + expiry) for the products this invoice matches or could
   *  match, keyed by product id. Drives the "batch exists with another expiry" warning. */
  existingBatches?: Record<string, Array<{ batchNumber: string; expiryDate: string }>>;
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
  igstPercent?: number;
  purchaseCostPaise?: number | null;
  quantity: number;
  purchaseUnit?: PurchaseUnit | null;
  packSize?: number | null;
  baseUnit?: PurchaseBaseUnit | null;
  sellingPricePaise?: number | null;
  unitSellingPricePaise?: number | null;
  parseStatus?: PurchaseParseStatus;
  freeQty?: number | null;
  scheme?: string | null;
  schemePercent?: number | null;
  discountPercent?: number | null;
  barcodeValue?: string | null;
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

/** `qrText` is the raw invoice QR the browser decoded (advisory — see lib/invoice-qr.ts). */
export function uploadPurchaseInvoice(token: string, file: File, qrText?: string | null) {
  return apiUpload<PurchaseInvoiceView>(
    '/v1/purchases/import/upload',
    token,
    file,
    'file',
    qrText ? { qr: qrText } : undefined,
  );
}

export type PurchaseSampleFormat = 'pdf' | 'csv' | 'xlsx';

export function fetchPurchaseSampleBlob(token: string, format: PurchaseSampleFormat): Promise<Blob> {
  return apiRequestBlob(`/v1/purchases/import/samples/${format}`, token);
}

export interface ConfirmUploadedPurchaseInput {
  invoice: {
    billNo: string;
    billDate: string;
    supplierName: string;
    supplierGst: string | null;
    buyerGst: string | null;
    grandTotalPaise: number;
    billDiscountPaise?: number;
    netAmountPaise?: number;
    validationWarnings: string[];
  };
  items: Array<
    PurchaseItemPatch & {
      sNo: number;
      amountPaise: number;
      taxablePaise: number;
      cgstPaise: number;
      sgstPaise: number;
      igstPaise?: number;
      totalPaise: number;
    }
  >;
}

/** Writes the invoice, its lines, products, and stock. The PDF is sent again because upload stored nothing. */
export function confirmUploadedPurchase(token: string, file: File, payload: ConfirmUploadedPurchaseInput) {
  return apiUpload<PurchaseConfirmSummary & { importId: string }>('/v1/purchases/import/confirm', token, file, 'file', {
    payload: JSON.stringify(payload),
  });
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

export function updatePurchaseInvoiceItems(
  token: string,
  id: string,
  items: PurchaseItemPatch[],
  totals?: { billDiscountPaise?: number; netAmountPaise?: number },
) {
  return apiRequest<PurchaseInvoiceView>(`/v1/purchases/import/${id}/items`, {
    method: 'PUT',
    token,
    body: JSON.stringify({ items, ...totals }),
  });
}

export function confirmPurchaseInvoice(token: string, id: string) {
  return apiRequest<PurchaseConfirmSummary>(`/v1/purchases/import/${id}/confirm`, {
    method: 'POST',
    token,
  });
}

export interface GstSlabRow {
  ratePercent: number;
  billCount: number;
  grossPaise: number;
  taxableValuePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  totalTaxPaise: number;
}

export interface GstSummaryReport {
  from: string;
  to: string;
  slabs: GstSlabRow[];
  totals: Omit<GstSlabRow, 'ratePercent'>;
}

/** `from`/`to` are inclusive shop-local calendar days (YYYY-MM-DD). */
export function getGstSummary(token: string, from: string, to: string) {
  return apiRequest<GstSummaryReport>(`/v1/reports/gst-summary?from=${from}&to=${to}`, { token });
}

export interface ProductSalesRow {
  productName: string;
  quantity: number;
  amountPaise: number;
}

export interface ProductSalesReport {
  from: string;
  to: string;
  query: string | null;
  truncated: boolean;
  rows: ProductSalesRow[];
}

export interface PurchaseLineRow {
  billDate: string;
  billNo: string;
  supplierName: string;
  productName: string;
  batchNo: string;
  quantity: number;
  amountPaise: number;
}

export interface PurchaseLinesReport {
  from: string;
  to: string;
  query: string | null;
  truncated: boolean;
  rows: PurchaseLineRow[];
}

export interface StockReportRow {
  productName: string;
  batchNumber: string;
  expiryDate: string;
  quantity: number;
}

export interface StockReport {
  query: string | null;
  truncated: boolean;
  rows: StockReportRow[];
}

function reportSearch(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

export function getProductSales(token: string, from: string, to: string, q: string) {
  return apiRequest<ProductSalesReport>(`/v1/reports/product-sales${reportSearch({ from, to, q })}`, { token });
}

export function getPurchaseLines(token: string, from: string, to: string, q: string) {
  return apiRequest<PurchaseLinesReport>(`/v1/reports/purchase-lines${reportSearch({ from, to, q })}`, { token });
}

export function getStockReport(token: string, q: string) {
  return apiRequest<StockReport>(`/v1/reports/stock${reportSearch({ q })}`, { token });
}

export function downloadReport(token: string, path: string, params: Record<string, string | undefined>) {
  return apiRequestBlob(`${path}${reportSearch(params)}`, token);
}

export interface ShiftView {
  id: string;
  shopId: string;
  terminalId: string;
  status: 'OPEN' | 'CLOSED';
  openingFloatPaise: number;
  openedBy: string | null;
  openedAt: string;
  countedCashPaise: number | null;
  closingNote: string | null;
  closedBy: string | null;
  closedAt: string | null;
  createdAt: string;
}

export interface ShiftMovementView {
  id: string;
  shiftId: string;
  type: 'CASH_IN' | 'CASH_OUT';
  amountPaise: number;
  reason: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface PaymentMethodTotal {
  method: string;
  totalPaise: number;
  txCount: number;
}

export interface ShiftSummaryView extends ShiftView {
  movements: ShiftMovementView[];
  payments: PaymentMethodTotal[];
  cashSalesPaise: number;
  cashRefundsPaise: number;
  expectedCashPaise: number;
  variancePaise: number | null;
}

export interface ShiftHistoryPage {
  items: ShiftView[];
  page: number;
  pageSize: number;
  total: number;
}

export interface ShiftHistoryQuery {
  mine?: boolean;
  terminalId?: string;
  from?: string;
  to?: string;
  page?: number;
  pageSize?: number;
}

function shiftHistorySearch(query: ShiftHistoryQuery): string {
  const params = new URLSearchParams();
  if (query.mine) params.set('mine', '1');
  if (query.terminalId) params.set('terminalId', query.terminalId);
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));
  const text = params.toString();
  return text ? `?${text}` : '';
}

export function openShift(token: string, openingFloatPaise: number) {
  return apiRequest<ShiftView>('/v1/shifts/open', {
    method: 'POST',
    token,
    body: JSON.stringify({ openingFloatPaise }),
  });
}

export function getCurrentShift(token: string) {
  return apiRequest<ShiftSummaryView | null>('/v1/shifts/current', { token });
}

export function recordShiftMovement(
  token: string,
  input: { type: 'CASH_IN' | 'CASH_OUT'; amountPaise: number; reason: string },
) {
  return apiRequest<ShiftMovementView>('/v1/shifts/current/movements', {
    method: 'POST',
    token,
    body: JSON.stringify(input),
  });
}

export function closeShift(token: string, countedCashPaise: number, closingNote?: string) {
  return apiRequest<ShiftSummaryView>('/v1/shifts/current/close', {
    method: 'POST',
    token,
    body: JSON.stringify({ countedCashPaise, closingNote: closingNote || undefined }),
  });
}

export function listShiftHistory(token: string, query: ShiftHistoryQuery) {
  return apiRequest<ShiftHistoryPage>(`/v1/shifts/history${shiftHistorySearch(query)}`, { token });
}

export function getShift(token: string, shiftId: string) {
  return apiRequest<ShiftSummaryView>(`/v1/shifts/${shiftId}`, { token });
}

export function forceCloseShift(token: string, shiftId: string, countedCashPaise?: number, closingNote?: string) {
  return apiRequest<ShiftSummaryView>(`/v1/shifts/${shiftId}/force-close`, {
    method: 'POST',
    token,
    body: JSON.stringify({
      ...(countedCashPaise != null ? { countedCashPaise } : {}),
      ...(closingNote ? { closingNote } : {}),
    }),
  });
}

export interface TerminalView {
  id: string;
  shopId: string;
  name: string;
  status: 'PENDING' | 'ACTIVE' | 'REVOKED';
  keyPrefix: string | null;
  pairingCode: string | null;
  pairingExpiresAt: string | null;
  registeredAt: string | null;
  lastSeenAt: string | null;
}

export interface TerminalOverview {
  entitlement: { included: number; extra: number; total: number };
  used: number;
  terminals: TerminalView[];
}

export function listTerminals(token: string) {
  return apiRequest<TerminalOverview>('/v1/terminals', { token });
}

/** `deviceKey` is the plaintext key, returned exactly once. */
export function registerTerminal(token: string, input: { name?: string; pairingCode?: string }) {
  return apiRequest<{ terminal: TerminalView; deviceKey: string }>('/v1/terminals/register', {
    method: 'POST',
    token,
    body: JSON.stringify(input),
  });
}

export function createTerminalPairing(token: string) {
  return apiRequest<TerminalView>('/v1/terminals/pairing', { method: 'POST', token });
}

export function revokeTerminal(token: string, terminalId: string) {
  return apiRequest<TerminalView>(`/v1/terminals/${terminalId}/revoke`, { method: 'POST', token });
}

export interface ShopUser {
  id: string;
  shopId: string;
  username: string;
  displayName: string;
  roleId: string;
  roleName: string;
  isActive: boolean;
  email: string | null;
  phone: string | null;
  createdAt: string;
}

export interface UserSeatOverview {
  entitlement: { included: number; extra: number; total: number };
  used: number;
  users: ShopUser[];
}

export function listUsers(token: string) {
  return apiRequest<UserSeatOverview>('/v1/users', { token });
}

export function createUser(
  token: string,
  input: {
    username: string;
    displayName: string;
    password: string;
    roleId: string;
    email?: string | null;
    phone?: string | null;
  },
) {
  return apiRequest<ShopUser>('/v1/users', { method: 'POST', token, body: JSON.stringify(input) });
}

/** Ends every live session of a user in the caller's shop — recovery for 409 ALREADY_LOGGED_IN. */
export interface UserChangeResult {
  user: ShopUser;
  /** Live sessions that were ended by the change (username/email/role edits and deactivation). */
  sessionsEnded: number;
}

/** Edit a staff user. Only the fields present are changed; `email: null` removes the email. */
export function updateUser(
  token: string,
  userId: string,
  input: { displayName?: string; username?: string; email?: string | null; roleId?: string },
) {
  return apiRequest<UserChangeResult>(`/v1/users/${userId}`, {
    method: 'PATCH',
    token,
    body: JSON.stringify(input),
  });
}

/** "Delete": the user keeps their history but can no longer sign in, and their seat is freed. */
export function deactivateUser(token: string, userId: string) {
  return apiRequest<UserChangeResult>(`/v1/users/${userId}/deactivate`, { method: 'POST', token });
}

export function reactivateUser(token: string, userId: string) {
  return apiRequest<UserChangeResult>(`/v1/users/${userId}/reactivate`, { method: 'POST', token });
}

export function forceLogoutUser(token: string, userId: string) {
  return apiRequest<{ revokedSessions: number }>(`/v1/users/${userId}/force-logout`, {
    method: 'POST',
    token,
  });
}

export function resetUserPassword(token: string, userId: string, newPassword: string) {
  return apiRequest<{ newPassword: string }>(`/v1/users/${userId}/reset-password`, {
    method: 'POST',
    token,
    body: JSON.stringify({ newPassword }),
  });
}

export type RenewalRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export interface RenewalRequestView {
  id: string;
  planCode: string;
  amountPaise: number;
  paymentReference: string;
  hasProof: boolean;
  status: RenewalRequestStatus;
  rejectReason: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface SubscriptionOverview {
  tenant: { id: string; code: string; displayName: string };
  license: {
    planCode: string | null;
    expiresAt: string;
    status: 'ACTIVE' | 'REVOKED';
    expired: boolean;
    daysRemaining: number;
  } | null;
  plans: Array<{ code: string; displayName: string; durationDays: number; pricePaise: number }>;
  upi: { vpa: string; payeeName: string } | null;
  openRequest: RenewalRequestView | null;
  history: RenewalRequestView[];
}

/** `token` is the access token, or the renewal-only token when the licence has expired. */
export function getSubscription(token: string) {
  return apiRequest<SubscriptionOverview>('/v1/subscription', { token });
}

export function submitRenewalRequest(token: string, planCode: string, paymentReference: string, proof: File | null) {
  return apiUpload<RenewalRequestView>('/v1/subscription/renewal-requests', token, proof, 'file', {
    planCode,
    paymentReference,
  });
}

export function cancelRenewalRequest(token: string, requestId: string) {
  return apiRequest<{ id: string }>(`/v1/subscription/renewal-requests/${requestId}/cancel`, {
    method: 'POST',
    token,
    body: JSON.stringify({}),
  });
}

export type WriteOffReason = 'EXPIRED' | 'BROKEN' | 'LEAKED' | 'STORAGE_FAULT' | 'OTHER';

export interface WriteOffInput {
  quantity: number;
  reasonCode: WriteOffReason;
  notes?: string | null;
  /** One per opened form: a repeat deducts nothing more (server idempotency key). */
  clientRequestId: string;
}

export interface WriteOffRecord {
  id: string;
  productId: string;
  productName: string;
  batchId: string;
  batchNumber: string;
  quantity: number;
  reasonCode: WriteOffReason;
  notes: string | null;
  createdAt: string;
}

export function writeOffBatch(token: string, batchId: string, input: WriteOffInput) {
  return apiRequest<WriteOffRecord>(`/v1/inventory/batches/${batchId}/write-off`, {
    method: 'POST',
    token,
    body: JSON.stringify(input),
  });
}
