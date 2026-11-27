import { z } from 'zod';

/** Integer paise only — rejects floats at API boundary (Rule 1). */
export const paiseSchema = z
  .number()
  .int('Amount must be integer paise')
  .nonnegative('Amount cannot be negative');

export const uuidSchema = z.string().uuid();

export const tenantCodeSchema = z
  .string()
  .trim()
  .min(3)
  .max(30)
  .regex(/^[A-Za-z0-9_-]+$/, 'Pharmacy code may only contain letters, numbers, - and _');

/** A license expiry is load-bearing: an unparseable value is stored verbatim
 *  and later reads back as "expired", locking every user of that tenant out of
 *  the POS. Require a full ISO-8601 instant (what `Date#toISOString()` emits)
 *  and re-check that it actually parses, so no malformed row ever reaches
 *  `evaluateLicense`. */
export const licenseExpiresAtSchema = z
  .string()
  .datetime({ offset: true })
  .refine((value) => !Number.isNaN(new Date(value).getTime()), {
    message: 'License expiry must be a valid ISO-8601 date-time (e.g. 2027-01-31T00:00:00.000Z)',
  });

/** Minimum shape for a password this system CREATES (signup, vendor-created tenants,
 *  admin-created users). Raised from 6 to 8 characters in SEC-05: six characters is below
 *  every current baseline, and these accounts are reachable from the public internet.
 *  `loginSchema.password` deliberately stays `min(1)` — a login must accept whatever an
 *  older account already has, and rejecting it at the schema would leak which passwords
 *  are too short while locking existing users out. Length is the only rule enforced here;
 *  there is no composition or breach check, and hashing is argon2id (password.ts). */
export const newPasswordSchema = z.string().min(8).max(200);

export const loginSchema = z.object({
  tenantCode: tenantCodeSchema.optional(),
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(200),
});

export type LoginInput = z.infer<typeof loginSchema>;

/** Email-first login (self-signed-up pharmacy owners): no Pharmacy Code, no username —
 *  `users.email` is globally unique, so the email alone resolves the account and its
 *  tenant. The legacy `loginSchema` above stays unchanged for existing accounts without
 *  an email. `password` deliberately stays `min(1)`, same reasoning as `loginSchema`. */
export const emailLoginSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(1).max(200),
});

export type EmailLoginInput = z.infer<typeof emailLoginSchema>;

export const createTenantSchema = z.object({
  tenantCode: tenantCodeSchema,
  displayName: z.string().min(1).max(255),
  contactName: z.string().max(255).optional().nullable(),
  contactPhone: z.string().max(32).optional().nullable(),
  contactEmail: z.string().email().max(255).optional().nullable(),
  adminUsername: z.string().min(1).max(100),
  adminPassword: newPasswordSchema,
});

export type CreateTenantInput = z.infer<typeof createTenantSchema>;

/** Self-service pharmacy signup. Email and phone are REQUIRED and must each have been
 *  verified with a one-time code (signup_verifications) — the server checks that, not
 *  this schema. There is no tenantCode: the system generates the Pharmacy Code. There is
 *  also no adminUsername: the admin account's `users.username` is server-derived from
 *  the verified `contactEmail` (see signup.service.ts), since this account logs in with
 *  email + password, not a separately-chosen username. */
export const signupTenantSchema = z.object({
  displayName: z.string().min(1).max(255),
  adminPassword: newPasswordSchema,
  contactName: z.string().min(1).max(255),
  contactPhone: z.string().min(1).max(32),
  contactEmail: z.string().email().max(255),
});

export type SignupTenantInput = z.infer<typeof signupTenantSchema>;

/** Vendor-admin platform notification settings. The shape is checked here; which KEYS and
 *  which VALUES are legal is decided by the service's allow-list (unknown key →
 *  INVALID_NOTIFICATION_SETTING), so a free-text value can never reach the table. */
export const updateNotificationSettingsSchema = z.object({
  settings: z
    .record(z.string().min(1).max(64), z.union([z.boolean(), z.string().max(16)]))
    .refine((value) => Object.keys(value).length > 0, 'Provide at least one setting'),
});

export const notificationChannelSchema = z.enum(['email', 'whatsapp']);

/** Runtime provider connection details (SMTP / Meta WhatsApp) saved from the vendor portal. The
 *  shape is checked here; which FIELDS exist and which are secret is decided by the service's
 *  allow-list. An empty or omitted secret keeps the stored one; an empty plain field clears it. */
