import {
  addGstCapped,
  lineExGstPaise,
  lineMrpCapPaise,
  listTaxablePaise,
  priceLine,
  type PriceLineInput,
  type PricedLine,
} from '@retail-pos/shared-utils';

export type CartUnitMode = 'STRIP' | 'TABLET';

export interface CartLine {
  productId: string;
  name: string;
  /** Effective per-tablet CHARGED price for the currently selected unitMode — GST already added
   *  on top of the ex-GST stripPricePaise/tabletPricePaise and capped at mrpPaise (per-tablet;
   *  see docs/domain/gst-on-top-pricing.md). quantity is ALWAYS the base tablet count — see
   *  docs/BUSINESS_RULES.md § strip/tablet pricing. */
  unitPricePaise: number;
  quantity: number;
  gstRatePercent: number;
  batchNumber?: string | null;
  expiryDate?: string | null;
  mrpPaise?: number | null;
  /** Exact whole-strip MRP (migration 065). Absent/null on older batches → per-tablet × units. */
  mrpPackPaise?: number | null;
  /** False for a retail product (stored price already includes GST). Absent on lines parked before
   *  this field existed — then a line without an MRP is treated as retail, as before. */
  isPharmacy?: boolean;
  availableQuantity?: number | undefined;
  /** Null when this product has no strip pricing set — no Strip/Tablet toggle is shown then,
   *  and unitMode/stripPricePaise/tabletPricePaise are irrelevant. */
  unitsPerPack: number | null;
  unitMode: CartUnitMode;
  /** Whole-strip/pack price, EX-GST. Only meaningful when unitsPerPack is set. */
  stripPricePaise: number | null;
  /** Per-tablet price, EX-GST. Only meaningful when unitsPerPack is set. */
  tabletPricePaise: number | null;
  /** Ex-GST price of one base unit, before addGstCapped. Set for lines added after GST-on-top.
   *  The Strip Rate column uses this when the product has no whole-strip price. */
  exGstUnitPricePaise?: number;
  /** Line-level discount, 0-100. Applied to this line's gross (unitPricePaise × quantity)
   *  before GST — see lineDiscountPaise(). A separate bill-level discount (entered once for
   *  the whole cart, not stored per line) is layered on top by distributeBillDiscount(). */
  discountPercent: number;
  /**
   * Set when the line was added by scanning that batch's shelf sticker.
   * Null for a normal product scan, which still merges by product and uses FEFO.
   */
  pinnedBatchId?: string | null;
}

export interface CartState {
  lines: CartLine[];
}

export function createCart(): CartState {
  return { lines: [] };
}

export interface AddableProduct {
  id: string;
  name: string;
  sellingPricePaise: number;
  gstRatePercent?: number;
  batchNumber?: string | null;
  expiryDate?: string | null;
  mrpPaise?: number | null;
  availableQuantity?: number | undefined;
  unitsPerPack?: number | null;
  unitSellingPricePaise?: number | null;
  /** Coherent batch-level override — see the coherent-set rule in docs/BUSINESS_RULES.md.
   *  Only used together; never mixed with the product-level fields above. */
  batchSellingPricePaise?: number | null;
  batchUnitsPerPack?: number | null;
  batchUnitSellingPricePaise?: number | null;
  /** Shelf-sticker scan. Keeps this add on its own line instead of merging into the product. */
  pinnedBatchId?: string | null;
  /** False only for a retail product, whose stored price is already the charged amount.
   *  Omitted means pharmacy-style GST-on-top, which is what existing cart callers do. */
  isPharmacy?: boolean;
  /** The batch the price/MRP came from; only its exact strip MRP is read. */
  catalogBatch?: { mrpPackPaise?: number | null } | null;
}

/** Identity of a cart line. Unpinned lines stay keyed by product so existing callers keep working. */
export function cartLineKey(line: { productId: string; pinnedBatchId?: string | null | undefined }): string {
  return line.pinnedBatchId || line.productId;
}

