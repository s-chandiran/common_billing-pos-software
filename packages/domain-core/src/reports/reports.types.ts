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

export interface DashboardLowStockItem {
  productId: string;
  name: string;
  quantity: number;
}

export interface DashboardRecentSale {
  id: string;
  invoiceNumber: string;
  totalPaise: Paise;
  createdAt: string;
}

export interface DashboardAnalytics {
  todaysSaleCount: number;
  todaysRevenuePaise: Paise;
  totalProducts: number;
  lowStockCount: number;
  lowStockThreshold: number;
  inventoryValuePaise: Paise;
  trend: DashboardTrendPoint[];
  topProducts: DashboardTopProduct[];
  paymentMethods: DashboardPaymentMethod[];
  lowStockItems: DashboardLowStockItem[];
  recentSales: DashboardRecentSale[];
}

export interface ReportsRepository {
  getDailySales(shopId: string, date: string): Promise<DailySalesReport>;
  getSalesSummary(shopId: string, from: string, to: string): Promise<SalesSummaryReport>;
  getInventoryReport(shopId: string): Promise<InventoryReport>;
  getDashboardAnalytics(shopId: string, days: number, lowStockThreshold: number): Promise<DashboardAnalytics>;
}
