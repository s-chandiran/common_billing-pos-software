import { addGstCapped } from '@retail-pos/shared-utils';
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
 *  given which unit that rate was quoted in. Both are stored ex-GST
 *  (docs/domain/gst-on-top-pricing.md) — GST is added and capped at MRP at sale time, not here, so
 *  the derived strip price is no longer clamped against MRP; see lineSalesPaise()/
 *  lineSalesExGstPaise() for the GST-added, MRP-capped preview figures. */
export function deriveStripPricing(
  item: Pick<PurchaseInvoiceItemView, 'saleRatePaise' | 'packSize'>,
  rateUnit: SaleRateUnit,
): { unitSellingPricePaise: number; sellingPricePaise: number } {
  // A rate quoted per strip IS the exact strip price — never round it through a per-tablet figure
  // and multiply back (₹12.38 → round(1238/10)=124 → 1240 silently became ₹12.40, inflating every
  // total built on it). The per-tablet figure is derived for display only in that case.
  if (rateUnit === 'STRIP' && item.packSize) {
    return {
      unitSellingPricePaise: Math.round(item.saleRatePaise / item.packSize),
      sellingPricePaise: item.saleRatePaise,
    };
  }
  const tabletPaise = item.saleRatePaise;
  const stripPaise = item.packSize ? tabletPaise * item.packSize : tabletPaise;
  return { unitSellingPricePaise: tabletPaise, sellingPricePaise: stripPaise };
}

/** Combined GST% for this line — CGST+SGST (intrastate) or IGST (interstate), never both on the
 *  same row (the per-row Tax Type toggle zeroes out whichever side isn't in use), so summing all
 *  three is always safe. There is no separate "sale-side" GST rate anywhere in this schema: under
 *  GST law the rate is set by the product's HSN/category, identical whether bought or sold. */
export function totalGstRatePercent(
  item: Pick<PurchaseInvoiceItemView, 'cgstPercent' | 'sgstPercent'> & { igstPercent?: number },
): number {
  return item.cgstPercent + item.sgstPercent + (item.igstPercent ?? 0);
}

/** Tax multiplier for this line's recorded GST% (e.g. 5% combined → 1.05). Kept for callers that
 *  want the factor directly; see totalGstRatePercent() for the underlying rate sum. */
export function gstFactor(
  item: Pick<PurchaseInvoiceItemView, 'cgstPercent' | 'sgstPercent'> & { igstPercent?: number },
): number {
  return 1 + totalGstRatePercent(item) / 100;
}

/** What this line would charge the customer at the sale rate on the row — GST added on top of the
 *  row's ex-GST Sale Rate/Tablet Price, capped at MRP (docs/domain/gst-on-top-pricing.md). Never
 *  sent to the API — this screen is a preview; the authoritative sale-time computation lives in
 *  build-sale-commit.ts, independently. Strip rows use `sellingPricePaise` — the whole-strip ex-GST
 *  price `editReviewField()` keeps in sync with Sale Rate/Tablet Price/pack size/the
 *  Sale-Rate-unit toggle — times quantity; other rows use the ex-GST sale rate times quantity. */
/**
 * Computes GST once on the line's exact total ex-GST amount (`unitPaise * quantity`), never
 * per-unit-then-multiplied — the same rounding-amplification bug fixed elsewhere in this
 * codebase (see the "Fixed rounding-amplification bug" gotchas in .claude/CLAUDE.md for
 * build-sale-commit.ts/cart.ts and reports.repository.ts). Rounding a single strip's GST
 * (`round(unitPaise * (1+rate/100))`) and then multiplying by quantity can differ from the
 * true total by up to `quantity / 2` paise — e.g. strip ₹12.38 at 5% GST: `round(12.38 * 1.05)
 * = ₹13.00`/strip × 10 strips = ₹130.00, vs the exact `round(123.80 * 1.05) = ₹129.99` — this
 * is also the real invoice's own arithmetic (Amount + GST%, once, not per-strip). The MRP cap is
 * applied against the line's total MRP (`mrpPaise * quantity`) to match, so capping behavior is
 * unchanged for a line that would have hit the per-unit cap.
 */
function lineExactChargedPaise(unitExGstPaise: number, quantity: number, rate: number, mrpPaise: number): number {
  return addGstCapped(unitExGstPaise * quantity, rate, mrpPaise * quantity).chargedPaise;
}