/**
 * Resolves strip/tablet pricing per the coherent-set rule: prefer the batch's own complete
 * set (unitsPerPack + sellingPricePaise + unitSellingPricePaise) when present, otherwise fall
 * back to the product's complete set. Never mixes a batch price with the product's pack size,
 * or vice versa.
 */
function resolveStripPricing(product: AddableProduct): {
  unitsPerPack: number | null;
  stripPricePaise: number | null;
  tabletPricePaise: number | null;
} {
  if (product.batchUnitsPerPack != null) {
    return {
      unitsPerPack: product.batchUnitsPerPack,
      stripPricePaise: product.batchSellingPricePaise ?? product.sellingPricePaise,
      tabletPricePaise: product.batchUnitSellingPricePaise ?? null,
    };
  }
  if (product.unitsPerPack != null) {
    return {
      unitsPerPack: product.unitsPerPack,
      stripPricePaise: product.sellingPricePaise,
      tabletPricePaise: product.unitSellingPricePaise ?? null,
    };
  }
  return { unitsPerPack: null, stripPricePaise: null, tabletPricePaise: null };
}

/** Ex-GST price of one base unit: the whole-strip price ÷ tablets when strip pricing is set,
 *  otherwise the stored selling price. This is the figure before addGstCapped. */
export function exGstUnitPricePaise(product: AddableProduct): number {
  const { unitsPerPack, stripPricePaise } = resolveStripPricing(product);
  return unitsPerPack != null
    ? Math.round((stripPricePaise ?? product.sellingPricePaise * unitsPerPack) / unitsPerPack)
    : product.sellingPricePaise;
}

/** Per-tablet (or per-unit) price the till will actually charge.
 *  Pharmacy: ex-GST unit price, then GST added and capped at the per-tablet MRP.
 *  Retail (`isPharmacy === false`): the stored price, with no GST added. */
export function chargedUnitPricePaise(product: AddableProduct): number {
  const exGstPaise = exGstUnitPricePaise(product);
  if (product.isPharmacy === false) return exGstPaise;
  return addGstCapped(exGstPaise, product.gstRatePercent ?? 0, product.mrpPaise).chargedPaise;
}

/** Strip Rate column: the whole-strip ex-GST price, or the ex-GST unit price when this
 *  product has no strip. Never the GST-inclusive charged price. */
export function lineStripRatePaise(line: CartLine): number {
  if (line.stripPricePaise != null) return line.stripPricePaise;
  return line.exGstUnitPricePaise ?? line.unitPricePaise;
}

/** Search-row prices, ex-GST, matching the cart's Strip Rate and the per-tablet charge basis.
 *  A strip-priced product quotes the strip as the main figure (that is what Enter adds) and
 *  the tablet beside it. A product with no strip quotes the single unit price once. */
export function searchSuggestionPrices(product: AddableProduct): {
  primaryPaise: number;
  unitsPerPack: number | null;
  tabletPaise: number | null;
} {
  const { unitsPerPack, stripPricePaise } = resolveStripPricing(product);
  if (unitsPerPack != null && unitsPerPack >= 1 && stripPricePaise != null) {
    return {
      primaryPaise: stripPricePaise,
      unitsPerPack,
      tabletPaise: exGstUnitPricePaise(product),
    };
  }
  return { primaryPaise: exGstUnitPricePaise(product), unitsPerPack: null, tabletPaise: null };
}

/** Quantity a Strip-mode +/- step or add moves by; Tablet mode always steps by 1 base unit. */
export function unitStep(line: Pick<CartLine, 'unitMode' | 'unitsPerPack'>): number {
  return line.unitMode === 'STRIP' ? (line.unitsPerPack ?? 1) : 1;
}

/** How many base units the next addProduct() call for this product will add — a full strip for
 *  a product defaulting to Strip mode, matching the current line's step if it's already in the
 *  cart. Callers use this to size their available-stock check before calling addProduct(). */
