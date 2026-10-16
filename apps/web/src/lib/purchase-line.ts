import type { PurchaseInvoiceItemView } from '../api/pos-api.js';

/** Pure money helpers for one Purchase Review line. All values are integer paise.
 *  Nothing here touches React state or the network, so the maths is unit-testable. */

export function isStripTabletRow(item: { purchaseUnit: string | null; baseUnit: string | null }): boolean {
  return item.purchaseUnit === 'STRIP' && item.baseUnit === 'TABLET';
}

/** Which unit a strip/tablet row's "Sale Rate" was quoted in on the source invoice. The PDF
 *  parser has no way to know this — it's a per-row reviewer choice. */
export type SaleRateUnit = 'STRIP' | 'TABLET';

/** Derives the per-tablet and whole-strip selling price from a strip/tablet row's Sale Rate,
 *  given which unit that rate was quoted in. MRP is a hard ceiling on the derived strip price. */
export function deriveStripPricing(
  item: Pick<PurchaseInvoiceItemView, 'saleRatePaise' | 'packSize' | 'mrpPaise'>,
  rateUnit: SaleRateUnit,
): { unitSellingPricePaise: number; sellingPricePaise: number } {
  const tabletPaise =
    rateUnit === 'STRIP' && item.packSize ? Math.round(item.saleRatePaise / item.packSize) : item.saleRatePaise;
  const stripPaise = item.packSize ? tabletPaise * item.packSize : tabletPaise;
  const cappedStripPaise = item.mrpPaise != null ? Math.min(stripPaise, item.mrpPaise) : stripPaise;
  return { unitSellingPricePaise: tabletPaise, sellingPricePaise: cappedStripPaise };
}

/** What this line would sell for at the sale rate on the row. Strip rows use the per-tablet
 *  rate times every tablet (what the POS charges). Other rows use the sale rate times quantity. */
export function lineSalesPaise(
  item: Pick<
    PurchaseInvoiceItemView,
    'purchaseUnit' | 'baseUnit' | 'packSize' | 'unitSellingPricePaise' | 'saleRatePaise' | 'quantity'
  >,
): number | null {
  if (isStripTabletRow(item)) {
    if (item.packSize == null || item.packSize <= 0) return null;
    const tabletPaise = item.unitSellingPricePaise ?? item.saleRatePaise;
    return tabletPaise * item.quantity * item.packSize;
  }
  return item.saleRatePaise * item.quantity;
}

/** Sale proceeds minus the purchase total (tax included). */
export function lineProfitPaise(
  item: Pick<
    PurchaseInvoiceItemView,
    'purchaseUnit' | 'baseUnit' | 'packSize' | 'unitSellingPricePaise' | 'saleRatePaise' | 'quantity' | 'totalPaise'
  >,
): number | null {
  const sales = lineSalesPaise(item);
  if (sales == null) return null;
  return sales - item.totalPaise;
}

export function isUsableBatch(batchNo: string): boolean {
  const value = batchNo.trim();
  return value.length > 0 && value.toUpperCase() !== 'UNKNOWN';
}

export function isUsableExpiry(expDate: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(expDate) && expDate !== '1970-01-01' && expDate !== '0000-00-00';
}

export type IssueField = 'batchNo' | 'expDate' | 'packSize' | 'purchaseCost' | 'saleRate';

/** `error` blocks Confirm (it mirrors rowReady()); `warn` is advice only and changes nothing. */
export interface FieldIssue {
  level: 'error' | 'warn';
  message: string;
}

/** Per-field problems for one row, so the reviewer sees *why* a row is not ready right where they
 *  type. Display only: rowReady() in the page stays the single Confirm gate. `today` is injectable
 *  for tests. */
export function rowFieldIssues(
  item: Pick<
    PurchaseInvoiceItemView,
    | 'batchNo'
    | 'expDate'
    | 'purchaseUnit'
    | 'baseUnit'
    | 'packSize'
    | 'purchaseCostPaise'
    | 'saleRatePaise'
    | 'mrpPaise'
  >,
  saleRateUnit: SaleRateUnit,
  today: Date = new Date(),
): Partial<Record<IssueField, FieldIssue>> {
  const issues: Partial<Record<IssueField, FieldIssue>> = {};
  if (!isUsableBatch(item.batchNo)) {
    issues.batchNo = { level: 'error', message: 'Enter batch number' };
  }
  if (!isUsableExpiry(item.expDate)) {
    issues.expDate = { level: 'error', message: 'Enter expiry date' };
  } else {
    const todayText = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    ].join('-');
    if (item.expDate < todayText) issues.expDate = { level: 'warn', message: 'Already expired' };
  }
  const strip = isStripTabletRow(item);
  if (strip && (item.packSize ?? 0) <= 0) {
    issues.packSize = { level: 'error', message: 'Enter tablets per strip' };
  }
  if (item.purchaseCostPaise == null) {
    issues.purchaseCost = { level: 'error', message: 'Enter purchase cost' };
  } else if (item.purchaseCostPaise === 0) {
    issues.purchaseCost = { level: 'warn', message: 'Purchase cost is 0' };
  }
  if (item.mrpPaise > 0) {
    // MRP is per strip on a strip row, so compare the whole-strip price, whichever unit the rate
    // was quoted in. The page already caps the stored strip price at MRP; this only explains it.
    const stripPaise =
      strip && saleRateUnit === 'TABLET' ? item.saleRatePaise * (item.packSize ?? 1) : item.saleRatePaise;
    if (stripPaise > item.mrpPaise) {
      issues.saleRate = { level: 'warn', message: 'Above MRP — will be capped at MRP' };
    }
  }
  return issues;
}

export interface LineAmounts {
  amountPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  totalPaise: number;
}

/** Recomputes a line's purchase amounts from the edited inputs only — never from previously
 *  rounded totals. `purchaseCostPaise` is the ex-GST per-strip (or per-unit) rate, so GST is added
 *  exactly once. Disc % / Scheme / Free are record-only and do not enter the maths.
 *  Returns null while no purchase cost has been entered. */
export function recalcLineAmounts(
  item: Pick<PurchaseInvoiceItemView, 'quantity' | 'purchaseCostPaise' | 'cgstPercent' | 'sgstPercent'>,
): LineAmounts | null {
  if (item.purchaseCostPaise == null) return null;
  const amountPaise = item.quantity * item.purchaseCostPaise;
  const cgstPaise = Math.round((amountPaise * item.cgstPercent) / 100);
  const sgstPaise = Math.round((amountPaise * item.sgstPercent) / 100);
  return {
    amountPaise,
    taxablePaise: amountPaise,
    cgstPaise,
    sgstPaise,
    totalPaise: amountPaise + cgstPaise + sgstPaise,
  };
}
