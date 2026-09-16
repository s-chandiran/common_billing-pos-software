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

export const loginSchema = z.object({
  tenantCode: tenantCodeSchema.optional(),
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(200),
});

export type LoginInput = z.infer<typeof loginSchema>;

export const createTenantSchema = z.object({
  tenantCode: tenantCodeSchema,
  displayName: z.string().min(1).max(255),
  contactName: z.string().max(255).optional().nullable(),
  contactPhone: z.string().max(32).optional().nullable(),
  contactEmail: z.string().email().max(255).optional().nullable(),
  adminUsername: z.string().min(1).max(100),
  adminPassword: z.string().min(6).max(200),
});

export type CreateTenantInput = z.infer<typeof createTenantSchema>;

/** Self-service pharmacy signup — unverified for now (no email/OTP), so
 *  contact fields are optional bookkeeping only and are never written to
 *  users.email/users.phone (those stay reserved for a verified identity,
 *  added when the paid-plan upgrade path needs it). */
export const signupTenantSchema = z.object({
  tenantCode: tenantCodeSchema,
  displayName: z.string().min(1).max(255),
  adminUsername: z.string().min(1).max(100),
  adminPassword: z.string().min(6).max(200),
  contactName: z.string().max(255).optional().nullable(),
  contactPhone: z.string().max(32).optional().nullable(),
  contactEmail: z.string().email().max(255).optional().nullable(),
});

export type SignupTenantInput = z.infer<typeof signupTenantSchema>;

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
});

export const createSaleSchema = z.object({
  clientTransactionId: uuidSchema,
  customerId: uuidSchema.optional(),
  items: z.array(saleItemSchema).min(1),
  payments: z.array(salePaymentSchema).min(1),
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

export const createReturnSchema = z.object({
  clientTransactionId: uuidSchema,
  items: z.array(returnSaleItemSchema).min(1),
  reason: z.string().max(500).optional().nullable(),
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
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().positive().max(200).default(25),
});

export type SaleSearchInput = z.infer<typeof saleSearchSchema>;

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

export const createBatchSchema = z
  .object({
    batchNumber: z.string().min(1).max(100),
    expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
    purchasePricePaise: paiseSchema,
    sellingPricePaise: paiseSchema,
    mrpPaise: paiseSchema,
    quantity: z.number().int().nonnegative(),
  })
  .refine((data) => data.sellingPricePaise <= data.mrpPaise, {
    message: 'sellingPricePaise cannot exceed mrpPaise',
    path: ['sellingPricePaise'],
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

export const productSearchSchema = z.object({
  q: z.string().min(1).max(200).optional(),
  barcode: z.string().min(1).max(100).optional(),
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
});

export type UpdateShopSettingsInput = z.infer<typeof updateShopSettingsSchema>;

export const dailySalesReportSchema = z.object({
  date: dateSchema,
});

export const salesSummaryReportSchema = z.object({
  from: dateSchema,
  to: dateSchema,
});

export const dashboardAnalyticsSchema = z.object({
  days: z.coerce.number().int().min(1).max(90).optional(),
  lowStockThreshold: z.coerce.number().int().min(0).max(1000).optional(),
});

/** Pharmacy purchase-invoice line — amounts in rupees (converted to paise at import). */
export const pharmacyImportLineSchema = z.object({
  name: z.string().min(1).max(300),
  batchNumber: z.string().min(1).max(100),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
  mrp: z.number().positive(),
  saleRate: z.number().nonnegative(),
  quantity: z.number().int().positive(),
  freeQuantity: z.number().int().nonnegative().optional(),
  hsnCode: z.string().max(16).optional(),
  packSize: z.string().max(64).optional(),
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
    purchaseCostPaise: paiseSchema.optional().nullable(),
    quantity: z.number().int().positive(),
    purchaseUnit: purchaseUnitSchema.optional().nullable(),
    packSize: z.number().int().positive().max(100000).optional().nullable(),
    baseUnit: purchaseBaseUnitSchema.optional().nullable(),
    sellingPricePaise: paiseSchema.optional().nullable(),
    parseStatus: purchaseParseStatusSchema.optional(),
  })
  .superRefine((item, ctx) => {
    if (item.matchStatus === 'MATCHED' && !item.productId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'MATCHED items require productId',
        path: ['productId'],
      });
    }
  });

export const updatePurchaseInvoiceItemsSchema = z.object({
  items: z.array(updatePurchaseInvoiceItemSchema).min(1).max(500),
});

export type UpdatePurchaseInvoiceItemsInput = z.infer<typeof updatePurchaseInvoiceItemsSchema>;
