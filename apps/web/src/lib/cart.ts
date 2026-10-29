import { addGstCapped, splitGst } from '@retail-pos/shared-utils';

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
 * Exact gross for this line — mirrors resolveLineGross() in
 * packages/domain-core/src/sales/build-sale-commit.ts, so the cart preview always equals what
 * the server will actually charge. Fixes the rounding-amplification bug where
 * `unitPricePaise * quantity` multiplied a rounded per-tablet price by a potentially large
 * tablet quantity, so the error scaled with quantity sold. Deliberately **ignores any stored
 * tablet price** here, same as `exGstUnitPricePaise()`/`setUnitMode()` always do — a cached
 * `tabletPricePaise` can be stale after a pack-size change (see "prices Tablet mode from the
 * current pack, not a stale per-tablet price" in cart.test.ts), so this line's own charged rate
 * is always the freshly-derived one, and that's what gets split into exact strips below. When
 * the product has no strip pricing, `unitPricePaise * quantity` is already exact and unchanged.
 * Otherwise, split quantity into whole strips (charged exactly off stripPricePaise) plus a
 * loose-tablet remainder bounded to `unitsPerPack - 1` tablets (still at the rounded per-tablet
 * rate — the only rounding left). Guarded on `mrpPaise != null` as the pharmacy/GST-on-top
 * signal, matching how this line's own `unitPricePaise` was originally computed (see
 * `chargedUnitPricePaise()`) — a retail line has no MRP concept and keeps the simple multiply.
 */
export function lineGrossPaise(line: CartLine): number {
  const unitsPerPack = line.unitsPerPack;
  const usingDerivedRate =
    unitsPerPack != null && unitsPerPack > 0 && line.stripPricePaise != null && line.mrpPaise != null;
  if (!usingDerivedRate) return line.unitPricePaise * line.quantity;

  const stripCount = Math.floor(line.quantity / unitsPerPack!);
  const looseQty = line.quantity - stripCount * unitsPerPack!;
  const chargedStripPaise = addGstCapped(
    line.stripPricePaise!,
    line.gstRatePercent,
    line.mrpPaise! * unitsPerPack!,
  ).chargedPaise;
  return stripCount * chargedStripPaise + looseQty * line.unitPricePaise;
}

/** This line's own %-based discount, in paise — never the bill-level discount, which isn't
 *  stored per line. See distributeBillDiscount() for the combined figure sent at Charge. */
export function lineDiscountPaise(line: CartLine): number {
  if (!line.discountPercent) return 0;
  return Math.round((lineGrossPaise(line) * line.discountPercent) / 100);
}

export function lineTotalPaise(line: CartLine): number {
  return lineGrossPaise(line) - lineDiscountPaise(line);
}

export function lineGst(line: CartLine) {
  return splitGst(lineTotalPaise(line), line.gstRatePercent);
}

export function lineMrpTotalPaise(line: CartLine): number {
  return (line.mrpPaise ?? line.unitPricePaise) * line.quantity;
}

/** Constant per-pack MRP for display — unlike lineMrpTotalPaise(), never scales with quantity.
 *  Whole-strip MRP when the product has strip pricing, else the flat per-unit MRP. */
export function lineMrpUnitPaise(line: CartLine): number {
  const base = line.mrpPaise ?? line.unitPricePaise;
  return line.unitsPerPack ? base * line.unitsPerPack : base;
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
  /** Line total after both discounts — feeds the GST split shown on screen. */
  netPaise: number;
}

/**
 * Distributes a single bill-level discount (entered once, e.g. "Bill Discount ₹") across cart
 * lines proportional to each line's already-line-discounted total, floor-rounded with the last
 * line absorbing the remainder — the same allocation the server's applyLineDiscount() uses for
 * a lump discount, so the totals shown here and the discountPaise sent per item at Charge never
 * disagree. Clamped to the cart's post-line-discount total: a bill discount can never exceed
 * what's actually owed.
 */
export function distributeBillDiscount(cart: CartState, billDiscountPaise: number): LineDiscountShare[] {
  const afterLineDiscount = cartTotalPaise(cart);
  const clamped = Math.max(0, Math.min(billDiscountPaise, afterLineDiscount));
  let remaining = clamped;
  return cart.lines.map((line, index) => {
    const netBefore = lineTotalPaise(line);
    const share =
      index === cart.lines.length - 1
        ? remaining
        : afterLineDiscount > 0
          ? Math.floor((clamped * netBefore) / afterLineDiscount)
          : 0;
    remaining -= share;
    const ownDiscount = lineDiscountPaise(line);
    return {
      productId: line.productId,
      lineDiscountPaise: ownDiscount,
      billSharePaise: share,
      totalDiscountPaise: ownDiscount + share,
      netPaise: netBefore - share,
    };
  });
}

/** Cart total after both line-level and bill-level discounts — what the customer actually pays. */
export function cartNetTotalPaise(cart: CartState, billDiscountPaise: number): number {
  const afterLineDiscount = cartTotalPaise(cart);
  return afterLineDiscount - Math.max(0, Math.min(billDiscountPaise, afterLineDiscount));
}

/** Bill-level CGST/SGST after both discounts, split per line off distributeBillDiscount()'s
 *  net figure — this is what the printed/screen GST summary must show once a bill discount
 *  is entered, not cartGstTotals() (line-discount only). */
export function cartNetGstTotals(
  cart: CartState,
  billDiscountPaise: number,
): { cgstPaise: number; sgstPaise: number } {
  const breakdown = distributeBillDiscount(cart, billDiscountPaise);
  return cart.lines.reduce(
    (totals, line, index) => {
      const gst = splitGst(breakdown[index]!.netPaise, line.gstRatePercent);
      return { cgstPaise: totals.cgstPaise + gst.cgstPaise, sgstPaise: totals.sgstPaise + gst.sgstPaise };
    },
    { cgstPaise: 0, sgstPaise: 0 },
  );
}

/** Bill-level CGST/SGST, summed from the same per-line split the printed invoice uses, so the
 *  screen's GST summary and the bill can never disagree. */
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