export const updateNotificationCredentialsSchema = z.object({
  fields: z
    .record(z.string().min(1).max(48), z.union([z.string().max(600), z.number(), z.boolean(), z.null()]))
    .refine((value) => Object.keys(value).length > 0, 'Provide at least one field'),
});

export const sendTestNotificationSchema = z.object({
  channel: notificationChannelSchema,
  target: z.string().min(1).max(255),
});

export const signupChannelSchema = z.enum(['email', 'phone']);

export const sendSignupCodeSchema = z.object({
  channel: signupChannelSchema,
  target: z.string().min(1).max(255),
});

export const checkSignupAvailabilitySchema = z.object({
  email: z.string().min(1).max(255),
  phone: z.string().min(1).max(32),
});

export const verifySignupCodeSchema = z.object({
  channel: signupChannelSchema,
  target: z.string().min(1).max(255),
  code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
});

/** Self-service username/password recovery. One field: an email (contains @) or a phone.
 *  The server decides which, normalises it, and looks it up. The response is only
 *  whether a reset may be offered — never the username. */
export const forgotContactSchema = z.object({
  contact: z.string().trim().min(1).max(255),
});

export type ForgotContactInput = z.infer<typeof forgotContactSchema>;

/** Proves the one-time code and sets a new password. Does not sign the person in. */
export const forgotConfirmSchema = forgotContactSchema.extend({
  code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code'),
  newPassword: newPasswordSchema,
});

export type ForgotConfirmInput = z.infer<typeof forgotConfirmSchema>;

export const setTenantActiveSchema = z.object({
  isActive: z.boolean(),
});

export const issueLicenseSchema = z.object({
  expiresAt: licenseExpiresAtSchema,
  notes: z.string().max(255).optional().nullable(),
});

export type IssueLicenseInput = z.infer<typeof issueLicenseSchema>;

/** Renewable plan codes — TRIAL is deliberately excluded here since it is
 *  only ever issued once by createTenant() and is rejected by renewLicense(). */
export const licensePlanCodeSchema = z.enum(['MONTH_1', 'MONTH_3', 'MONTH_6', 'YEAR_1']);

/** Manual UPI/cash renewal — no payment gateway. `paymentNote` is free-text
 *  bookkeeping only (e.g. "UPI: 428193746281", "Cash - receipt #1029"), never
 *  a payment-status field. */
export const renewLicenseSchema = z.object({
  planCode: licensePlanCodeSchema,
  paymentNote: z.string().max(100).optional().nullable(),
});

export type RenewLicenseInput = z.infer<typeof renewLicenseSchema>;

/** A UPI transaction reference. Normalised (trim + upper-case) by the service before it is
 *  stored or compared, so "abc123" and "ABC123 " are the same payment. */
export const paymentReferenceSchema = z
  .string()
  .trim()
  .min(6)
  .max(64)
  .regex(/^[A-Za-z0-9._\/-]+$/, 'Use letters, digits and . _ / - only');

/** Pharmacy asks to renew. Tenant, shop, amount and requester are never in the body. */
export const createRenewalRequestSchema = z.object({
  planCode: licensePlanCodeSchema,
  paymentReference: paymentReferenceSchema,
});

export const rejectRenewalRequestSchema = z.object({
  reason: z.string().trim().min(3).max(255),
});

export const renewalRequestListQuerySchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).optional(),
});

/** Adds an additional login to one of a tenant's shops, from the vendor-admin portal.
 *  roleId is required (no silent default) and further checked server-side against an
 *  explicit allow-list — see ASSIGNABLE_SHOP_ROLE_IDS in assignable-roles.ts —
 *  so this schema only guards shape, not which roles are actually assignable. */
export const createTenantUserSchema = z.object({
  shopId: z.string().min(1),
  username: z.string().min(1).max(100),
  displayName: z.string().min(1).max(255),
  password: newPasswordSchema,
  roleId: z.string().min(1),
  email: z.string().email().max(255).optional().nullable(),
  phone: z.string().max(32).optional().nullable(),
});

export type CreateTenantUserInput = z.infer<typeof createTenantUserSchema>;

export const resetTenantUserPasswordSchema = z.object({
  newPassword: newPasswordSchema,
});

export type ResetTenantUserPasswordInput = z.infer<typeof resetTenantUserPasswordSchema>;

/** Pagination for the vendor-admin tenant-detail lists (users' sales/invoices/activity).
 *  pageSize is hard-capped at 50 — these queries join through shops.tenant_id rather than
 *  a direct tenant_id column, so an unbounded list is never allowed. */
export const tenantListQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(50).default(20),
});

export type TenantListQuery = z.infer<typeof tenantListQuerySchema>;

