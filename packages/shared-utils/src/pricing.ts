/**
 * Pricing engine — the one place strip/tablet pricing, discounts and GST are calculated.
 * Spec: docs/domain/pricing-engine.md (rules R1–R9, golden examples G1–G10).
 *
 * Contract (do not break):
 * - Pure: no database, React, Node.js APIs, I/O, clock, randomness or module state.
 * - Integer paise in, integer paise out. No rupee floats. A GST rate is turned into integer
 *   basis points once (gstRateBp) and every division after that is exact integer arithmetic.
 * - Deterministic, and bad input throws instead of silently returning 0.
 *
 * Pack = the unit the supplier sells (a strip); base unit = what stock counts (a tablet).
 * Pack-level figures are canonical; per-tablet figures are derived (R1.6) and only used for
 * display and for loose tablets.
 */

export type GstSplitMode = 'CGST_SGST' | 'IGST';
export type TaxMode = 'GST_ON_TOP' | 'GST_INCLUSIVE';

const MAX_SAFE = Number.MAX_SAFE_INTEGER;

function assertPaise(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative whole number of paise (got ${value})`);
  }
}

function assertUnits(unitsPerPack: number): void {
  if (!Number.isSafeInteger(unitsPerPack) || unitsPerPack < 1) {
    throw new RangeError(`unitsPerPack must be a whole number >= 1 (got ${unitsPerPack})`);
  }
}

function safeProduct(a: number, b: number): number {
  const product = a * b;
  if (!Number.isSafeInteger(product) || product > MAX_SAFE) {
    throw new RangeError('Amount is too large to calculate exactly');
  }
  return product;
}

/** numerator ÷ denominator rounded half up, in exact integer arithmetic (R1.7). */
export function roundHalfUpDiv(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || numerator < 0) {
    throw new RangeError(`numerator must be a non-negative integer (got ${numerator})`);
  }
  if (!Number.isSafeInteger(denominator) || denominator < 1) {
    throw new RangeError(`denominator must be a positive integer (got ${denominator})`);
  }
  const remainder = numerator % denominator;
  const quotient = (numerator - remainder) / denominator;
  return remainder * 2 >= denominator ? quotient + 1 : quotient;
}

/** GST percent → integer basis points (5 → 500, 2.5 → 250). The only place a decimal rate is used. */
export function gstRateBp(ratePercent: number): number {
  if (!Number.isFinite(ratePercent) || ratePercent < 0 || ratePercent > 100) {
    throw new RangeError(`GST rate must be between 0 and 100 (got ${ratePercent})`);
  }
  return Math.round(ratePercent * 100);
}

/** GST on a taxable amount, rounded once (R1.2). */
export function gstOnTaxable(taxablePaise: number, rateBp: number): number {
  assertPaise(taxablePaise, 'taxable amount');
  return roundHalfUpDiv(safeProduct(taxablePaise, rateBp), 10_000);
}

/** Taxable part of a GST-inclusive amount (R1.5). */
export function taxableFromInclusive(inclusivePaise: number, rateBp: number): number {
  assertPaise(inclusivePaise, 'amount');
  return roundHalfUpDiv(safeProduct(inclusivePaise, 10_000), 10_000 + rateBp);
}

export interface GstParts {
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

/** Splits one GST amount: the odd paisa goes to CGST, SGST takes the remainder (R1.3/R1.4). */
export function splitGstAmount(gstPaise: number, mode: GstSplitMode): GstParts {
  assertPaise(gstPaise, 'GST amount');
  if (mode === 'IGST') return { cgstPaise: 0, sgstPaise: 0, igstPaise: gstPaise };
  const cgstPaise = roundHalfUpDiv(gstPaise, 2);
  return { cgstPaise, sgstPaise: gstPaise - cgstPaise, igstPaise: 0 };
}

/** Derived per-tablet figure from a pack figure (R1.6). Display and loose tablets only. */
export function unitFromPack(packPaise: number, unitsPerPack: number): number {
  assertPaise(packPaise, 'pack price');
  assertUnits(unitsPerPack);
  return roundHalfUpDiv(packPaise, unitsPerPack);
}

export interface SaleRate {
  /** Exact whole-pack (strip) price, ex-GST. */
  packExGstPaise: number;
  /** Per-tablet price, ex-GST. Derived when the strip was typed; exact when the tablet was typed. */
  unitExGstPaise: number;
}

/**
 * Two-way sale-rate edit. A strip price is kept exact and the tablet price derived from it; a
 * tablet price gives strip = tablet × tablets per strip, which is exact by construction. With no
 * strip (unitsPerPack null or 1) the pack and unit price are the same figure.
 */
export function editSaleRate(input: {
  unit: 'STRIP' | 'TABLET';
  valuePaise: number;
  unitsPerPack: number | null | undefined;
}): SaleRate {
  assertPaise(input.valuePaise, 'sale rate');
  const units = input.unitsPerPack ?? 1;
  assertUnits(units);
  if (input.unit === 'STRIP') {
    return { packExGstPaise: input.valuePaise, unitExGstPaise: unitFromPack(input.valuePaise, units) };
  }
  return { packExGstPaise: safeProduct(input.valuePaise, units), unitExGstPaise: input.valuePaise };
}

/** Whole packs exact + loose base units at the derived unit figure (R2). Shared by price and MRP. */
function packSplitAmount(packPaise: number, unitsPerPack: number | null | undefined, baseQty: number): number {
  assertPaise(packPaise, 'pack amount');
  if (!Number.isSafeInteger(baseQty) || baseQty < 0) {
    throw new RangeError(`quantity must be a non-negative whole number (got ${baseQty})`);
  }
  const units = unitsPerPack ?? 1;
  assertUnits(units);
  const packs = Math.floor(baseQty / units);
  const loose = baseQty - packs * units;
  return safeProduct(packs, packPaise) + safeProduct(loose, loose > 0 ? unitFromPack(packPaise, units) : 0);
}

/** Ex-GST amount for `baseQty` base units (tablets) of a pack-priced item (R2). */
export function lineExGstPaise(input: {
  packExGstPaise: number;
  unitsPerPack: number | null | undefined;
  baseQty: number;
}): number {
  return packSplitAmount(input.packExGstPaise, input.unitsPerPack, input.baseQty);
}

/** MRP ceiling for `baseQty` base units, or null when there is no MRP (R4.1, R4.4). */
export function lineMrpCapPaise(input: {
  packMrpPaise: number | null | undefined;
  unitsPerPack: number | null | undefined;
  baseQty: number;
}): number | null {
  if (input.packMrpPaise == null || input.packMrpPaise <= 0) return null;
  return packSplitAmount(input.packMrpPaise, input.unitsPerPack, input.baseQty);
}

export interface PriceLineInput {
  /** GST_ON_TOP: the ex-GST line amount. GST_INCLUSIVE (retail): the GST-inclusive line amount. */
  basePaise: number;
  /** Line discount plus any prorated bill discount, taken before GST (R3). */
  discountPaise?: number;
  gstRatePercent: number;
  split?: GstSplitMode;
  /** Line MRP ceiling (lineMrpCapPaise). Ignored for GST_INCLUSIVE. */
  mrpCapPaise?: number | null;
  taxMode?: TaxMode;
}

export interface PricedLine extends GstParts {
  /** The base amount as given (ex-GST for GST_ON_TOP, inclusive for GST_INCLUSIVE). */
  basePaise: number;
  /** Taxable value before discount — base, or the backward split of the MRP when capped. */
  listTaxablePaise: number;
  discountPaise: number;
  taxablePaise: number;
  gstPaise: number;
  /** What the customer pays for the line: taxable + GST, never above the MRP ceiling. */
  totalPaise: number;
  cappedAtMrp: boolean;
}

/** Taxable value before discount (R4.2): the base, or the MRP's taxable part when base + GST
 *  would exceed MRP. Exposed so priceInvoice() can prorate a bill discount on legal prices. */
export function listTaxablePaise(input: PriceLineInput): { listTaxablePaise: number; cappedAtMrp: boolean } {
  assertPaise(input.basePaise, 'line amount');
  const rateBp = gstRateBp(input.gstRatePercent);
  if ((input.taxMode ?? 'GST_ON_TOP') === 'GST_INCLUSIVE') {
    return { listTaxablePaise: taxableFromInclusive(input.basePaise, rateBp), cappedAtMrp: false };
  }
  const cap = input.mrpCapPaise;
  if (cap != null && cap > 0) {
    assertPaise(cap, 'MRP ceiling');
    if (input.basePaise + gstOnTaxable(input.basePaise, rateBp) > cap) {
      return { listTaxablePaise: taxableFromInclusive(cap, rateBp), cappedAtMrp: true };
    }
  }
  return { listTaxablePaise: input.basePaise, cappedAtMrp: false };
}

/** Prices one line: MRP cap first, then discount, then GST once (R1, R3, R4, R5). */
export function priceLine(input: PriceLineInput): PricedLine {
  const discountPaise = input.discountPaise ?? 0;
  assertPaise(discountPaise, 'discount');
  const rateBp = gstRateBp(input.gstRatePercent);
  const split = input.split ?? 'CGST_SGST';
  const taxMode = input.taxMode ?? 'GST_ON_TOP';

  if (taxMode === 'GST_INCLUSIVE') {
    // Retail: the stored price is already the charged price; discount comes off it, GST backed out.
    assertPaise(input.basePaise, 'line amount');
    if (discountPaise > input.basePaise) throw new RangeError('Discount is larger than the line amount');
    const totalPaise = input.basePaise - discountPaise;
    const taxablePaise = taxableFromInclusive(totalPaise, rateBp);
    const gstPaise = totalPaise - taxablePaise;
    return {
      basePaise: input.basePaise,
      listTaxablePaise: taxableFromInclusive(input.basePaise, rateBp),
      discountPaise,
      taxablePaise,
      gstPaise,
      totalPaise,
      cappedAtMrp: false,
      ...splitGstAmount(gstPaise, split),
    };
  }

  const { listTaxablePaise: list, cappedAtMrp } = listTaxablePaise(input);
  if (discountPaise > list) throw new RangeError('Discount is larger than the line amount');
  const taxablePaise = list - discountPaise;
  let gstPaise = gstOnTaxable(taxablePaise, rateBp);
  const cap = input.mrpCapPaise;
  // The total may never exceed MRP. At the cap with no discount, GST is MRP − taxable exactly
  // (R1.5); a rounding paisa after a discount is clamped the same way.
  if (cap != null && cap > 0 && ((cappedAtMrp && discountPaise === 0) || taxablePaise + gstPaise > cap)) {
    gstPaise = cap - taxablePaise;
  }
  return {
    basePaise: input.basePaise,
    listTaxablePaise: list,
    discountPaise,
    taxablePaise,
    gstPaise,
    totalPaise: taxablePaise + gstPaise,
    cappedAtMrp,
    ...splitGstAmount(gstPaise, split),
  };
}

export interface InvoiceTotals extends GstParts {
  discountPaise: number;
  taxablePaise: number;
  gstPaise: number;
  totalPaise: number;
}

/**
 * Prices a whole bill. The bill discount is prorated on each line's legal list value after its own
 * discount — floor per line, the last line with a non-zero share base takes the exact remainder
 * (R3). Totals are the sum of the priced lines, never recomputed from rates (R7).
 */
export function priceInvoice(
  lines: PriceLineInput[],
  billDiscountPaise = 0,
): { lines: PricedLine[]; totals: InvoiceTotals } {
  assertPaise(billDiscountPaise, 'bill discount');
  const weights = lines.map((line) => {
    const { listTaxablePaise: list } = listTaxablePaise(line);
    const own = line.discountPaise ?? 0;
    assertPaise(own, 'discount');
    if (own > list) throw new RangeError('Discount is larger than the line amount');
    return (line.taxMode ?? 'GST_ON_TOP') === 'GST_INCLUSIVE' ? line.basePaise - own : list - own;
  });
  const weightTotal = weights.reduce((sum, w) => sum + w, 0);
  if (billDiscountPaise > weightTotal) throw new RangeError('Bill discount is larger than the bill');

  const lastIndex = weights.reduce((last, w, i) => (w > 0 ? i : last), -1);
  let allocated = 0;
  const priced = lines.map((line, i) => {
    let share = 0;
    if (billDiscountPaise > 0 && weights[i]! > 0) {
      share =
        i === lastIndex
          ? billDiscountPaise - allocated
          : Math.floor(safeProduct(billDiscountPaise, weights[i]!) / weightTotal);
      allocated += share;
    }
    return priceLine({ ...line, discountPaise: (line.discountPaise ?? 0) + share });
  });

  const totals = priced.reduce<InvoiceTotals>(
    (sum, line) => ({
      discountPaise: sum.discountPaise + line.discountPaise,
      taxablePaise: sum.taxablePaise + line.taxablePaise,
      gstPaise: sum.gstPaise + line.gstPaise,
      cgstPaise: sum.cgstPaise + line.cgstPaise,
      sgstPaise: sum.sgstPaise + line.sgstPaise,
      igstPaise: sum.igstPaise + line.igstPaise,
      totalPaise: sum.totalPaise + line.totalPaise,
    }),
    { discountPaise: 0, taxablePaise: 0, gstPaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0, totalPaise: 0 },
  );
  return { lines: priced, totals };
}

export interface PurchaseLineAmounts extends GstParts {
  amountPaise: number;
  taxablePaise: number;
  gstPaise: number;
  totalPaise: number;
}

/**
 * Supplier side of a purchase line (R8): amount = quantity × rate, GST once on the amount.
 * A row is either CGST+SGST or IGST. Equal CGST/SGST rates (the legal case) split by R1.3; an
 * unequal pair (bad source data) keeps CGST at its own rate and gives SGST the remainder, so the
 * halves still sum to the single GST figure.
 */
export function purchaseLine(input: {
  ratePaise: number;
  quantity: number;
  cgstPercent: number;
  sgstPercent: number;
  igstPercent?: number;
}): PurchaseLineAmounts {
  assertPaise(input.ratePaise, 'purchase rate');
  if (!Number.isSafeInteger(input.quantity) || input.quantity < 0) {
    throw new RangeError(`quantity must be a non-negative whole number (got ${input.quantity})`);
  }
  const amountPaise = safeProduct(input.ratePaise, input.quantity);
  const cgstBp = gstRateBp(input.cgstPercent);
  const sgstBp = gstRateBp(input.sgstPercent);
  const igstBp = gstRateBp(input.igstPercent ?? 0);
  const gstPaise = gstOnTaxable(amountPaise, cgstBp + sgstBp + igstBp);

  let parts: GstParts;
  if (cgstBp + sgstBp === 0) {
    parts = { cgstPaise: 0, sgstPaise: 0, igstPaise: gstPaise };
  } else if (igstBp === 0 && cgstBp === sgstBp) {
    parts = splitGstAmount(gstPaise, 'CGST_SGST');
  } else {
    const igstPaise = igstBp > 0 ? gstOnTaxable(amountPaise, igstBp) : 0;
    const cgstPaise = Math.min(gstOnTaxable(amountPaise, cgstBp), gstPaise - igstPaise);
    parts = { cgstPaise, sgstPaise: gstPaise - igstPaise - cgstPaise, igstPaise };
  }
  return { amountPaise, taxablePaise: amountPaise, gstPaise, totalPaise: amountPaise + gstPaise, ...parts };
}

/** Profit and margin on ex-GST figures: GST collected is owed to the government, not profit. */
export function lineProfit(input: { salesTaxablePaise: number; purchaseAmountPaise: number }): {
  profitPaise: number;
  marginPercent: number | null;
} {
  assertPaise(input.salesTaxablePaise, 'sales amount');
  assertPaise(input.purchaseAmountPaise, 'purchase amount');
  const profitPaise = input.salesTaxablePaise - input.purchaseAmountPaise;
  return {
    profitPaise,
    marginPercent: input.salesTaxablePaise > 0 ? (profitPaise / input.salesTaxablePaise) * 100 : null,
  };
}

/**
 * R4a — a sale rate (ex-GST, whole strip) above the strip MRP is rejected, not capped: even before
 * GST it is more than the customer may legally be charged. A rate whose GST pushes it over MRP is
 * still allowed and simply charged at MRP (R4). No MRP (null/0) = no limit. Shared by Purchase
 * Import Review, Inventory → Edit product and both server write paths.
 */
export function saleRateAboveMrp(stripExGstPaise: number | null | undefined, mrpStripPaise: number | null | undefined): boolean {
  return mrpStripPaise != null && mrpStripPaise > 0 && stripExGstPaise != null && stripExGstPaise > mrpStripPaise;
}
