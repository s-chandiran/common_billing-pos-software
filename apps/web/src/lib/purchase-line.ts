import {
  editSaleRate,
  lineExGstPaise,
  lineMrpCapPaise,
  lineProfit,
  priceLine,
  purchaseLine,
  saleRateAboveMrp,
  unitFromPack,
  type PricedLine,
} from '@retail-pos/shared-utils';
import type { PurchaseInvoiceItemView } from '../api/pos-api.js';

/** Purchase Review adapters over the shared pricing engine (packages/shared-utils/src/pricing.ts,
 *  docs/domain/pricing-engine.md). No price maths lives here any more — only the mapping from a
 *  review row to engine inputs, so this screen, Inventory and POS compute identical paise.
 *  Nothing here touches React state or the network. */

/** Runs an engine call for a live preview; a half-typed row (bad pack size, discount larger than
 *  the line, …) shows no figure instead of throwing during render. */
function preview<T>(compute: () => T): T | null {
  try {
    return compute();
  } catch {
    return null;
  }
}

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
  // A rate quoted per strip IS the exact strip price — never rounded through a per-tablet figure
  // and multiplied back (₹12.38 used to become ₹12.40). editSaleRate() is the one two-way rule.
  const unitsPerPack = item.packSize && item.packSize >= 1 ? item.packSize : null;
  const rate =
    preview(() => editSaleRate({ unit: unitsPerPack ? rateUnit : 'STRIP', valuePaise: item.saleRatePaise, unitsPerPack })) ??
    { packExGstPaise: item.saleRatePaise, unitExGstPaise: item.saleRatePaise };
  return { unitSellingPricePaise: rate.unitExGstPaise, sellingPricePaise: rate.packExGstPaise };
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

type SaleLineFields = Pick<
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
> & { igstPercent?: number };

/**
 * What this line would charge a customer at the row's sale rate, priced by the shared engine:
 * whole strips at the exact strip price, MRP cap on the line, GST once on the line (R1, R2, R4 in
 * docs/domain/pricing-engine.md — ₹12.38 × 10 strips at 5% is ₹129.99, the invoice's own figure).
 * A strip row's quantity is in strips and `sellingPricePaise` is the exact strip price
 * `editReviewField()` keeps in sync; other rows use the ex-GST sale rate per purchase unit. Never
 * sent to the API — Confirm stores prices, and the sale itself is priced on the server.
 */
export function priceSaleLine(item: SaleLineFields): PricedLine | null {
  const strip = isStripTabletRow(item);
  if (strip && (item.packSize == null || item.packSize <= 0 || item.sellingPricePaise == null)) return null;
  const unitsPerPack = strip ? item.packSize : null;
  const packExGstPaise = strip ? item.sellingPricePaise! : item.saleRatePaise;
  const baseQty = strip ? item.quantity * item.packSize! : item.quantity;
  const igstOnly = (item.igstPercent ?? 0) > 0 && item.cgstPercent + item.sgstPercent === 0;
  return preview(() =>
    priceLine({
      basePaise: lineExGstPaise({ packExGstPaise, unitsPerPack, baseQty }),
      gstRatePercent: totalGstRatePercent(item),
      split: igstOnly ? 'IGST' : 'CGST_SGST',
      mrpCapPaise: lineMrpCapPaise({ packMrpPaise: item.mrpPaise, unitsPerPack, baseQty }),
    }),
  );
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
  return priceSaleLine(item)?.totalPaise ?? null;
}