export const paymentMethodSchema = z.enum(['CASH', 'CARD', 'UPI']);

export const salePaymentSchema = z.object({
  method: paymentMethodSchema,
  amountPaise: paiseSchema,
});

export const saleItemSchema = z.object({
  productId: uuidSchema,
  quantity: z.number().int().positive(),
  unitPricePaise: paiseSchema.optional(),
  discountPaise: paiseSchema.optional(),
  /** Pins the sale line to one batch (a shelf-sticker scan). Omitted lines stay on FEFO. */
  batchId: uuidSchema.optional(),
});

export const createSaleSchema = z.object({
  clientTransactionId: uuidSchema,
  customerId: uuidSchema.optional(),
  items: z.array(saleItemSchema).min(1),
  payments: z.array(salePaymentSchema).min(1),
  /** Pure payment-method substitute — covers part of the total alongside `payments`, never
   *  reduces the taxable amount. Requires `customerId`. See docs/domain/customer-store-credit.md. */
  storeCreditAppliedPaise: paiseSchema.optional(),
  /** Loyalty points to redeem. Only the point count travels: the rupee value is derived on the
   *  server from the shop's point value. Requires `customerId`. docs/domain/customer-loyalty.md. */
  loyaltyPointsRedeemed: z.number().int().nonnegative().max(1_000_000).optional(),
  /** Reorder: the earlier sale of the same shop this one was started from. Audit link only —
   *  prices, batches and payments are always today's. docs/domain/sale-reorder.md. */
  reorderSourceSaleId: uuidSchema.optional(),
  /** Appends these items to an existing COMPLETED sale of the same shop and shop-local day
   *  (same invoice number); `payments` then covers only the new items. Verified server-side
   *  inside the sale transaction. Replaces the older add-on-as-new-sale `parentSaleId`. */
  appendToSaleId: uuidSchema.optional(),
  notes: z.string().max(500).optional(),
  doctorName: z.string().max(200).optional().nullable(),
  patientName: z.string().max(200).optional().nullable(),
  patientAge: z.number().int().nonnegative().max(150).optional().nullable(),
  patientAddress: z.string().max(500).optional().nullable(),
  patientPhone: z.string().max(30).optional().nullable(),
});

export type CreateSaleInput = z.infer<typeof createSaleSchema>;

export const returnSaleItemSchema = z.object({
  saleItemId: uuidSchema,
  quantity: z.number().int().positive(),
});

/** STORE_CREDIT additionally requires the sale to carry a customer; checked server-side,
 *  never assumed from the body. CASH/CARD/UPI are recorded only — see refund-method gotcha. */
export const refundMethodSchema = z.enum(['CASH', 'CARD', 'UPI', 'STORE_CREDIT']);

export const createReturnSchema = z.object({
  clientTransactionId: uuidSchema,
  items: z.array(returnSaleItemSchema).min(1),
  reason: z.string().max(500).optional().nullable(),
  refundMethod: refundMethodSchema.default('CASH'),
});

export type CreateReturnInput = z.infer<typeof createReturnSchema>;

export const voidSaleSchema = z.object({
  clientTransactionId: uuidSchema,
  reason: z.string().max(500).optional().nullable(),
});

export type VoidSaleInput = z.infer<typeof voidSaleSchema>;

/** Query filters for the Sales screen's bill list (GET /v1/sales).
 *  `from`/`to` are inclusive calendar days in the shop's local reading of
 *  `sales.created_at`, which is stored as an ISO string. */
export const saleSearchSchema = z.object({
  q: z.string().max(100).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(['COMPLETED', 'CANCELLED', 'VOID']).optional(),
  customerId: uuidSchema.optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(200).default(25),
});

export type SaleSearchInput = z.infer<typeof saleSearchSchema>;

/** Query for the Inventory catalog (GET /v1/products). `q` matches name, HSN, any batch
 *  number, the product barcode, or a printed batch label barcode. */
export const productListQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(100).default(100),
});

export type ProductListQuery = z.infer<typeof productListQuerySchema>;

export const drugScheduleSchema = z.enum(['NONE', 'H', 'H1', 'X']);

export const medicineDetailsSchema = z.object({
  genericName: z.string().max(200).optional().nullable(),
  manufacturer: z.string().max(200).optional().nullable(),
  composition: z.string().max(500).optional().nullable(),
  prescriptionRequired: z.boolean().optional().default(false),
  drugSchedule: drugScheduleSchema.optional().default('NONE'),
});

export const createCategorySchema = z.object({
  name: z.string().min(1).max(200),
  parentId: uuidSchema.optional().nullable(),
});