export function pendingAddQuantity(cart: CartState, product: AddableProduct): number {
  const existing = cart.lines.find((line) => cartLineKey(line) === cartLineKey({ productId: product.id, pinnedBatchId: product.pinnedBatchId }));
  if (existing) return unitStep(existing);
  const { unitsPerPack } = resolveStripPricing(product);
  return unitsPerPack ?? 1;
}

export function addProduct(cart: CartState, product: AddableProduct): CartState {
  const key = cartLineKey({ productId: product.id, pinnedBatchId: product.pinnedBatchId });
  const existing = cart.lines.find((line) => cartLineKey(line) === key);
  if (existing) {
    return {
      lines: cart.lines.map((line) =>
        cartLineKey(line) === key ? { ...line, quantity: line.quantity + unitStep(line) } : line,
      ),
    };
  }
  const { unitsPerPack, stripPricePaise, tabletPricePaise } = resolveStripPricing(product);
  // A product with coherent strip pricing defaults to STRIP mode — one full strip added at a
  // time, priced the same way setUnitMode()'s STRIP branch derives the per-tablet price, so the
  // two paths never disagree. Without strip pricing (unitsPerPack null), behaviour is unchanged:
  // TABLET mode, 1 base unit at the per-unit price.
  const unitMode: CartUnitMode = unitsPerPack != null ? 'STRIP' : 'TABLET';
  const quantity = unitsPerPack ?? 1;
  const unitPricePaise = chargedUnitPricePaise(product);
  return {
    lines: [
      ...cart.lines,
      {
        productId: product.id,
        name: product.name,
        unitPricePaise,
        quantity,
        gstRatePercent: product.gstRatePercent ?? 0,
        batchNumber: product.batchNumber ?? null,
        expiryDate: product.expiryDate ?? null,
        mrpPaise: product.mrpPaise ?? null,
        mrpPackPaise: product.catalogBatch?.mrpPackPaise ?? null,
        isPharmacy: product.isPharmacy !== false,
        availableQuantity: product.availableQuantity,
        unitsPerPack,
        unitMode,
        stripPricePaise,
        tabletPricePaise,
        exGstUnitPricePaise: exGstUnitPricePaise(product),
        discountPercent: 0,
        pinnedBatchId: product.pinnedBatchId ?? null,
      },
    ],
  };
}

export function updateQuantity(cart: CartState, productId: string, quantity: number): CartState {
  if (quantity <= 0) {
    return { lines: cart.lines.filter((line) => cartLineKey(line) !== productId) };
  }
  return {
    lines: cart.lines.map((line) => (cartLineKey(line) === productId ? { ...line, quantity } : line)),
  };
}

/** True when the current tablet quantity already divides evenly into whole strips — no rounding
 *  needed to switch to Strip mode. */
export function canSelectStripMode(line: Pick<CartLine, 'unitsPerPack' | 'quantity'>): boolean {
  return line.unitsPerPack != null && line.quantity % line.unitsPerPack === 0;
}

/** True when a line can switch to Strip mode: either it's already a whole number of strips, or
 *  rounding its quantity up to the next full strip still fits within available stock. Used to
 *  gate the Strip control in the UI — setUnitMode() applies the same rounding. */
export function canSwitchToStrip(
  line: Pick<CartLine, 'unitsPerPack' | 'quantity' | 'availableQuantity'>,
): boolean {
  if (line.unitsPerPack == null) return false;
  if (canSelectStripMode(line)) return true;
  const roundedUp = Math.ceil(line.quantity / line.unitsPerPack) * line.unitsPerPack;
  return roundedUp <= sellableQuantity(line.availableQuantity);
}

/**
 * Switches a line's display/pricing unit. Switching to Strip mode when the quantity isn't
 * already a whole number of strips rounds it UP to the next full strip (never down — a
 * half-consumed strip is not something the app tracks), as long as that fits within
 * availableQuantity; otherwise the line is returned unchanged (mirrors canSwitchToStrip(),
 * which callers should use to disable the Strip control before this is ever reached).
 * Tablet mode never changes quantity. Both modes charge the same per-tablet price:
 * round(strip price ÷ current tablets per strip), then GST added and capped at the per-tablet
 * MRP (docs/domain/gst-on-top-pricing.md). A stored tabletPricePaise left over from an older
 * pack size (for example ÷10 after the strip was changed to 12) is not used. stripPricePaise is
 * always set whenever unitsPerPack is (see resolveStripPricing()'s invariant), so there is no
 * ex-GST fallback to compute here any more.
 */
