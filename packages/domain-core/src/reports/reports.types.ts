import type { PaymentMethod, Paise } from '@retail-pos/shared-types';

export interface PaymentBreakdown {
  method: PaymentMethod;
  totalPaise: Paise;
  transactionCount: number;
}

export interface DailySalesReport {
  date: string;
  saleCount: number;
  totalPaise: Paise;
  payments: PaymentBreakdown[];
}

/** One GST rate slab (cgst% + sgst%). Sale line totals are tax-inclusive, so
 *  taxableValuePaise = grossPaise - cgstPaise - sgstPaise. */
export interface GstSlabRow {
  ratePercent: number;
  billCount: number;
  grossPaise: Paise;
  taxableValuePaise: Paise;
  cgstPaise: Paise;
  sgstPaise: Paise;
  totalTaxPaise: Paise;
}

export interface GstSummaryReport {
  from: string;
  to: string;
  slabs: GstSlabRow[];
  /** `billCount` is distinct bills across all slabs, not the sum of the per-slab counts. */
  totals: Omit<GstSlabRow, 'ratePercent'>;
}

export interface DashboardRange {
  from: string;
  to: string;
}

export interface SalesSummaryReport {
  from: string;
  to: string;
  saleCount: number;
  totalPaise: Paise;
  averageSalePaise: Paise;
  payments: PaymentBreakdown[];
}

export interface InventoryReportItem {
  productId: string;
  productName: string;
  quantity: number;
  unitPricePaise: Paise;
  valuePaise: Paise;
}

export interface InventoryReport {
  itemCount: number;
  totalValuePaise: Paise;
  items: InventoryReportItem[];
}

export interface DashboardTrendPoint {
  date: string;
  saleCount: number;
  revenuePaise: Paise;
  /** Units sold that day — `SUM(sale_items.quantity)` over COMPLETED sales. */
  itemCount: number;
}

export interface DashboardTopProduct {
  name: string;
  quantity: number;
  revenuePaise: Paise;
}

export interface DashboardPaymentMethod {
  method: PaymentMethod;
  transactionCount: number;
  revenuePaise: Paise;
}

/**
 * `CRITICAL` when `quantity <= floor(lowStockThreshold / 2)`, `LOW` otherwise.
 * Both statuses are below the shop's low-stock threshold — there is no
 * per-product reorder level in the schema, so the split is derived.
 */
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
  quantity: number;
  /** Calendar days until expiry in shop time: -1 yesterday, 0 today, 1 tomorrow. */
  daysLeft: number;
}

/**
 * Counts are distinct *products*; `items` are individual batches. Eligibility for
 * every bucket is `shop_id = ? AND quantity > 0`; `within7` is a subset of `within30`.
 */
export interface DashboardExpiry {
  expiredCount: number;
  within7Count: number;
  within30Count: number;
  items: DashboardExpiryItem[];
}

/** The tender shown for a bill: one method, `'SPLIT'` for mixed, `null` when unpaid. */
export type DashboardPaymentLabel = PaymentMethod | 'SPLIT' | null;

export interface DashboardRecentSale {
  id: string;
  invoiceNumber: string;
  totalPaise: Paise;
  createdAt: string;
  paymentMethod: DashboardPaymentLabel;
}

export interface DashboardAnalytics {
  todaysSaleCount: number;
  todaysRevenuePaise: Paise;
  totalProducts: number;
  lowStockCount: number;
  criticalStockCount: number;
  lowStockThreshold: number;
  inventoryValuePaise: Paise;
  trend: DashboardTrendPoint[];
  topProducts: DashboardTopProduct[];
  paymentMethods: DashboardPaymentMethod[];
  lowStockItems: DashboardLowStockItem[];
  expiry: DashboardExpiry;
  recentSales: DashboardRecentSale[];
}

export interface ReportsRepository {
  getDailySales(shopId: string, date: string): Promise<DailySalesReport>;
  getSalesSummary(shopId: string, from: string, to: string): Promise<SalesSummaryReport>;
  getGstSummary(shopId: string, from: string, to: string): Promise<GstSummaryReport>;
  getInventoryReport(shopId: string): Promise<InventoryReport>;
  /** `range`, when given, replaces the "`days` ending today" window with explicit shop-local days. */
  getDashboardAnalytics(
    shopId: string,
    days: number,
    lowStockThreshold: number,
    range?: DashboardRange,
  ): Promise<DashboardAnalytics>;
}
