import type {
  DailySalesReport,
  DashboardAnalytics,
  InventoryReport,
  PaymentBreakdown,
  ReportsRepository,
  SalesSummaryReport,
} from '@retail-pos/domain-core';
import type { PaymentMethod } from '@retail-pos/shared-types';
import type { DbClient } from '../connection.js';

/** mysql2 returns BIGINT / DECIMAL aggregates as strings. */
function sqlInt(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

export class SqliteReportsRepository implements ReportsRepository {
  constructor(private readonly db: DbClient) {}

  async getDailySales(shopId: string, date: string): Promise<DailySalesReport> {
    const start = `${date}T00:00:00.000Z`;
    const end = `${date}T23:59:59.999Z`;

    const summary = await this.db.get<{ sale_count: number; total_paise: number }>(
      `SELECT COUNT(*) as sale_count, COALESCE(SUM(total_paise), 0) as total_paise
       FROM sales
       WHERE shop_id = ? AND status = 'COMPLETED' AND created_at >= ? AND created_at <= ?`,
      shopId,
      start,
      end,
    );

    const payments = await this.paymentBreakdown(shopId, start, end);

    return {
      date,
      saleCount: sqlInt(summary!.sale_count),
      totalPaise: sqlInt(summary!.total_paise),
      payments,
    };
  }

  async getSalesSummary(shopId: string, from: string, to: string): Promise<SalesSummaryReport> {
    const start = `${from}T00:00:00.000Z`;
    const end = `${to}T23:59:59.999Z`;

    const summary = await this.db.get<{ sale_count: number; total_paise: number }>(
      `SELECT COUNT(*) as sale_count, COALESCE(SUM(total_paise), 0) as total_paise
       FROM sales
       WHERE shop_id = ? AND status = 'COMPLETED' AND created_at >= ? AND created_at <= ?`,
      shopId,
      start,
      end,
    );

    const payments = await this.paymentBreakdown(shopId, start, end);
    const averageSalePaise =
      summary!.sale_count > 0 ? Math.floor(summary!.total_paise / summary!.sale_count) : 0;

    return {
      from,
      to,
      saleCount: sqlInt(summary!.sale_count),
      totalPaise: sqlInt(summary!.total_paise),
      averageSalePaise: sqlInt(averageSalePaise),
      payments,
    };
  }

  async getInventoryReport(shopId: string): Promise<InventoryReport> {
    const today = new Date().toISOString().slice(0, 10);

    // Pharmacy products carry no single price: each batch was bought/priced
    // separately, and `products.selling_price_paise` is only ever set once,
    // at first import — it goes stale the moment a later purchase brings the
    // same product in at a different rate. Valuing off batches (unexpired,
    // quantity > 0) prices each unit at what it actually cost, instead of
    // quantity(all batches) × whatever price happened to be on the product row.
    //
    // "Inventory Value" is a landed-cost figure — money tied up in stock,
    // i.e. quantity × purchase_price_paise (what the pharmacy paid per unit)
    // grossed up by the product's GST% — not a retail/MRP valuation. This is
    // what makes the dashboard figure reconcile exactly with a freshly
    // confirmed purchase invoice's own GST-inclusive "Total": the invoice's
    // pre-tax total is quantity × purchase rate summed across lines (same as
    // this query's pre-GST batch_value_paise), and its CGST/SGST rows are
    // that same total's GST% applied on top. A prior version of this query
    // used selling_price_paise instead, which values stock at what it would
    // sell for; that overstated "money tied up" by the retail markup (often
    // 4-5x for pharmacy goods). Retail products (below) still use
    // selling_price_paise because products.purchase price for a non-batch
    // retail item is never captured anywhere in this schema.
    //
    // The batch sum alone is not "sellable", though — a pharmacy sale also
    // has to clear inventory_balances (see availableQuantity's min(batch,
    // ledger) in catalog.repository.ts). A batch can carry quantity with no
    // matching ledger row at all (old test fixtures / ad-hoc SQL — the
    // documented "mirror-image" stock bug in .claude/CLAUDE.md), which reads
    // as in-stock here but is actually 0 sellable and would inflate this
    // total with phantom value. Cap each product's valued quantity at its
    // ledger balance, scaling valuePaise down proportionally when it does —
    // in the healthy case (batch sum == ledger) this is a no-op.
    const pharmacyRows = await this.db.all<{
      product_id: string;
      product_name: string;
      batch_quantity: number;
      batch_value_paise: number;
      ledger_quantity: number | null;
      gst_rate_percent: number;
    }>(
      `SELECT b.product_id, p.name as product_name, b.batch_quantity, b.batch_value_paise,
              ib.quantity as ledger_quantity, p.gst_rate_percent
       FROM (
         SELECT product_id, SUM(quantity) as batch_quantity, SUM(quantity * purchase_price_paise) as batch_value_paise
         FROM product_batches
         WHERE shop_id = ? AND quantity > 0 AND expiry_date >= ?
         GROUP BY product_id
       ) b
       JOIN products p ON p.id = b.product_id AND p.shop_id = ?
       LEFT JOIN inventory_balances ib ON ib.product_id = b.product_id AND ib.shop_id = ?
       WHERE p.is_pharmacy = 1`,
      shopId,
      today,
      shopId,
      shopId,
    );

    // Retail products have no batches at all — inventory_balances is the only
    // stock source, so the product-level price is the only price there is.
    const retailRows = await this.db.all<{
      product_id: string;
      product_name: string;
      quantity: number;
      selling_price_paise: number;
    }>(
      `SELECT ib.product_id, p.name as product_name, ib.quantity, p.selling_price_paise
       FROM inventory_balances ib
       JOIN products p ON p.id = ib.product_id AND p.shop_id = ib.shop_id
       WHERE ib.shop_id = ? AND ib.quantity > 0 AND p.is_pharmacy = 0
       ORDER BY p.name`,
      shopId,
    );

    const items = [
      ...pharmacyRows.map((row) => {
        const batchQuantity = sqlInt(row.batch_quantity);
        const batchValuePaise = sqlInt(row.batch_value_paise);
        const ledgerQuantity = sqlInt(row.ledger_quantity);
        const quantity = Math.min(batchQuantity, ledgerQuantity);
        const taxableValuePaise =
          batchQuantity > 0 ? Math.round((batchValuePaise * quantity) / batchQuantity) : 0;
        // Gross up to landed cost (see comment above the query) — matches a
        // freshly confirmed purchase invoice's own GST-inclusive total.
        const gstPaise = Math.round((taxableValuePaise * row.gst_rate_percent) / 100);
        const valuePaise = taxableValuePaise + gstPaise;
        return {
          productId: row.product_id,
          productName: row.product_name,
          quantity,
          // Weighted average landed cost across that product's batches —
          // valuePaise remains the authoritative figure when batch prices differ.
          unitPricePaise: quantity > 0 ? Math.round(valuePaise / quantity) : 0,
          valuePaise,
        };
      }),
      ...retailRows.map((row) => ({
        productId: row.product_id,
        productName: row.product_name,
        quantity: sqlInt(row.quantity),
        unitPricePaise: sqlInt(row.selling_price_paise),
        valuePaise: sqlInt(row.quantity) * sqlInt(row.selling_price_paise),
      })),
    ].sort((a, b) => a.productName.localeCompare(b.productName));

    const totalValuePaise = items.reduce((sum, item) => sum + item.valuePaise, 0);

    return {
      itemCount: items.length,
      totalValuePaise,
      items,
    };
  }

  async getDashboardAnalytics(
    shopId: string,
    days: number,
    lowStockThreshold: number,
  ): Promise<DashboardAnalytics> {
    const today = new Date();
    const todayStr = today.toISOString().slice(0, 10);
    const fromDate = new Date(today);
    fromDate.setUTCDate(fromDate.getUTCDate() - (days - 1));
    const fromStr = fromDate.toISOString().slice(0, 10);
    const rangeStart = `${fromStr}T00:00:00.000Z`;
    const rangeEnd = `${todayStr}T23:59:59.999Z`;

    const todaySummary = await this.getDailySales(shopId, todayStr);
    const inventory = await this.getInventoryReport(shopId);

    const productCount = await this.db.get<{ c: number }>(
      'SELECT COUNT(*) as c FROM products WHERE shop_id = ? AND is_active = 1',
      shopId,
    );

    const trendRows = await this.db.all<{
      sale_date: string;
      sale_count: number;
      revenue_paise: number;
    }>(
      `SELECT SUBSTRING(created_at, 1, 10) as sale_date,
              COUNT(*) as sale_count,
              COALESCE(SUM(total_paise), 0) as revenue_paise
       FROM sales
       WHERE shop_id = ? AND status = 'COMPLETED'
         AND created_at >= ? AND created_at <= ?
       GROUP BY SUBSTRING(created_at, 1, 10)
       ORDER BY sale_date`,
      shopId,
      rangeStart,
      rangeEnd,
    );

    const trendMap = new Map(trendRows.map((row) => [row.sale_date, row]));
    const trend = Array.from({ length: days }, (_, index) => {
      const date = new Date(fromDate);
      date.setUTCDate(date.getUTCDate() + index);
      const dateStr = date.toISOString().slice(0, 10);
      const row = trendMap.get(dateStr);
      return {
        date: dateStr,
        saleCount: sqlInt(row?.sale_count),
        revenuePaise: sqlInt(row?.revenue_paise),
      };
    });

    const topProducts = await this.db.all<{
      name: string;
      quantity: number;
      revenue_paise: number;
    }>(
      `SELECT p.name as name,
              SUM(si.quantity) as quantity,
              COALESCE(SUM(si.line_total_paise), 0) as revenue_paise
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       JOIN products p ON p.id = si.product_id
       WHERE s.shop_id = ? AND s.status = 'COMPLETED'
         AND s.created_at >= ? AND s.created_at <= ?
       GROUP BY p.name
       ORDER BY quantity DESC
       LIMIT 10`,
      shopId,
      rangeStart,
      rangeEnd,
    );

    const paymentRows = await this.paymentBreakdown(shopId, rangeStart, rangeEnd);

    const lowStockItems = await this.db.all<{
      product_id: string;
      product_name: string;
      quantity: number;
    }>(
      `SELECT ib.product_id, p.name as product_name, ib.quantity
       FROM inventory_balances ib
       JOIN products p ON p.id = ib.product_id AND p.shop_id = ib.shop_id
       WHERE ib.shop_id = ? AND ib.quantity <= ?
       ORDER BY ib.quantity ASC, p.name
       LIMIT 20`,
      shopId,
      lowStockThreshold,
    );

    const lowStockCountRow = await this.db.get<{ c: number }>(
      `SELECT COUNT(*) as c
       FROM inventory_balances ib
       JOIN products p ON p.id = ib.product_id AND p.shop_id = ib.shop_id
       WHERE ib.shop_id = ? AND ib.quantity <= ?`,
      shopId,
      lowStockThreshold,
    );

    const recentSales = await this.db.all<{
      id: string;
      invoice_number: string;
      total_paise: number;
      created_at: string;
    }>(
      `SELECT id, invoice_number, total_paise, created_at
       FROM sales
       WHERE shop_id = ? AND status = 'COMPLETED'
       ORDER BY created_at DESC
       LIMIT 8`,
      shopId,
    );

    return {
      todaysSaleCount: sqlInt(todaySummary.saleCount),
      todaysRevenuePaise: sqlInt(todaySummary.totalPaise),
      totalProducts: sqlInt(productCount?.c),
      lowStockCount: sqlInt(lowStockCountRow?.c),
      lowStockThreshold,
      inventoryValuePaise: sqlInt(inventory.totalValuePaise),
      trend,
      topProducts: topProducts.map((row) => ({
        name: row.name,
        quantity: sqlInt(row.quantity),
        revenuePaise: sqlInt(row.revenue_paise),
      })),
      paymentMethods: paymentRows.map((row) => ({
        method: row.method,
        transactionCount: sqlInt(row.transactionCount),
        revenuePaise: sqlInt(row.totalPaise),
      })),
      lowStockItems: lowStockItems.map((row) => ({
        productId: row.product_id,
        name: row.product_name,
        quantity: sqlInt(row.quantity),
      })),
      recentSales: recentSales.map((row) => ({
        id: row.id,
        invoiceNumber: row.invoice_number,
        totalPaise: sqlInt(row.total_paise),
        createdAt: row.created_at,
      })),
    };
  }

  private async paymentBreakdown(
    shopId: string,
    start: string,
    end: string,
  ): Promise<PaymentBreakdown[]> {
    const rows = await this.db.all<{
      method: string;
      transaction_count: number;
      total_paise: number;
    }>(
      `SELECT sp.method, COUNT(DISTINCT sp.sale_id) as transaction_count, COALESCE(SUM(sp.amount_paise), 0) as total_paise
       FROM payments sp
       JOIN sales s ON s.id = sp.sale_id
       WHERE s.shop_id = ? AND s.status = 'COMPLETED' AND s.created_at >= ? AND s.created_at <= ?
       GROUP BY sp.method
       ORDER BY sp.method`,
      shopId,
      start,
      end,
    );

    return rows.map((row) => ({
      method: row.method as PaymentMethod,
      totalPaise: sqlInt(row.total_paise),
      transactionCount: sqlInt(row.transaction_count),
    }));
  }
}