/** M/F/O — see migration 025_customers_gender.sql. Collected on the Add/Edit
 *  customer form only, never on the bill-time quick-add. */
export const genderCodeSchema = z.enum(['M', 'F', 'O']);

/** Column widths mirror `customers` (008_customers_audit_logs.sql + 012 + 025). */
export const createCustomerSchema = z.object({
  name: z.string().min(1).max(255),
  phone: z.string().min(1).max(32),
  email: z.string().email().max(255).optional().nullable().or(z.literal('')),
  age: z.number().int().min(0).max(150).optional().nullable(),
  address: z.string().max(500).optional().nullable(),
  gender: genderCodeSchema.optional().nullable(),
  /** Consent to the monthly WhatsApp refill reminder (migration 064). Default off. */
  refillOptIn: z.boolean().optional(),
});

export type CreateCustomerBody = z.infer<typeof createCustomerSchema>;

export const updateCustomerSchema = createCustomerSchema.partial().extend({
  isActive: z.boolean().optional(),
});

export const customerSearchSchema = z.object({
  q: z.string().max(100).optional(),
  limit: z.coerce.number().int().positive().max(500).optional(),
  // Not z.coerce.boolean() — that turns the string "false" into true, so
  // ?includeInactive=false would do the opposite of what it says.
  includeInactive: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

export const createProductSchema = z.object({
  categoryId: uuidSchema.optional().nullable(),
  name: z.string().min(1).max(300),
  sku: z.string().max(100).optional().nullable(),
  sellingPricePaise: paiseSchema,
  barcodes: z.array(z.string().min(1).max(100)).optional(),
  isPharmacy: z.boolean().optional(),
  medicine: medicineDetailsSchema.optional(),
  gstRatePercent: z.number().nonnegative().max(100).optional(),
  hsnCode: z.string().max(16).optional().nullable(),
  packSize: z.string().max(64).optional().nullable(),
});

export const updateProductSchema = createProductSchema.partial().extend({
  isActive: z.boolean().optional(),
});

// sellingPricePaise is the ex-GST batch price (docs/domain/gst-on-top-pricing.md) — GST is added
// and capped at mrpPaise at sale time (addGstCapped()), so these schemas no longer reject a
// selling price above MRP: a high ex-GST price simply charges at MRP with a thinner margin.
export const createBatchSchema = z.object({
  batchNumber: z.string().min(1).max(100),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
  purchasePricePaise: paiseSchema,
  sellingPricePaise: paiseSchema,
  mrpPaise: paiseSchema,
  quantity: z.number().int().nonnegative(),
});

/** All fields optional (PATCH semantics), deliberately no `quantity` — quantity only ever
 *  moves through POST /v1/inventory/adjustments (recordStockMovement), never a direct write. */
export const updateBatchSchema = z.object({
  batchNumber: z.string().min(1).max(100).optional(),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD').optional(),
  purchasePricePaise: paiseSchema.optional(),
  sellingPricePaise: paiseSchema.optional(),
  mrpPaise: paiseSchema.optional(),
  /** Exact whole-pack (strip) MRP (migration 065). When sent, the server derives the per-tablet
   *  mrpPaise from it, so any mrpPaise in the same body is ignored. */
  mrpPackPaise: paiseSchema.optional(),
  unitsPerPack: z.number().int().positive().optional().nullable(),
  unitSellingPricePaise: paiseSchema.optional().nullable(),
});

export const openingStockSchema = z.object({
  productId: uuidSchema,
  quantity: z.number().int().positive(),
  batchId: uuidSchema.optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
});

export const adjustmentSchema = z.object({
  productId: uuidSchema,
  direction: z.enum(['IN', 'OUT']),
  quantity: z.number().int().positive(),
  batchId: uuidSchema.optional().nullable(),
  notes: z.string().max(500).optional().nullable(),
});

/** Reason codes for a stock write-off (docs/domain/batch-integrity.md section 10.1). */
export const WRITE_OFF_REASON_CODES = ['EXPIRED', 'BROKEN', 'LEAKED', 'STORAGE_FAULT', 'OTHER'] as const;

/** Body of POST /v1/inventory/batches/:batchId/write-off. */
export const writeOffSchema = z
  .object({
    quantity: z.number().int().positive(),
    reasonCode: z.enum(WRITE_OFF_REASON_CODES),
    notes: z.string().trim().max(500).optional().nullable(),
    clientRequestId: z.string().trim().min(8).max(64),
  })
  .superRefine((v, ctx) => {
    if (v.reasonCode === 'OTHER' && !v.notes) {
      ctx.addIssue({ code: 'custom', path: ['notes'], message: 'A note is required for reason OTHER' });
    }
  });

/** Body of POST /v1/products/label-batches. Assigns a shelf code only to these batches. */
export const assignLabelBarcodesSchema = z.object({
  batchIds: z.array(uuidSchema).min(1).max(500),
});

export type AssignLabelBarcodesInput = z.infer<typeof assignLabelBarcodesSchema>;

export const productSearchSchema = z.object({
  q: z.string().min(1).max(200).optional(),
  // 255 to match phone-scan.routes.ts's scanBodySchema.code — the Phone Scanner relays a code
  // this long, and the desktop's own re-resolution must not reject what the phone accepted.
  // 512, not 255: a scanned product-QR link is ~375 chars (docs/screens/pos-checkout.md).
  barcode: z.string().min(1).max(512).optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
});

export const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD');

// Print-header configuration (shops.receipt_header_json). Every field is optional:
// the server merges the patch over the stored header, so the UI can send only what
// changed. Nullable text fields mean "print nothing on that line".
export const receiptHeaderConfigSchema = z.object({
  tagline: z.string().max(120).optional().nullable(),
  email: z.string().max(200).optional().nullable(),
  website: z.string().max(200).optional().nullable(),
  documentTitle: z.string().max(60).optional().nullable(),
  footerNote: z.string().max(200).optional().nullable(),
  alignment: z.enum(['left', 'center']).optional(),
  showLogo: z.boolean().optional(),
  showAddress: z.boolean().optional(),
  showPhone: z.boolean().optional(),
  showEmail: z.boolean().optional(),
  showWebsite: z.boolean().optional(),
  showGst: z.boolean().optional(),
  showDrugLicense: z.boolean().optional(),
  showPatientBlock: z.boolean().optional(),
});

export type ReceiptHeaderConfigInput = z.infer<typeof receiptHeaderConfigSchema>;

export const updateShopSettingsSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  address: z.string().max(500).optional().nullable(),
  phone: z.string().max(30).optional().nullable(),
  gstNumber: z.string().max(30).optional().nullable(),
  drugLicenseNumber: z.string().max(100).optional().nullable(),
  invoicePrefix: z.string().min(1).max(20).optional(),
  receiptHeader: receiptHeaderConfigSchema.optional(),
  /** Loyalty programme (docs/domain/customer-loyalty.md). Partial: only the keys sent change. */
  loyalty: z
    .object({
      enabled: z.boolean().optional(),
      /** Points earned per Rs 100 of the sale total. */
      pointsPer100: z.number().int().min(0).max(1000).optional(),
      /** Value of one redeemed point, in paise (100 = Rs 1). */
      pointValuePaise: z.number().int().min(0).max(100_000).optional(),
    })
    .optional(),
});

