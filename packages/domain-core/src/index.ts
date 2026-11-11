export type { RepositoryPort, UnitOfWork } from './ports/unit-of-work.js';
export { DomainError } from './errors/domain-error.js';
export {
  ADMIN_PORTAL_PERMISSION,
  AuthService,
  hasPermission,
  isAdminMfaGated,
  normalizeTenantCode,
} from './auth/auth.service.js';
export { CatalogService } from './catalog/catalog.service.js';
export { compactProductQrCode, parseProductQrUrl } from './catalog/product-qr-url.js';
export type {
  AccessTokenPayload,
  AdminMfaPolicy,
  AdminMfaRequiredResult,
  MfaTokenPayload,
  AuthUnitOfWork,
  AuthUser,
  CreatePasswordResetTokenInput,
  CurrentLicenseRecord,
  LicenseSummary,
  LicenseWarning,
  LoginResult,
  PasswordResetTokenRecord,
  PasswordResetTokenRepository,
  RefreshResult,
  RenewalOnlyLoginResult,
  RenewalTokenPayload,
  SessionRecord,
  SessionRepository,
  TransactionRunner,
  TenantRecord,
  TenantRepository,
  TerminalRecord,
  TerminalRepository,
  TokenSigner,
  UserRepository,
} from './auth/auth.types.js';
export { CustomersService, normalizePhone } from './customers/customers.service.js';
export type {
  CreateCustomerInput,
  Customer,
  CustomersRepository,
  GenderCode,
  ListCustomersOptions,
  UpdateCustomerInput,
} from './customers/customers.types.js';
export { evaluateLicense } from './licensing/license-policy.js';
export type { CurrentLicense, LicenseState } from './licensing/license-policy.js';
export { InventoryService } from './inventory/inventory.service.js';
export type {
  AdjustmentInput,
  InventoryBalance,
  InventoryRepository,
  OpeningStockInput,
  RecordMovementInput,
  StockMovement,
} from './inventory/inventory.types.js';
export { ReportsService } from './reports/reports.service.js';
export { REPORT_ROW_CAP } from './reports/reports.types.js';
export type {
  DailySalesReport,
  DashboardAnalytics,
  DashboardExpiry,
  DashboardExpiryItem,
  DashboardLowStockItem,
  DashboardPaymentLabel,
  DashboardPaymentMethod,
  DashboardRange,
  DashboardRecentSale,
  DashboardStockStatus,
  DashboardTopProduct,
  DashboardTrendPoint,
  GstSlabRow,
  GstSummaryReport,
  InventoryReport,
  InventoryReportItem,
  PaymentBreakdown,
  ProductSalesReport,
  ProductSalesRow,
  PurchaseLineRow,
  PurchaseLinesReport,
  ReportsRepository,
  SalesSummaryReport,
  StockReport,
  StockReportRow,
} from './reports/reports.types.js';
export { SalesService } from './sales/sales.service.js';
export { buildSaleCommit, formatInvoiceNumber } from './sales/build-sale-commit.js';
export { buildReturnCommit, formatReturnNumber, formatVoidNumber } from './sales/build-return-commit.js';
export { splitGst } from './sales/gst.js';
export { earnedPointsToReverse, loyaltyDiscountFor, loyaltyPointsEarned } from './sales/loyalty.js';
export type { GstSplit } from './sales/gst.js';
export type {
  CreateSaleRequest,
  FefoAllocator,
  FefoBatch,
  IdempotencyRecord,
  ReturnCommitLine,
  ReturnCommitPayload,
  ReturnSaleItemRequest,
  ReturnSaleRequest,
  ReturnSaleResult,
  SaleBuildContext,
  SaleCommitItem,
  SaleCommitPayload,
  SaleItemForReturn,
  SaleProductContext,
  SaleResult,
  SalesRepository,
  VoidSaleRequest,
  VoidSaleResult,
} from './sales/sales.types.js';
export type {
  CatalogRepository,
  CatalogStockBatch,
  Category,
  CreateBatchInput,
  CreateCategoryInput,
  CreateProductInput,
  MedicineDetails,
  PharmacyImportAction,
  PharmacyImportLineInput,
  PharmacyImportLineResult,
  PharmacyImportSummary,
  Product,
  ProductBatch,
  ProductMatchMode,
  ProductNameMatch,
  ProductSearchOutcome,
} from './catalog/catalog.types.js';