export function setUnitMode(cart: CartState, productId: string, mode: CartUnitMode): CartState {
  return {
    lines: cart.lines.map((line) => {
      if (cartLineKey(line) !== productId || line.unitsPerPack == null || line.stripPricePaise == null) {
        return line;
      }
      let quantity = line.quantity;
      if (mode === 'STRIP' && !canSelectStripMode(line)) {
        const roundedUp = Math.ceil(line.quantity / line.unitsPerPack) * line.unitsPerPack;
        if (roundedUp > sellableQuantity(line.availableQuantity)) return line;
        quantity = roundedUp;
      }
      const exGstUnitPricePaise = Math.round(line.stripPricePaise / line.unitsPerPack);
      const unitPricePaise = addGstCapped(exGstUnitPricePaise, line.gstRatePercent, line.mrpPaise).chargedPaise;
      return { ...line, unitMode: mode, unitPricePaise, quantity };
    }),
  };
}

export function clearCart(): CartState {
  return createCart();
}

/**
 * Cart pricing is the shared pricing engine (packages/shared-utils/src/pricing.ts,
 * docs/domain/pricing-engine.md) fed exactly the inputs the server's priceLineChunks() uses in
 * build-sale-commit.ts, so the preview is the charge:
 *  - pharmacy: ex-GST amount = whole strips at the exact strip price + loose tablets at the derived
 *    per-tablet price (R2); MRP ceiling from the exact strip MRP (R4, cap first); discounts are
 *    ex-GST and come off before GST (R3); GST is added ONCE on the line (R1).
 *  - retail (isPharmacy false): the stored price already includes GST; discounts come off it and
 *    GST is backed out (R5).
 * The cart never trusts a stored per-tablet price (it can be stale after a pack-size change); the
 * till always submits the derived figure, which the server prices the same way.
 */

function isRetailLine(line: CartLine): boolean {
  return line.isPharmacy === false || (line.isPharmacy === undefined && line.mrpPaise == null);
}

function packUnits(line: CartLine): number | null {
  return line.unitsPerPack != null && line.unitsPerPack > 0 && line.stripPricePaise != null ? line.unitsPerPack : null;
}

function nonNegativeInt(value: number | null | undefined): number {
  return Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : 0;
}

/** The engine input for this line before any discount. */
function lineInput(line: CartLine): PriceLineInput {
  const units = packUnits(line);
  const qty = nonNegativeInt(line.quantity);
  const retail = isRetailLine(line);
  const basePaise = units
    ? lineExGstPaise({ packExGstPaise: nonNegativeInt(line.stripPricePaise), unitsPerPack: units, baseQty: qty })
    : nonNegativeInt(retail ? line.unitPricePaise : (line.exGstUnitPricePaise ?? line.unitPricePaise)) * qty;
  let mrpCapPaise: number | null = null;
  if (!retail && line.mrpPaise != null && (line.mrpPaise > 0 || (line.mrpPackPaise ?? 0) > 0)) {
    const packMrp = units ? (line.mrpPackPaise ?? line.mrpPaise * units) : line.mrpPaise;
    mrpCapPaise = lineMrpCapPaise({ packMrpPaise: nonNegativeInt(packMrp), unitsPerPack: units, baseQty: qty });
  }
  return {
    basePaise,
    gstRatePercent: Math.max(0, line.gstRatePercent || 0),
    mrpCapPaise,
    taxMode: retail ? 'GST_INCLUSIVE' : 'GST_ON_TOP',
  };
}

/** Prices the line with a total discount, clamping it so a half-typed discount never throws. */
function pricedLine(line: CartLine, discountPaise: number): PricedLine {
  const input = lineInput(line);
  const gross = lineGrossPaise(line);
  return priceLine({ ...input, discountPaise: Math.max(0, Math.min(nonNegativeInt(discountPaise), gross)) });
}