export type UpdateShopSettingsInput = z.infer<typeof updateShopSettingsSchema>;

export const dailySalesReportSchema = z.object({
  date: dateSchema,
});

export const salesSummaryReportSchema = z.object({
  from: dateSchema,
  to: dateSchema,
});

export const gstSummaryReportSchema = z.object({
  from: dateSchema,
  to: dateSchema,
});

export const reportExportFormatSchema = z.enum(['json', 'csv', 'pdf']);

const reportFindSchema = z.string().trim().max(100).optional();

/** Product-wise sales and purchase lines share this query. `format` defaults to JSON. */
export const rangedReportQuerySchema = z.object({
  from: dateSchema,
  to: dateSchema,
  q: reportFindSchema,
  format: reportExportFormatSchema.optional(),
});

export const stockReportQuerySchema = z.object({
  q: reportFindSchema,
  format: reportExportFormatSchema.optional(),
});

export const dashboardAnalyticsSchema = z
  .object({
    days: z.coerce.number().int().min(1).max(90).optional(),
    /** Custom period (shop-local days, inclusive). Both or neither; overrides `days`. */
    from: dateSchema.optional(),
    to: dateSchema.optional(),
    lowStockThreshold: z.coerce.number().int().min(0).max(1000).optional(),
  })
  .refine((q) => (q.from === undefined) === (q.to === undefined), {
    message: 'from and to must be given together',
    path: ['from'],
  });

