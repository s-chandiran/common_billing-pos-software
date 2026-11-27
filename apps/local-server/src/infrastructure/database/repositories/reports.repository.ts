import type {
  DailySalesReport,
  DashboardAnalytics,
  DashboardExpiry,
  DashboardRange,
  DashboardLowStockItem,
  DashboardRecentSale,
  GstSlabRow,
  GstSummaryReport,
  InventoryReport,
  PaymentBreakdown,
  ProductSalesReport,
  PurchaseLinesReport,
  ReportsRepository,
  SalesSummaryReport,
  StockReport,
} from '@retail-pos/domain-core';
import { REPORT_ROW_CAP } from '@retail-pos/domain-core';
import type { PaymentMethod } from '@retail-pos/shared-types';
import { buildNameLikePattern } from './catalog.repository.js';
import type { DbClient } from '../connection.js';

/** mysql2 returns BIGINT / DECIMAL aggregates as strings. */
function sqlInt(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/**
 * The shop's business day. This is the **single seam** for shop-local time: there is
 * no per-shop timezone column in the schema and the product is India-only for now, so
 * "the shop's timezone" resolves to this one constant — the same fixed zone the receipt
 * renderers print in. Reading the server process's zone instead would roll every report
 * day over at the wrong hour on a UTC container. When a `shops.timezone` column is
 * added, this is the only place that has to learn to read it.
 */
const SHOP_TIME_ZONE = 'Asia/Kolkata';

/** Shop-local calendar date and hour. `en-CA` dates are `YYYY-MM-DD`. Hour `24` (midnight
 *  on some engines) is folded back to `0`. This is the clock the daily MD email uses,
 *  so a report cannot be scheduled off the server process's own zone. */
export function shopLocalClock(now = new Date()): { date: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SHOP_TIME_ZONE,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(now);
  const at = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return {
    date: `${at('year')}-${at('month')}-${at('day')}`,
    hour: Number(at('hour')) % 24,
    minute: Number(at('minute')) || 0,
  };
}

/** `YYYY-MM-DD` in shop time. */
function shopToday(now = new Date()): string {
  return shopLocalClock(now).date;
}

/** `YYYY-MM-DD` `days` after `date`, both read as plain calendar dates. */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Whole calendar days from `from` to `to`: -1 yesterday, 0 today, 1 tomorrow. */
function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from.slice(0, 10)}T00:00:00.000Z`);
  const b = Date.parse(`${to.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/** Minutes east of UTC in the shop's zone at `instant` (+330 for IST). */
function shopOffsetMinutes(instant: Date): number {
  // Formatting the instant in the zone and re-reading it as if it were UTC gives
  // the offset without hard-coding one — a zone with DST computes per instant.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SHOP_TIME_ZONE,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const at = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    at('year'),
    at('month') - 1,
    at('day'),
    at('hour') % 24,
    at('minute'),
    at('second'),
  );
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

/** The UTC instant at which shop-local calendar day `date` begins, as an ISO string. */
function localDayStartUtc(date: string): string {
  const naive = Date.parse(`${date}T00:00:00.000Z`);
  // The offset is looked up at the naive instant, then re-checked at the corrected
  // one, which settles the DST-transition case for any future zone.
  const first = shopOffsetMinutes(new Date(naive));
  const corrected = naive - first * 60_000;
  const second = shopOffsetMinutes(new Date(corrected));
  return new Date(naive - second * 60_000).toISOString();
}

/**
 * A window of shop-local calendar days, expressed for SQL.
 *
 * `startUtc`/`endUtcExclusive` are exact UTC instants for the local day boundaries, so
 * the `WHERE` clause stays a plain indexed string range on `created_at` — never
 * `WHERE DATE(CONVERT_TZ(created_at, …)) BETWEEN …`, which would defeat
 * `idx_sales_created_at`. The conversion appears only in `localDateExpr`, used for
 * `SELECT`/`GROUP BY` bucketing.
 */
interface DayWindow {
  from: string;
  to: string;
  startUtc: string;
  endUtcExclusive: string;
  /** Bind `offsetMinutes` wherever `localDateExpr` is interpolated. */
  offsetMinutes: number;
}

function dayWindow(from: string, to: string): DayWindow {
  const startUtc = localDayStartUtc(from);
  return {
    from,
    to,
    startUtc,
    endUtcExclusive: localDayStartUtc(addDays(to, 1)),
    offsetMinutes: shopOffsetMinutes(new Date(startUtc)),
  };
}

/**
 * SQL expression bucketing `<alias>.created_at` (an ISO-8601 UTC `VARCHAR`) into a
 * shop-local `YYYY-MM-DD`. Takes the offset as a bind parameter so the zone constant
 * above stays the only definition — no `'+05:30'` literal in any query string.
 */
function localDateExpr(alias: string): string {
  return `DATE_FORMAT(DATE_ADD(STR_TO_DATE(SUBSTRING(${alias}.created_at, 1, 19), '%Y-%m-%dT%H:%i:%s'), INTERVAL ? MINUTE), '%Y-%m-%d')`;
}

/** `LIKE ? ESCAPE '\\'` clause. A blank find adds nothing. */
function nameLike(expr: string, q: string | null): { sql: string; params: string[] } {
  const term = q?.trim() ?? '';
  if (!term) return { sql: '', params: [] };
  return {
    sql: ` AND ${expr} LIKE ? ESCAPE '\\\\'`,
    params: [buildNameLikePattern(term, 'CONTAINS')],
  };
}

function capRows<T>(rows: T[]): { rows: T[]; truncated: boolean } {
  if (rows.length <= REPORT_ROW_CAP) return { rows, truncated: false };
  return { rows: rows.slice(0, REPORT_ROW_CAP), truncated: true };
}

export class SqliteReportsRepository implements ReportsRepository {
  constructor(private readonly db: DbClient) {}

  async getDailySales(shopId: string, date: string): Promise<DailySalesReport> {
    const window = dayWindow(date, date);
    const summary = await this.saleTotals(shopId, window);
    const payments = await this.paymentBreakdown(shopId, window);

    return {
      date,
      saleCount: summary.saleCount,
      totalPaise: summary.totalPaise,
      payments,
    };
  }

  async getSalesSummary(shopId: string, from: string, to: string): Promise<SalesSummaryReport> {
    const window = dayWindow(from, to);
    const summary = await this.saleTotals(shopId, window);
    const payments = await this.paymentBreakdown(shopId, window);
    const averageSalePaise =
      summary.saleCount > 0 ? Math.floor(summary.totalPaise / summary.saleCount) : 0;

    return {
      from,
      to,
      saleCount: summary.saleCount,
      totalPaise: summary.totalPaise,
      averageSalePaise,
      payments,
    };
  }

  /**
   * GST by rate slab over a shop-local day window. Only COMPLETED bills count, so a fully
   * returned/void bill drops out; a *partial* return leaves its bill COMPLETED and is not
   * netted (documented gap). Line totals are tax-inclusive: taxable = line total - cgst - sgst.
   * sale_items is reached through `sales`, which carries the `shop_id` ownership check.
   */
  async getGstSummary(shopId: string, from: string, to: string): Promise<GstSummaryReport> {
    const window = dayWindow(from, to);
    const rows = await this.db.all<{
      rate_percent: number;
      bill_count: number;
      gross_paise: number;
      cgst_paise: number;
      sgst_paise: number;
    }>(
      `SELECT ROUND(si.cgst_rate_percent + si.sgst_rate_percent, 2) AS rate_percent,
              COUNT(DISTINCT s.id) AS bill_count,
              COALESCE(SUM(si.line_total_paise), 0) AS gross_paise,
              COALESCE(SUM(si.cgst_paise), 0) AS cgst_paise,
              COALESCE(SUM(si.sgst_paise), 0) AS sgst_paise
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.shop_id = ? AND s.status = 'COMPLETED'
         AND s.created_at >= ? AND s.created_at < ?
       GROUP BY ROUND(si.cgst_rate_percent + si.sgst_rate_percent, 2)
       ORDER BY rate_percent`,
      shopId,
      window.startUtc,
      window.endUtcExclusive,
    );

    const slabs: GstSlabRow[] = rows.map((row) => {
      const grossPaise = sqlInt(row.gross_paise);
      const cgstPaise = sqlInt(row.cgst_paise);
      const sgstPaise = sqlInt(row.sgst_paise);
      return {
        ratePercent: Number(row.rate_percent),
        billCount: sqlInt(row.bill_count),
        grossPaise,
        taxableValuePaise: grossPaise - cgstPaise - sgstPaise,
        cgstPaise,
        sgstPaise,
        totalTaxPaise: cgstPaise + sgstPaise,
      };
    });

    const billRow = await this.db.get<{ bill_count: number }>(
      `SELECT COUNT(DISTINCT s.id) AS bill_count
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.shop_id = ? AND s.status = 'COMPLETED'
         AND s.created_at >= ? AND s.created_at < ?`,
      shopId,
      window.startUtc,
      window.endUtcExclusive,
    );

    const sum = (pick: (row: GstSlabRow) => number) => slabs.reduce((acc, row) => acc + pick(row), 0);
    return {
      from,
      to,
      slabs,
      totals: {
        billCount: sqlInt(billRow?.bill_count),
        grossPaise: sum((r) => r.grossPaise),
        taxableValuePaise: sum((r) => r.taxableValuePaise),
        cgstPaise: sum((r) => r.cgstPaise),
        sgstPaise: sum((r) => r.sgstPaise),
        totalTaxPaise: sum((r) => r.totalTaxPaise),
      },
    };
  }

  /** Bill count and revenue over a shop-local day window. */
  private async saleTotals(
    shopId: string,
    window: DayWindow,
  ): Promise<{ saleCount: number; totalPaise: number }> {
    const row = await this.db.get<{ sale_count: number; total_paise: number }>(
      `SELECT COUNT(*) as sale_count, COALESCE(SUM(total_paise), 0) as total_paise
       FROM sales
       WHERE shop_id = ? AND status = 'COMPLETED'
         AND created_at >= ? AND created_at < ?`,
      shopId,
      window.startUtc,
      window.endUtcExclusive,
    );

    return { saleCount: sqlInt(row?.sale_count), totalPaise: sqlInt(row?.total_paise) };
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
         -- Prefer the exact purchase-line amount (original_amount_paise/original_base_quantity,
         -- migration 054) when this batch still corresponds to the one purchase line it was
         -- created from (original_base_quantity set, nothing sold yet, i.e. quantity still
         -- equals it) — reconciles exactly with the invoice total. Pre-migration batches, and
         -- any batch since topped up by a later purchase (original_base_quantity deliberately
         -- left NULL then, see purchases.repository.ts confirm()), fall back to
         -- quantity * purchase_price_paise, which can drift from the invoice total by a few
         -- paise per batch when the per-base-unit cost didn't divide evenly.
         SELECT product_id, SUM(quantity) as batch_quantity,
                SUM(
                  CASE
                    WHEN original_amount_paise IS NOT NULL AND original_base_quantity > 0
                         AND quantity = original_base_quantity
                      THEN original_amount_paise
                    ELSE quantity * purchase_price_paise
                  END
                ) as batch_value_paise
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

  async getProductSales(shopId: string, from: string, to: string, q: string | null): Promise<ProductSalesReport> {
    const window = dayWindow(from, to);
    const name = nameLike('p.name', q);
    const rows = await this.db.all<{
      product_name: string;
      quantity: number;
      amount_paise: number;
    }>(
      `SELECT p.name AS product_name,
              SUM(si.quantity) AS quantity,
              COALESCE(SUM(si.line_total_paise), 0) AS amount_paise
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       JOIN products p ON p.id = si.product_id AND p.shop_id = s.shop_id
       WHERE s.shop_id = ? AND s.status = 'COMPLETED'
         AND s.created_at >= ? AND s.created_at < ?${name.sql}
       GROUP BY p.id, p.name
       ORDER BY p.name
       LIMIT ?`,
      shopId,
      window.startUtc,
      window.endUtcExclusive,
      ...name.params,
      REPORT_ROW_CAP + 1,
    );
    const capped = capRows(rows);
    return {
      from,
      to,
      query: q?.trim() || null,
      truncated: capped.truncated,
      rows: capped.rows.map((row) => ({
        productName: row.product_name,
        quantity: sqlInt(row.quantity),
        amountPaise: sqlInt(row.amount_paise),
      })),
    };
  }

  async getPurchaseLines(shopId: string, from: string, to: string, q: string | null): Promise<PurchaseLinesReport> {
    const productExpr = `COALESCE(NULLIF(pii.product_catalog_name, ''), pii.product_name)`;
    const name = nameLike(productExpr, q);
    const rows = await this.db.all<{
      bill_date: string;
      bill_no: string;
      supplier_name: string;
      product_name: string;
      batch_no: string;
      quantity: number;
      amount_paise: number;
    }>(
      `SELECT pi.bill_date, pi.bill_no, pi.supplier_name,
              ${productExpr} AS product_name,
              pii.batch_no, pii.quantity, pii.amount_paise
       FROM purchase_invoice_items pii
       JOIN purchase_invoices pi ON pi.id = pii.invoice_id
       WHERE pi.shop_id = ? AND pi.status = 'CONFIRMED'
         AND pi.bill_date >= ? AND pi.bill_date <= ?${name.sql}
       ORDER BY pi.bill_date, pi.bill_no, pii.s_no
       LIMIT ?`,
      shopId,
      from,
      to,
      ...name.params,
      REPORT_ROW_CAP + 1,
    );
    const capped = capRows(rows);
    return {
      from,
      to,
      query: q?.trim() || null,
      truncated: capped.truncated,
      rows: capped.rows.map((row) => ({
        billDate: row.bill_date,
        billNo: row.bill_no,
        supplierName: row.supplier_name,
        productName: row.product_name,
        batchNo: row.batch_no,
        quantity: sqlInt(row.quantity),
        amountPaise: sqlInt(row.amount_paise),
      })),
    };
  }

  async getStockReport(shopId: string, q: string | null): Promise<StockReport> {
    const name = nameLike('p.name', q);
    const rows = await this.db.all<{
      product_name: string;
      batch_number: string;
      expiry_date: string;
      quantity: number;
    }>(
      `SELECT p.name AS product_name, b.batch_number, b.expiry_date, b.quantity
       FROM product_batches b
       JOIN products p ON p.id = b.product_id AND p.shop_id = b.shop_id
       WHERE b.shop_id = ? AND b.quantity > 0${name.sql}
       ORDER BY p.name, b.expiry_date, b.batch_number
       LIMIT ?`,
      shopId,
      ...name.params,
      REPORT_ROW_CAP + 1,
    );
    const capped = capRows(rows);
    return {
      query: q?.trim() || null,
      truncated: capped.truncated,
      rows: capped.rows.map((row) => ({
        productName: row.product_name,
        batchNumber: row.batch_number,
        expiryDate: row.expiry_date,
        quantity: sqlInt(row.quantity),
      })),
    };
  }

  async getDashboardAnalytics(
    shopId: string,
    days: number,
    lowStockThreshold: number,
    range?: DashboardRange,
  ): Promise<DashboardAnalytics> {
    // The window is `days` shop-local calendar days ending today: `days = 1` is
    // today alone, `days = 7` is today plus the previous six. An explicit `range`
    // replaces it (and may end in the past); `days` is then derived from it.
    const todayStr = shopToday();
    const fromStr = range ? range.from : addDays(todayStr, -(days - 1));
    const toStr = range ? range.to : todayStr;
    const windowDays = range ? daysBetween(range.from, range.to) + 1 : days;
    const window = dayWindow(fromStr, toStr);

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
      `SELECT ${localDateExpr('s')} as sale_date,
              COUNT(*) as sale_count,
              COALESCE(SUM(s.total_paise), 0) as revenue_paise
       FROM sales s
       WHERE s.shop_id = ? AND s.status = 'COMPLETED'
         AND s.created_at >= ? AND s.created_at < ?
       GROUP BY sale_date
       ORDER BY sale_date`,
      window.offsetMinutes,
      shopId,
      window.startUtc,
      window.endUtcExclusive,
    );

    // Units sold per day, keyed the same way so the zero-fill below covers it too.
    const itemRows = await this.db.all<{ sale_date: string; item_count: number }>(
      `SELECT ${localDateExpr('s')} as sale_date,
              COALESCE(SUM(si.quantity), 0) as item_count
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.shop_id = ? AND s.status = 'COMPLETED'
         AND s.created_at >= ? AND s.created_at < ?
       GROUP BY sale_date`,
      window.offsetMinutes,
      shopId,
      window.startUtc,
      window.endUtcExclusive,
    );

    const trendMap = new Map(trendRows.map((row) => [row.sale_date, row]));
    const itemMap = new Map(itemRows.map((row) => [row.sale_date, row.item_count]));
    const trend = Array.from({ length: windowDays }, (_, index) => {
      const dateStr = addDays(fromStr, index);
      const row = trendMap.get(dateStr);
      return {
        date: dateStr,
        saleCount: sqlInt(row?.sale_count),
        revenuePaise: sqlInt(row?.revenue_paise),
        itemCount: sqlInt(itemMap.get(dateStr)),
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
         AND s.created_at >= ? AND s.created_at < ?
       GROUP BY p.name
       ORDER BY revenue_paise DESC, quantity DESC, name
       LIMIT 10`,
      shopId,
      window.startUtc,
      window.endUtcExclusive,
    );

    const paymentRows = await this.paymentBreakdown(shopId, window);

    const lowStock = await this.lowStock(shopId, lowStockThreshold);
    const expiry = await this.expiry(shopId);
    const recentSales = await this.recentSales(shopId);

    return {
      todaysSaleCount: sqlInt(todaySummary.saleCount),
      todaysRevenuePaise: sqlInt(todaySummary.totalPaise),
      totalProducts: sqlInt(productCount?.c),
      lowStockCount: lowStock.count,
      criticalStockCount: lowStock.criticalCount,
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
      lowStockItems: lowStock.items,
      expiry,
      recentSales,
    };
  }

  /**
   * The one low-stock definition: everything at or below the shop threshold, split
   * into `CRITICAL` (at or below half the threshold) and `LOW`. The counts are
   * uncapped; `items` is the worst 20. Ordering by quantity ascending already puts
   * every CRITICAL row first, since the status is a pure function of quantity.
   */
  private async lowStock(
    shopId: string,
    threshold: number,
  ): Promise<{ count: number; criticalCount: number; items: DashboardLowStockItem[] }> {
    const criticalThreshold = Math.floor(threshold / 2);

    const counts = await this.db.get<{ low_count: number; critical_count: number }>(
      `SELECT COUNT(*) as low_count,
              COALESCE(SUM(CASE WHEN ib.quantity <= ? THEN 1 ELSE 0 END), 0) as critical_count
       FROM inventory_balances ib
       JOIN products p ON p.id = ib.product_id AND p.shop_id = ib.shop_id
       WHERE ib.shop_id = ? AND ib.quantity <= ?`,
      criticalThreshold,
      shopId,
      threshold,
    );

    const rows = await this.db.all<{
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
      threshold,
    );

    return {
      count: sqlInt(counts?.low_count),
      criticalCount: sqlInt(counts?.critical_count),
      items: rows.map((row) => {
        const quantity = sqlInt(row.quantity);
        return {
          productId: row.product_id,
          name: row.product_name,
          quantity,
          status: quantity <= criticalThreshold ? ('CRITICAL' as const) : ('LOW' as const),
        };
      }),
    };
  }

  /**
   * Expiry buckets over in-stock batches. Counts are distinct products (a product
   * with five expired batches is one product needing attention); `items` are the
   * individual batches, soonest first, so the operator sees what to pull.
   */
  private async expiry(shopId: string): Promise<DashboardExpiry> {
    const today = shopToday();
    const in7 = addDays(today, 7);
    const in30 = addDays(today, 30);

    const counts = await this.db.get<{
      expired_count: number;
      within7_count: number;
      within30_count: number;
    }>(
      `SELECT
         COUNT(DISTINCT CASE WHEN pb.expiry_date < ? THEN pb.product_id END) as expired_count,
         COUNT(DISTINCT CASE WHEN pb.expiry_date >= ? AND pb.expiry_date <= ? THEN pb.product_id END) as within7_count,
         COUNT(DISTINCT CASE WHEN pb.expiry_date >= ? AND pb.expiry_date <= ? THEN pb.product_id END) as within30_count
       FROM product_batches pb
       JOIN products p ON p.id = pb.product_id AND p.shop_id = pb.shop_id
       WHERE pb.shop_id = ? AND pb.quantity > 0`,
      today,
      today,
      in7,
      today,
      in30,
      shopId,
    );

    const rows = await this.db.all<{
      product_id: string;
      product_name: string;
      batch_number: string;
      expiry_date: string;
      quantity: number;
    }>(
      `SELECT pb.product_id, p.name as product_name, pb.batch_number, pb.expiry_date, pb.quantity
       FROM product_batches pb
       JOIN products p ON p.id = pb.product_id AND p.shop_id = pb.shop_id
       WHERE pb.shop_id = ? AND pb.quantity > 0 AND pb.expiry_date <= ?
       ORDER BY pb.expiry_date ASC, p.name, pb.batch_number
       LIMIT 8`,
      shopId,
      in30,
    );

    return {
      expiredCount: sqlInt(counts?.expired_count),
      within7Count: sqlInt(counts?.within7_count),
      within30Count: sqlInt(counts?.within30_count),
      items: rows.map((row) => ({
        productId: row.product_id,
        name: row.product_name,
        batchNumber: row.batch_number,
        expiryDate: row.expiry_date,
        quantity: sqlInt(row.quantity),
        daysLeft: daysBetween(today, row.expiry_date),
      })),
    };
  }

  /**
   * Latest bills with their tender. A sale settled with more than one distinct
   * method reports `SPLIT` rather than an arbitrary one of them.
   */
  private async recentSales(shopId: string): Promise<DashboardRecentSale[]> {
    const rows = await this.db.all<{
      id: string;
      invoice_number: string;
      total_paise: number;
      created_at: string;
      patient_name: string | null;
      patient_phone: string | null;
      method_count: number;
      payment_method: string | null;
    }>(
      `SELECT s.id, s.invoice_number, s.total_paise, s.created_at,
              s.patient_name, s.patient_phone,
              COUNT(DISTINCT sp.method) as method_count,
              MIN(sp.method) as payment_method
       FROM sales s
       LEFT JOIN payments sp ON sp.sale_id = s.id
       WHERE s.shop_id = ? AND s.status = 'COMPLETED'
       GROUP BY s.id, s.invoice_number, s.total_paise, s.created_at, s.patient_name, s.patient_phone
       ORDER BY s.created_at DESC
       LIMIT 8`,
      shopId,
    );

    return rows.map((row) => {
      const methodCount = sqlInt(row.method_count);
      return {
        id: row.id,
        invoiceNumber: row.invoice_number,
        totalPaise: sqlInt(row.total_paise),
        createdAt: row.created_at,
        // The bill's own snapshot (what was typed at the till), same as the Sales list —
        // not a live join to customers. Null for a walk-in.
        customerName: row.patient_name,
        customerPhone: row.patient_phone,
        paymentMethod:
          methodCount === 0
            ? null
            : methodCount > 1
              ? ('SPLIT' as const)
              : (row.payment_method as PaymentMethod),
      };
    });
  }

  private async paymentBreakdown(shopId: string, window: DayWindow): Promise<PaymentBreakdown[]> {
    const rows = await this.db.all<{
      method: string;
      transaction_count: number;
      total_paise: number;
    }>(
      `SELECT sp.method, COUNT(DISTINCT sp.sale_id) as transaction_count, COALESCE(SUM(sp.amount_paise), 0) as total_paise
       FROM payments sp
       JOIN sales s ON s.id = sp.sale_id
       WHERE s.shop_id = ? AND s.status = 'COMPLETED'
         AND s.created_at >= ? AND s.created_at < ?
       GROUP BY sp.method
       ORDER BY sp.method`,
      shopId,
      window.startUtc,
      window.endUtcExclusive,
    );

    return rows.map((row) => ({
      method: row.method as PaymentMethod,
      totalPaise: sqlInt(row.total_paise),
      transactionCount: sqlInt(row.transaction_count),
    }));
  }
}