/**
 * The amount discounts are measured against: for pharmacy the ex-GST value after the MRP cap
 * (R4: the list price is legal first), for retail the GST-inclusive price.
 */
export function lineGrossPaise(line: CartLine): number {
  const input = lineInput(line);
  return input.taxMode === 'GST_INCLUSIVE' ? input.basePaise : listTaxablePaise(input).listTaxablePaise;
}

/** This line's own %-based discount, in paise — never the bill-level discount, which isn't
 *  stored per line. See distributeBillDiscount() for the combined figure sent at Charge. */
export function lineDiscountPaise(line: CartLine): number {
  if (!line.discountPercent) return 0;
  const gross = lineGrossPaise(line);
  return Math.min(gross, Math.round((gross * line.discountPercent) / 100));
}

/** What the customer pays for this line after its own discount (GST included). */
export function lineTotalPaise(line: CartLine): number {
  return pricedLine(line, lineDiscountPaise(line)).totalPaise;
}

/** CGST/SGST of this line after its own discount — the engine split (CGST + SGST = GST). */
export function lineGst(line: CartLine) {
  const priced = pricedLine(line, lineDiscountPaise(line));
  const half = line.gstRatePercent > 0 ? line.gstRatePercent / 2 : 0;
  return {
    taxableAmountPaise: priced.taxablePaise,
    cgstRatePercent: half,
    cgstPaise: priced.cgstPaise,
    sgstRatePercent: half,
    sgstPaise: priced.sgstPaise,
  };
}

export function lineMrpTotalPaise(line: CartLine): number {
  return (line.mrpPaise ?? line.unitPricePaise) * line.quantity;
}

/** Constant per-pack MRP for display — never scales with quantity. The exact strip MRP when the
 *  batch stores one (migration 065), else per-tablet MRP × tablets per strip. */
export function lineMrpUnitPaise(line: CartLine): number {
  const base = line.mrpPaise ?? line.unitPricePaise;
  if (!line.unitsPerPack) return base;
  return line.mrpPackPaise ?? base * line.unitsPerPack;
}

export function cartTotalPaise(cart: CartState): number {
  return cart.lines.reduce((sum, line) => sum + lineTotalPaise(line), 0);
}

export function cartGrossPaise(cart: CartState): number {
  return cart.lines.reduce((sum, line) => sum + lineGrossPaise(line), 0);
}

export function cartLineDiscountPaise(cart: CartState): number {
  return cart.lines.reduce((sum, line) => sum + lineDiscountPaise(line), 0);
}

/** Sets a line's discount as a percent of its gross amount, clamped to 0-100. */
export function setLineDiscountPercent(cart: CartState, productId: string, percent: number): CartState {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  return {
    lines: cart.lines.map((line) => (cartLineKey(line) === productId ? { ...line, discountPercent: clamped } : line)),
  };
}

/** Sets a line's discount as a rupee amount, back-solving the equivalent percent against the
 *  line's gross so Dis% and Dis₹ always agree — editing either field keeps the other in sync. */
export function setLineDiscountPaise(cart: CartState, productId: string, paise: number): CartState {
  return {
    lines: cart.lines.map((line) => {
      if (cartLineKey(line) !== productId) return line;
      const gross = lineGrossPaise(line);
      const clampedPaise = Math.max(0, Math.min(gross, Number.isFinite(paise) ? paise : 0));
      const percent = gross > 0 ? (clampedPaise / gross) * 100 : 0;
      return { ...line, discountPercent: percent };
    }),
  };
}

export interface LineDiscountShare {
  productId: string;
  /** This line's own %-based discount alone. */
  lineDiscountPaise: number;
  /** This line's proportional share of the bill-level discount. */
  billSharePaise: number;
  /** The combined figure to submit as this line's `discountPaise` at Charge. */
  totalDiscountPaise: number;
  /** Line total after both discounts, GST included — what the server will charge for the line. */
  netPaise: number;
  /** GST on the line after both discounts. */
  cgstPaise: number;
  sgstPaise: number;
}