/** The ex-GST taxable portion of lineSalesPaise() — what the pharmacy actually keeps before GST is
 *  remitted, the correct basis for comparing against the ex-GST purchase side. Equal to the raw
 *  stored Sale Rate/Tablet Price × quantity, *unless* the MRP cap bound (engine priceLine(), R4), in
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
  return priceSaleLine(item)?.taxablePaise ?? null;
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
  return (
    preview(() => lineProfit({ salesTaxablePaise: salesExGst, purchaseAmountPaise: item.amountPaise }))?.profitPaise ??
    null
  );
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
      strip && item.packSize
        ? (preview(() => unitFromPack(item.purchaseCostPaise!, item.packSize!)) ?? item.purchaseCostPaise)
        : item.purchaseCostPaise;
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
    // checks the engine's cappedAtMrp flag rather than comparing the raw rate to MRP.
    const stripPaise =
      strip && saleRateUnit === 'TABLET' ? item.saleRatePaise * (item.packSize ?? 1) : item.saleRatePaise;
    const oneStrip = preview(() =>
      priceLine({ basePaise: stripPaise, gstRatePercent: totalGstRatePercent(item), mrpCapPaise: item.mrpPaise }),
    );
    if (saleRateAboveMrp(stripPaise, item.mrpPaise)) {
      // R4a: above MRP even before GST — blocks Confirm (rowReady), not just a warning.
      issues.saleRate = { level: 'error', message: 'Sale rate is above MRP — lower it' };
    } else if (oneStrip?.cappedAtMrp) {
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
 *  exactly once on the line and then split (engine purchaseLine(), rule R8): CGST and SGST are no
 *  longer rounded separately, so they sum to the invoice's single GST figure (₹13.09, not ₹13.10).
 *  Disc % / Scheme / Free are record-only and do not enter the maths. Returns null while no
 *  purchase cost has been entered (or the row is half-typed). */
export function recalcLineAmounts(
  item: Pick<PurchaseInvoiceItemView, 'quantity' | 'purchaseCostPaise' | 'cgstPercent' | 'sgstPercent'> & {
    igstPercent?: number;
  },
): LineAmounts | null {
  if (item.purchaseCostPaise == null) return null;
  const amounts = preview(() =>
    purchaseLine({
      ratePaise: item.purchaseCostPaise!,
      quantity: item.quantity,
      cgstPercent: item.cgstPercent,
      sgstPercent: item.sgstPercent,
      igstPercent: item.igstPercent ?? 0,
    }),
  );
  if (!amounts) return null;
  return {
    amountPaise: amounts.amountPaise,
    taxablePaise: amounts.taxablePaise,
    cgstPaise: amounts.cgstPaise,
    sgstPaise: amounts.sgstPaise,
    igstPaise: amounts.igstPaise,
    totalPaise: amounts.totalPaise,
  };
}

/**
 * Batch identity on Purchase Review (docs/domain/batch-integrity.md §2.1), advisory — Confirm
 * re-checks inside its transaction. Returns an error message per conflicting row id:
 *  - a MATCHED row whose batch number already exists for that product with a different expiry;
 *  - two rows of this invoice with the same product + batch number but different expiries.
 * Batch numbers compare trimmed and case-insensitively (the database collation does the same).
 * Skipped rows are ignored; a NEW row is keyed by its name (it becomes one product).
 */
export function batchExpiryConflicts(
  items: Array<
    Pick<PurchaseInvoiceItemView, 'id' | 'sNo' | 'productId' | 'productName' | 'matchStatus' | 'batchNo' | 'expDate'>
  >,
  existingBatches: Record<string, Array<{ batchNumber: string; expiryDate: string }>>,
): Map<string, string> {
  const conflicts = new Map<string, string>();
  const norm = (value: string) => value.trim().toUpperCase();
  const firstSeen = new Map<string, { id: string; sNo: number; expDate: string }>();
  for (const item of items) {
    if (item.matchStatus === 'SKIPPED' || item.matchStatus === 'UNMATCHED') continue;
    const batch = norm(item.batchNo);
    if (!batch) continue;
    if (item.matchStatus === 'MATCHED' && item.productId) {
      const inStock = (existingBatches[item.productId] ?? []).find((b) => norm(b.batchNumber) === batch);
      if (inStock && inStock.expiryDate !== item.expDate) {
        conflicts.set(
          item.id,
          `Batch ${item.batchNo.trim()} is already in stock with expiry ${inStock.expiryDate}. Correct the batch number or the expiry.`,
        );
        continue;
      }
    }
    const product = item.matchStatus === 'MATCHED' && item.productId ? item.productId : `new:${item.productName.trim().toLowerCase()}`;
    const key = `${product}|${batch}`;
    const earlier = firstSeen.get(key);
    if (earlier && earlier.expDate !== item.expDate) {
      const message = `Rows ${earlier.sNo} and ${item.sNo} give batch ${item.batchNo.trim()} two expiry dates.`;
      conflicts.set(item.id, message);
      if (!conflicts.has(earlier.id)) conflicts.set(earlier.id, message);
    } else if (!earlier) {
      firstSeen.set(key, { id: item.id, sNo: item.sNo, expDate: item.expDate });
    }
  }
  return conflicts;
}
