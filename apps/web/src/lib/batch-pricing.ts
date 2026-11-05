import { lineExGstPaise, lineMrpCapPaise, lineProfit, priceLine } from '@retail-pos/shared-utils';

/** Products screen adapters over the shared pricing engine (packages/shared-utils/src/pricing.ts,
 *  docs/domain/pricing-engine.md). No price maths lives here — only the mapping from a batch (or an
 *  Edit product row) to engine inputs, so Inventory, Purchase Review and POS compute identical paise.
 *  Inputs are sanitised first: a half-typed field (negative, NaN) prices as 0 instead of throwing
 *  during render. */

function wholeNonNegative(value: number | null | undefined): number {
  return Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : 0;
}

function packUnits(unitsPerPack: number | null | undefined): number | null {
  return Number.isSafeInteger(unitsPerPack) && (unitsPerPack as number) >= 1 ? (unitsPerPack as number) : null;
}

/** A pack-level figure and whether it is the exact invoiced value (pricing-engine.md R6). */
export interface PackFigure {
  paise: number;
  /** False when rebuilt from a rounded per-tablet figure — show it as an estimate. */
  exact: boolean;
}

function packFigure(
  exactPackPaise: number | null | undefined,
  perUnitPaise: number,
  unitsPerPack: number | null | undefined,
): PackFigure {
  const units = packUnits(unitsPerPack);
  if (exactPackPaise != null) return { paise: wholeNonNegative(exactPackPaise), exact: true };
  // Without a strip, the per-unit figure IS the pack figure — nothing was rounded.
  if (units == null || units === 1) return { paise: wholeNonNegative(perUnitPaise), exact: true };
  return { paise: wholeNonNegative(perUnitPaise) * units, exact: false };
}

/** Whole-strip MRP for a batch: the exact `mrp_pack_paise` (migration 065) when stored, otherwise
 *  per-tablet MRP × tablets per strip, flagged as an estimate (₹5.37 × 10 = ₹53.70 for ₹53.65). */
export function batchPackMrp(batch: {
  mrpPaise: number;
  mrpPackPaise?: number | null;
  unitsPerPack: number | null;
}): PackFigure {
  return packFigure(batch.mrpPackPaise, batch.mrpPaise, batch.unitsPerPack);
}

/** Whole-strip purchase rate for a batch, exact when `purchase_price_pack_paise` is stored. */
export function batchPackPurchase(batch: {
  purchasePricePaise: number;
  purchasePricePackPaise?: number | null;
  unitsPerPack: number | null;
}): PackFigure {
  return packFigure(batch.purchasePricePackPaise, batch.purchasePricePaise, batch.unitsPerPack);
}

/**
 * Purchase-side figures for one batch: the ex-GST amount for the stock it holds now, then GST once
 * on that amount (engine R1). The amount comes from the most exact source available:
 *  1. the stored purchase-line amount (migration 054) while the batch still holds exactly what that
 *     line brought in (₹261.80, not the rounded ₹1.31 × 200 = ₹262.00);
 *  2. the exact strip purchase rate (migration 065) — whole strips exact, loose tablets at the
 *     derived per-tablet rate (engine R2);
 *  3. the rounded per-tablet price × quantity, flagged `exact: false`.
 */
export function batchInvoiceLine(
  batch: {
    purchasePricePaise: number;
    quantity: number;
    originalAmountPaise?: number | null;
    originalBaseQuantity?: number | null;
    purchasePricePackPaise?: number | null;
    unitsPerPack?: number | null;
  },
  gstRatePercent: number,
) {
  const quantity = wholeNonNegative(batch.quantity);
  const units = packUnits(batch.unitsPerPack);
  let amountPaise: number;
  let exact: boolean;
  if (
    batch.originalAmountPaise != null &&
    batch.originalBaseQuantity != null &&
    batch.originalBaseQuantity > 0 &&
    quantity === batch.originalBaseQuantity
  ) {
    amountPaise = wholeNonNegative(batch.originalAmountPaise);
    exact = true;
  } else if (batch.purchasePricePackPaise != null && units != null) {
    amountPaise = lineExGstPaise({
      packExGstPaise: wholeNonNegative(batch.purchasePricePackPaise),
      unitsPerPack: units,
      baseQty: quantity,
    });
    exact = quantity % units === 0;
  } else {
    amountPaise = wholeNonNegative(batch.purchasePricePaise) * quantity;
    exact = units == null || units === 1;
  }
  const line = priceLine({ basePaise: amountPaise, gstRatePercent: Math.max(0, gstRatePercent || 0) });
  return {
    amountPaise,
    taxablePaise: line.taxablePaise,
    cgstPercent: gstRatePercent / 2,
    cgstPaise: line.cgstPaise,
    sgstPercent: gstRatePercent / 2,
    sgstPaise: line.sgstPaise,
    // One combined rate and the single GST amount — CGST + SGST always equals it (engine R1.3).
    gstPercent: gstRatePercent,
    gstPaise: line.gstPaise,
    totalPaise: line.totalPaise,
    exact,
  };
}

/** Sales total / Profit / Margin for a batch under the ex-GST model: whole strips at the exact
 *  strip price, loose tablets at the derived per-tablet price, MRP capped on the line, GST once
 *  (engine R1, R2, R4). `row.mrpPaise` is the WHOLE-STRIP MRP. Profit compares ex-GST sales with
 *  the ex-GST purchase amount (batchInvoiceLine().amountPaise). */
export function batchProfitLine(
  row: { sellingPricePaise: number; unitsPerPack: number | null; quantity: number; mrpPaise: number },
  purchaseAmountPaise: number,
  gstRatePercent: number,
) {
  const units = packUnits(row.unitsPerPack);
  const baseQty = wholeNonNegative(row.quantity);
  const line = priceLine({
    basePaise: lineExGstPaise({ packExGstPaise: wholeNonNegative(row.sellingPricePaise), unitsPerPack: units, baseQty }),
    gstRatePercent: Math.max(0, gstRatePercent || 0),
    mrpCapPaise: lineMrpCapPaise({ packMrpPaise: wholeNonNegative(row.mrpPaise), unitsPerPack: units, baseQty }),
  });
  const { profitPaise, marginPercent } = lineProfit({
    salesTaxablePaise: line.taxablePaise,
    purchaseAmountPaise: wholeNonNegative(purchaseAmountPaise),
  });
  return {
    salesTotalPaise: line.totalPaise,
    salesExGstPaise: line.taxablePaise,
    profitPaise,
    marginPercent,
    cappedAtMrp: line.cappedAtMrp,
  };
}

/**
 * GST Amount for one Products catalog row, in paise, or null when there is no price to tax.
 * Pharmacy prices exclude GST (GST added on top: ₹25.75 at 12% → ₹3.09); retail prices include it
 * (the GST contained: ₹120.50 at 5% → ₹5.74). Same engine rounding as the bill. The MRP cap is
 * deliberately not applied: this is the GST on the listed price, not on a capped sale.
 */
export function catalogGstAmountPaise(input: {
  isPharmacy: boolean;
  /** Pharmacy: whole-strip selling price excl. GST. Retail: the GST-inclusive price. */
  pricePaise: number | null | undefined;
  gstRatePercent: number | null | undefined;
}): number | null {
  const { isPharmacy, pricePaise, gstRatePercent } = input;
  if (pricePaise == null || gstRatePercent == null) return null;
  return priceLine({
    basePaise: wholeNonNegative(pricePaise),
    gstRatePercent: Math.max(0, gstRatePercent),
    taxMode: isPharmacy ? 'GST_ON_TOP' : 'GST_INCLUSIVE',
  }).gstPaise;
}