/** Pharmacy purchase-invoice line — amounts in rupees (converted to paise at import). */
export const pharmacyImportLineSchema = z.object({
  name: z.string().min(1).max(300),
  batchNumber: z.string().min(1).max(100),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
  mrp: z.number().positive(),
  saleRate: z.number().nonnegative(),
  /** What we charge the customer (selling price). Optional for backward compatibility with
   *  existing bulk-import JSON that never set it; omitted, it falls back to `mrp` (zero margin),
   *  same default as Purchase Import Review. Named distinctly from `saleRate` above, which
   *  (confusingly) is actually the purchase cost — see catalog.routes.ts's mapping. */
  sellingPrice: z.number().positive().optional(),
  quantity: z.number().int().positive(),
  freeQuantity: z.number().int().nonnegative().optional(),
  hsnCode: z.string().max(16).optional(),
  packSize: z.string().max(64).optional(),
  /** Tablets per strip. When set, `mrp` is the whole-strip MRP and is stored per tablet. */
  unitsPerPack: z.number().int().positive().max(100000).optional(),
  gstRatePercent: z.number().nonnegative().max(100).optional(),
});

export const pharmacyImportSchema = z
  .array(pharmacyImportLineSchema)
  .min(1, 'At least one import line is required')
  .max(500, 'Cannot import more than 500 lines at once');

export const purchaseMatchStatusSchema = z.enum(['MATCHED', 'UNMATCHED', 'NEW', 'SKIPPED']);
export const purchaseParseStatusSchema = z.enum(['OK', 'REVIEW_REQUIRED']);
export const purchaseUnitSchema = z.enum(['STRIP', 'BOTTLE', 'BOX', 'TUBE', 'SACHET', 'UNIT']);
export const purchaseBaseUnitSchema = z.enum(['TABLET', 'ML', 'G', 'CAPSULE', 'UNIT']);

export const updatePurchaseInvoiceItemSchema = z
  .object({
    id: uuidSchema,
    productId: uuidSchema.optional().nullable(),
    matchStatus: purchaseMatchStatusSchema,
    productName: z.string().min(1).max(300),
    hsnCode: z.string().max(16).optional().nullable(),
    batchNo: z.string().min(1).max(64),
    expDate: dateSchema,
    mrpPaise: paiseSchema,
    saleRatePaise: paiseSchema,
    cgstPercent: z.number().nonnegative().max(100),
    sgstPercent: z.number().nonnegative().max(100),
    /** Interstate purchases only — mutually exclusive with CGST/SGST on a given row (one pair is
     *  always 0). Defaults to 0 for every existing caller that doesn't send it. */
    igstPercent: z.number().nonnegative().max(100).optional().default(0),
    purchaseCostPaise: paiseSchema.optional().nullable(),
    quantity: z.number().int().positive(),
    purchaseUnit: purchaseUnitSchema.optional().nullable(),
    packSize: z.number().int().positive().max(100000).optional().nullable(),
    baseUnit: purchaseBaseUnitSchema.optional().nullable(),
    sellingPricePaise: paiseSchema.optional().nullable(),
    /** Per-tablet price. On a STRIP/TABLET review row this is the sale price of one tablet,
     *  not sale rate divided by pack size. */
    unitSellingPricePaise: paiseSchema.optional().nullable(),
    parseStatus: purchaseParseStatusSchema.optional(),
    /** Informational only — never fed into purchaseCostPaise/sellingPricePaise arithmetic. */
    freeQty: z.number().int().nonnegative().optional().nullable(),
    scheme: z.string().max(64).optional().nullable(),
    schemePercent: z.number().nonnegative().max(100).optional().nullable(),
    discountPercent: z.number().nonnegative().max(100).optional().nullable(),
    /** Manual-add only: overrides the auto-generated barcode for a NEW-match product.
     *  Ignored for a MATCHED row, which keeps its existing product's barcode. */
    barcodeValue: z.string().trim().min(6).max(32).optional().nullable(),
  })
  .superRefine((item, ctx) => {
    if (item.matchStatus === 'MATCHED' && !item.productId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'MATCHED items require productId',
        path: ['productId'],
      });
    }
    // sellingPricePaise is the ex-GST Sale Rate (docs/domain/gst-on-top-pricing.md) — GST is
    // added and capped at mrpPaise at sale time (addGstCapped()), so it is no longer rejected
    // for exceeding MRP here: a high ex-GST price simply charges at MRP with a thinner margin.
  });

export const updatePurchaseInvoiceItemsSchema = z.object({
  items: z.array(updatePurchaseInvoiceItemSchema).min(1).max(500),
  /** Whole-invoice discount; optional so a plain item-only save leaves it untouched. */
  billDiscountPaise: paiseSchema.optional(),
  /** "Total printed on the bill" — defaults server-side to grandTotal - billDiscount if omitted. */
  netAmountPaise: paiseSchema.optional(),
});

