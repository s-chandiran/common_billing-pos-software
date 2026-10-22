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

/** What this line would sell for at the sale rate on the row, as a whole-strip-equivalent preview
 *  (never sent to the API). Strip rows use `sellingPricePaise` — the already MRP-capped whole-strip
 *  price `editReviewField()` keeps in sync with Sale Rate/Tablet Price/pack size/the Sale-Rate-unit
 *  toggle — times quantity. Other rows use the sale rate times quantity.
 *
 *  This deliberately does NOT round-trip through the per-tablet price (`unitSellingPricePaise ×
 *  quantity × packSize`): that loses up to `packSize − 1` paise per strip to rounding whenever the
 *  typed per-strip Sale Rate doesn't divide evenly by `packSize` (e.g. ₹39.33/strip, 10 tablets:
 *  round(3933/10)=393, and 393×10=3930 ≠ 3933 — a 3-paise-per-strip gap that, left in, makes a
 *  genuinely break-even row (Purchase Cost == Sale Rate) show a small nonzero Profit/Margin
 *  instead of exactly ₹0/0%). If the pharmacy actually sells loose tablets at the rounded
 *  per-tablet price, realized revenue can differ from this preview by a paisa or two per strip —
 *  acceptable, since this screen's totals are a preview, never sent to the server, and are
 *  unrelated to the real sale-time pricing resolved independently in build-sale-commit.ts. */
export function lineSalesPaise(
  item: Pick<
    PurchaseInvoiceItemView,
    'purchaseUnit' | 'baseUnit' | 'packSize' | 'sellingPricePaise' | 'saleRatePaise' | 'quantity'
  >,
): number | null {
  if (isStripTabletRow(item)) {
    if (item.packSize == null || item.packSize <= 0 || item.sellingPricePaise == null) return null;
    return item.sellingPricePaise * item.quantity;
  }
  return item.saleRatePaise * item.quantity;
}

/** Tax multiplier for this line's recorded GST% (e.g. 5% combined → 1.05). There is no
 *  separate "sale-side" GST rate anywhere in this schema, and none is needed: under GST law the
 *  rate is set by the product's HSN/category, identical whether this product is being bought or
 *  sold — so the same rate the invoice already carries for the purchase side also applies to the
 *  sale side. A row carries either CGST+SGST (intrastate) or IGST (interstate), never both, so
 *  summing all three is safe — exactly one side of the pair is non-zero on any given row. */
export function gstFactor(
  item: Pick<PurchaseInvoiceItemView, 'cgstPercent' | 'sgstPercent'> & { igstPercent?: number },
): number {
  return 1 + (item.cgstPercent + item.sgstPercent + (item.igstPercent ?? 0)) / 100;
}

/** `lineSalesPaise()`'s GST-inclusive figure with the line's own GST% divided back out — Sale Rate
 *  and MRP are GST-inclusive shelf prices (MRP must legally include all taxes), so this is what the
 *  pharmacy actually keeps before GST is remitted, the correct basis for comparing against the
 *  ex-GST purchase side. */
export function lineSalesExGstPaise(
  item: Pick<
    PurchaseInvoiceItemView,
    'purchaseUnit' | 'baseUnit' | 'packSize' | 'sellingPricePaise' | 'saleRatePaise' | 'quantity' | 'cgstPercent' | 'sgstPercent'
  >,
): number | null {
  const inclusive = lineSalesPaise(item);
  if (inclusive == null) return null;
  return Math.round(inclusive / gstFactor(item));
}

/** Sale proceeds minus the purchase amount, both ex-GST — a true comparison for a GST-registered
 *  business, since GST collected from the customer is a liability owed to the government (not
 *  profit), typically offset against GST paid on purchases via Input Tax Credit. `lineSalesPaise()`
 *  is GST-inclusive (Sale Rate/MRP are shelf prices, tax already in), so it must be converted to
 *  ex-GST (`lineSalesExGstPaise()`) before subtracting the purchase side's `amountPaise` (quantity ×
 *  purchaseCostPaise, before CGST/SGST — never `totalPaise`, the GST-inclusive purchase total). */
export function lineProfitPaise(
  item: Pick<
    PurchaseInvoiceItemView,
    | 'purchaseUnit'
    | 'baseUnit'
    | 'packSize'
    | 'sellingPricePaise'
    | 'saleRatePaise'
    | 'quantity'
    | 'amountPaise'
    | 'cgstPercent'
    | 'sgstPercent'
  >,
): number | null {
  const salesExGst = lineSalesExGstPaise(item);
  if (salesExGst == null) return null;
  return salesExGst - item.amountPaise;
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
    issues.purchaseCost = { level: 'error', message: 'Enter purchase rate' };
  } else if (item.purchaseCostPaise === 0) {
    issues.purchaseCost = { level: 'warn', message: 'Purchase rate is 0' };
  } else {
    // purchaseCostPaise is entered per strip/purchase-unit (see recalcLineAmounts), while
    // unitSellingPricePaise/deriveStripPricing's output is per tablet — comparing them directly
    // would compare different units and could both miss a real mix-up and warn on a correct row.
    // Resolve both sides to the same per-base-unit figure before comparing.
    const purchaseCostPerBasePaise =
      strip && item.packSize ? Math.round(item.purchaseCostPaise / item.packSize) : item.purchaseCostPaise;
    const saleRatePerBasePaise = strip
      ? deriveStripPricing(item, saleRateUnit).unitSellingPricePaise
      : item.saleRatePaise;
    if (saleRatePerBasePaise > 0 && purchaseCostPerBasePaise === saleRatePerBasePaise) {
      issues.purchaseCost = {
        level: 'warn',
        message: "Matches the sale rate — check this wasn't a mix-up",
      };
    }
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
  igstPaise: number;
  totalPaise: number;
}

/** Recomputes a line's purchase amounts from the edited inputs only — never from previously
 *  rounded totals. `purchaseCostPaise` is the ex-GST per-strip (or per-unit) rate, so GST is added
 *  exactly once. Disc % / Scheme / Free are record-only and do not enter the maths. A row carries
 *  either CGST+SGST (intrastate) or IGST (interstate), never both — the per-row Tax Type toggle
 *  zeroes out whichever side isn't in use, so adding all three into totalPaise is safe and needs
 *  no branching here. Returns null while no purchase cost has been entered. */
export function recalcLineAmounts(
  item: Pick<PurchaseInvoiceItemView, 'quantity' | 'purchaseCostPaise' | 'cgstPercent' | 'sgstPercent'> & {
    igstPercent?: number;
  },
): LineAmounts | null {
  if (item.purchaseCostPaise == null) return null;
  const amountPaise = item.quantity * item.purchaseCostPaise;
  const cgstPaise = Math.round((amountPaise * item.cgstPercent) / 100);
  const sgstPaise = Math.round((amountPaise * item.sgstPercent) / 100);
  const igstPaise = Math.round((amountPaise * (item.igstPercent ?? 0)) / 100);
  return {
    amountPaise,
    taxablePaise: amountPaise,
    cgstPaise,
    sgstPaise,
    igstPaise,
    totalPaise: amountPaise + cgstPaise + sgstPaise + igstPaise,
  };
}