function lineExactTaxablePaise(unitExGstPaise: number, quantity: number, rate: number, mrpPaise: number): number {
  return addGstCapped(unitExGstPaise * quantity, rate, mrpPaise * quantity).taxableAmountPaise;
}

export function lineSalesPaise(
  item: Pick<
    PurchaseInvoiceItemView,
    | 'purchaseUnit'
    | 'baseUnit'
    | 'packSize'
    | 'sellingPricePaise'
    | 'saleRatePaise'
    | 'quantity'
    | 'mrpPaise'
    | 'cgstPercent'
    | 'sgstPercent'
  > & { igstPercent?: number },
): number | null {
  const rate = totalGstRatePercent(item);
  if (isStripTabletRow(item)) {
    if (item.packSize == null || item.packSize <= 0 || item.sellingPricePaise == null) return null;
    return lineExactChargedPaise(item.sellingPricePaise, item.quantity, rate, item.mrpPaise);
  }
  return lineExactChargedPaise(item.saleRatePaise, item.quantity, rate, item.mrpPaise);
}

/** The ex-GST taxable portion of lineSalesPaise() — what the pharmacy actually keeps before GST is
 *  remitted, the correct basis for comparing against the ex-GST purchase side. Equal to the raw
 *  stored Sale Rate/Tablet Price × quantity, *unless* the MRP cap bound (see addGstCapped()), in
 *  which case the taxable portion shrinks along with the charged total. */
export function lineSalesExGstPaise(
  item: Pick<
    PurchaseInvoiceItemView,
    | 'purchaseUnit'
    | 'baseUnit'
    | 'packSize'
    | 'sellingPricePaise'
    | 'saleRatePaise'
    | 'quantity'
    | 'mrpPaise'
    | 'cgstPercent'
    | 'sgstPercent'
  > & { igstPercent?: number },
): number | null {
  const rate = totalGstRatePercent(item);
  if (isStripTabletRow(item)) {
    if (item.packSize == null || item.packSize <= 0 || item.sellingPricePaise == null) return null;
    return lineExactTaxablePaise(item.sellingPricePaise, item.quantity, rate, item.mrpPaise);
  }
  return lineExactTaxablePaise(item.saleRatePaise, item.quantity, rate, item.mrpPaise);
}

/** Sale proceeds minus the purchase amount, both ex-GST — a true comparison for a GST-registered
 *  business, since GST collected from the customer is a liability owed to the government (not
 *  profit), typically offset against GST paid on purchases via Input Tax Credit. Uses
 *  `lineSalesExGstPaise()` (the ex-GST taxable portion, already excluding any MRP-cap effect)
 *  minus the purchase side's `amountPaise` (quantity × purchaseCostPaise, before CGST/SGST — never
 *  `totalPaise`, the GST-inclusive purchase total). */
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
    | 'mrpPaise'
    | 'cgstPercent'
    | 'sgstPercent'
  > & { igstPercent?: number },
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

export type IssueField = 'hsnCode' | 'batchNo' | 'expDate' | 'packSize' | 'purchaseCost' | 'saleRate';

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
    | 'cgstPercent'
    | 'sgstPercent'
  > & { igstPercent?: number; hsnCode?: string | null },
  saleRateUnit: SaleRateUnit,
  today: Date = new Date(),
): Partial<Record<IssueField, FieldIssue>> {
  const issues: Partial<Record<IssueField, FieldIssue>> = {};
  // Checked only when the caller passes the field at all (the Review page always does).
  if ('hsnCode' in item && !(item.hsnCode ?? '').trim()) {
    issues.hsnCode = { level: 'error', message: 'Enter HSN code' };
  }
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
    // was quoted in. The ex-GST rate itself is never capped any more (docs/domain/gst-on-top-
    // pricing.md) — only the charged (ex-GST + GST) amount is, at sale time — so the warning
    // checks addGstCapped()'s own cappedAtMrp flag rather than comparing the raw rate to MRP.
    const stripPaise =
      strip && saleRateUnit === 'TABLET' ? item.saleRatePaise * (item.packSize ?? 1) : item.saleRatePaise;
    if (addGstCapped(stripPaise, totalGstRatePercent(item), item.mrpPaise).cappedAtMrp) {
      issues.saleRate = { level: 'warn', message: 'Above MRP after GST — will be capped at MRP' };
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