export type UpdatePurchaseInvoiceItemsInput = z.infer<typeof updatePurchaseInvoiceItemsSchema>;

/** Reviewed bill submitted with the original PDF. Nothing is stored until this is accepted. */
export const confirmPurchaseUploadItemSchema = updatePurchaseInvoiceItemSchema.and(
  z.object({
    sNo: z.number().int().positive().max(10000),
    amountPaise: paiseSchema,
    taxablePaise: paiseSchema,
    cgstPaise: paiseSchema,
    sgstPaise: paiseSchema,
    igstPaise: paiseSchema.optional().default(0),
    totalPaise: paiseSchema,
  }),
);

export const confirmPurchaseUploadSchema = z.object({
  invoice: z.object({
    billNo: z.string().trim().min(1).max(64),
    billDate: dateSchema,
    supplierName: z.string().trim().min(1).max(255),
    supplierGst: z.string().trim().max(32).optional().nullable(),
    buyerGst: z.string().trim().max(32).optional().nullable(),
    grandTotalPaise: paiseSchema,
    validationWarnings: z.array(z.string().max(500)).max(50).optional(),
    /** Whole-invoice discount; defaults to 0 when omitted. */
    billDiscountPaise: paiseSchema.optional(),
    /** "Total printed on the bill" — defaults to grandTotal - billDiscount when omitted. */
    netAmountPaise: paiseSchema.optional(),
  }),
  items: z.array(confirmPurchaseUploadItemSchema).min(1).max(500),
});

export type ConfirmPurchaseUploadInput = z.infer<typeof confirmPurchaseUploadSchema>;

// --- Integration settings (app_settings) ------------------------------------
//
// One schema per group, each `.strict()` so an unknown key is REJECTED rather than
// ignored. That matters here beyond tidiness: it is what stops a client smuggling a
// `shopId` (or any other field) into the body of a request whose shop must come from
// the access token alone.
//
// Every field is optional and nullable: a key absent from the patch is left untouched
// (so the UI can submit without re-typing a saved access token) and an explicit null
// clears it. `enabled`/`attachPdf` are the only booleans; everything else is text.

export const whatsappSettingsPatchSchema = z
  .object({
    enabled: z.boolean().optional(),
    provider: z.enum(['meta_cloud']).optional().nullable(),
    phone_number_id: z.string().max(64).optional().nullable(),
    access_token: z.string().min(1).max(1024).optional().nullable(),
    // Meta App Secret (32 hex chars today). webhook_verify_token is server-generated and
    // deliberately absent here, so a client can never set it.
    app_secret: z.string().min(1).max(256).optional().nullable(),
    template_name: z.string().max(120).optional().nullable(),
    template_lang: z.string().max(12).optional().nullable(),
    refill_template_name: z.string().max(120).optional().nullable(),
    attach_pdf: z.boolean().optional(),
    message_format: z.enum(['bill_number', 'savings']).optional().nullable(),
    // e.g. "v26.0" — Meta's Graph version, kept configurable so a deprecation is an
    // ops action rather than a code release.
    graph_version: z
      .string()
      .regex(/^v\d+\.\d+$/, 'Graph version must look like v26.0')
      .optional()
      .nullable(),
  })
  .strict();

export const notificationsSettingsPatchSchema = z
  .object({
    on_sale_completed: z.boolean().optional(),
    min_total_paise: z.number().int().min(0).max(100_000_000).optional(),
    refill_enabled: z.boolean().optional(),
    // 1-28 so the day exists in every month.
    refill_send_day: z.number().int().min(1).max(28).optional(),
    refill_send_hour: z.number().int().min(0).max(23).optional(),
    refill_send_minute: z.number().int().min(0).max(59).optional(),
  })
  .strict();

export type WhatsappSettingsPatchInput = z.infer<typeof whatsappSettingsPatchSchema>;
export type NotificationsSettingsPatchInput = z.infer<typeof notificationsSettingsPatchSchema>;

/** Explicit recipient for the Send-test-message button. Never a customer's number:
 *  the operator types the destination, and the endpoint reads no sale and no customer. */
export const whatsappTestSendSchema = z
  .object({
    recipient: z.string().min(1).max(32),
  })
  .strict();

export type WhatsappTestSendInput = z.infer<typeof whatsappTestSendSchema>;

const emailAddressSchema = z.string().trim().email().max(254);

/** Daily MD report + the SMTP account that sends it. Verification flags are absent
 *  on purpose: the server sets them only after a successful test connection or test email. */