/**
 * Distributes the bill-level discount across lines in proportion to each line's value after its
 * own discount (ex-GST for pharmacy, R3), floor per line with the last line taking the exact
 * remainder. The combined figure per line is what Charge sends as `discountPaise`, and each line
 * is then priced with it exactly as the server prices it. Clamped so a bill discount can never
 * exceed what the lines are worth.
 */
export function distributeBillDiscount(cart: CartState, billDiscountPaise: number): LineDiscountShare[] {
  const own = cart.lines.map((line) => lineDiscountPaise(line));
  const weights = cart.lines.map((line, i) => Math.max(0, lineGrossPaise(line) - own[i]!));
  const weightTotal = weights.reduce((sum, w) => sum + w, 0);
  const clamped = Math.max(0, Math.min(nonNegativeInt(billDiscountPaise), weightTotal));
  let last = -1;
  weights.forEach((w, i) => {
    if (w > 0) last = i;
  });
  let allocated = 0;
  return cart.lines.map((line, index) => {
    let share = 0;
    if (clamped > 0 && weights[index]! > 0) {
      share = index === last ? clamped - allocated : Math.floor((clamped * weights[index]!) / weightTotal);
      allocated += share;
    }
    const totalDiscountPaise = own[index]! + share;
    const priced = pricedLine(line, totalDiscountPaise);
    return {
      productId: line.productId,
      lineDiscountPaise: own[index]!,
      billSharePaise: share,
      totalDiscountPaise,
      netPaise: priced.totalPaise,
      cgstPaise: priced.cgstPaise,
      sgstPaise: priced.sgstPaise,
    };
  });
}

/** Cart total after both line-level and bill-level discounts — what the customer actually pays. */
export function cartNetTotalPaise(cart: CartState, billDiscountPaise: number): number {
  return distributeBillDiscount(cart, billDiscountPaise).reduce((sum, share) => sum + share.netPaise, 0);
}

/** Total discount (line + bill) actually applied — the bill bar's Discount figure. */
export function cartNetDiscountPaise(cart: CartState, billDiscountPaise: number): number {
  return distributeBillDiscount(cart, billDiscountPaise).reduce((sum, share) => sum + share.totalDiscountPaise, 0);
}

/** Bill-level CGST/SGST after both discounts — the same per-line figures the server stores. */
export function cartNetGstTotals(
  cart: CartState,
  billDiscountPaise: number,
): { cgstPaise: number; sgstPaise: number } {
  return distributeBillDiscount(cart, billDiscountPaise).reduce(
    (totals, share) => ({ cgstPaise: totals.cgstPaise + share.cgstPaise, sgstPaise: totals.sgstPaise + share.sgstPaise }),
    { cgstPaise: 0, sgstPaise: 0 },
  );
}

/** Bill-level CGST/SGST with line discounts only. */
export function cartGstTotals(cart: CartState): { cgstPaise: number; sgstPaise: number } {
  return cart.lines.reduce(
    (totals, line) => {
      const gst = lineGst(line);
      return {
        cgstPaise: totals.cgstPaise + gst.cgstPaise,
        sgstPaise: totals.sgstPaise + gst.sgstPaise,
      };
    },
    { cgstPaise: 0, sgstPaise: 0 },
  );
}

export function cartItemCount(cart: CartState): number {
  return cart.lines.reduce((sum, line) => sum + line.quantity, 0);
}

export function quantityInCart(cart: CartState, productId: string): number {
  return cart.lines.find((line) => cartLineKey(line) === productId)?.quantity ?? 0;
}

export function sellableQuantity(availableQuantity: number | undefined): number {
  return Math.max(0, availableQuantity ?? 0);
}

export function canAddUnit(
  cart: CartState,
  productId: string,
  availableQuantity: number | undefined,
  increment = 1,
): boolean {
  return quantityInCart(cart, productId) + increment <= sellableQuantity(availableQuantity);
}