export const emailSettingsPatchSchema = z
  .object({
    report_enabled: z.boolean().optional(),
    report_hour: z.number().int().min(0).max(23).optional(),
    smtp_host: z.string().trim().min(1).max(255).optional().nullable(),
    smtp_port: z.number().int().min(1).max(65535).optional(),
    smtp_secure: z.boolean().optional(),
    smtp_user: z.string().trim().min(1).max(254).optional().nullable(),
    smtp_password: z.string().min(1).max(1024).optional().nullable(),
    from_address: emailAddressSchema.optional().nullable(),
    from_name: z.string().trim().max(120).optional().nullable(),
    md_recipient: emailAddressSchema.optional().nullable(),
  })
  .strict();

export type EmailSettingsPatchInput = z.infer<typeof emailSettingsPatchSchema>;

/** Register this device as a POS terminal. `pairingCode` claims a slot reserved by "Add POS";
 *  omitted, the device takes a free slot directly. The code is never a credential. */
export const registerTerminalSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  pairingCode: z.string().trim().min(6).max(16).optional(),
});

export type RegisterTerminalInput = z.infer<typeof registerTerminalSchema>;

/** Opening float for the terminal's current drawer. A sale does not require this. */
export const openShiftSchema = z.object({
  openingFloatPaise: z.number().int().min(0),
});

export type OpenShiftInput = z.infer<typeof openShiftSchema>;

/** Cash added to or removed from the open drawer's float. */
export const shiftMovementSchema = z.object({
  type: z.enum(['CASH_IN', 'CASH_OUT']),
  amountPaise: z.number().int().positive(),
  reason: z.string().trim().min(1).max(200),
});

export type ShiftMovementInput = z.infer<typeof shiftMovementSchema>;

/** Counted drawer at close. Variance is recorded and never rejects the close. */
export const closeShiftSchema = z.object({
  countedCashPaise: z.number().int().min(0),
  closingNote: z.string().trim().max(500).optional(),
});

export type CloseShiftInput = z.infer<typeof closeShiftSchema>;

/** Admin force-close. Both fields are optional — the drawer may not have been counted. */
export const forceCloseShiftSchema = z.object({
  countedCashPaise: z.number().int().min(0).optional(),
  closingNote: z.string().trim().max(500).optional(),
});

export type ForceCloseShiftInput = z.infer<typeof forceCloseShiftSchema>;

/** Vendor-only. Total entitlement = plan.included_terminals + extraTerminals. */
export const setTerminalEntitlementSchema = z.object({
  extraTerminals: z.number().int().min(0).max(1000),
});

export type SetTerminalEntitlementInput = z.infer<typeof setTerminalEntitlementSchema>;

/** Vendor-only. Total entitlement = plan.included_user_seats + extraUserSeats. Mirrors
 *  setTerminalEntitlementSchema — user seats and POS terminal seats are independent
 *  entitlements, never combined into one number. */
export const setUserSeatEntitlementSchema = z.object({
  extraUserSeats: z.number().int().min(0).max(1000),
});

export type SetUserSeatEntitlementInput = z.infer<typeof setUserSeatEntitlementSchema>;

/** Adds an additional login to the CALLER'S OWN shop (self-service, pharmacy-admin path).
 *  No shopId field — the shop comes from the access token (requireShopId), never the
 *  request body. roleId is checked server-side against ASSIGNABLE_SHOP_ROLE_IDS
 *  (assignable-roles.ts), and creation is further capped by the shop's user-seat
 *  entitlement — see user-seats.service.ts. */
export const createShopUserSchema = z.object({
  username: z.string().min(1).max(100),
  displayName: z.string().min(1).max(255),
  password: newPasswordSchema,
  roleId: z.string().min(1),
  email: z.string().email().max(255).optional().nullable(),
  phone: z.string().max(32).optional().nullable(),
});

export type CreateShopUserInput = z.infer<typeof createShopUserSchema>;

/** Edit a staff user. Every field is optional; at least one is required. `email: null` removes the email. */
export const updateShopUserSchema = z
  .object({
    displayName: z.string().trim().min(1).max(255).optional(),
    username: z.string().trim().min(1).max(100).optional(),
    email: z.string().trim().email().max(255).nullable().optional(),
    roleId: z.string().min(1).optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: 'Nothing to update',
  });

export type UpdateShopUserInput = z.infer<typeof updateShopUserSchema>;

export const resetShopUserPasswordSchema = z.object({
  newPassword: newPasswordSchema,
});

export type ResetShopUserPasswordInput = z.infer<typeof resetShopUserPasswordSchema>;
