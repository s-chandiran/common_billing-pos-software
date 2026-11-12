/**
 * Reorder / repeat purchase (docs/domain/sale-reorder.md). The reorder modal (opened from the
 * Sales screen or a bill detail) dispatches this event; App.tsx switches to POS Checkout and
 * hands the target to PosPage, which loads the lines into a fresh cart — the same no-router
 * window-event pattern as add-on bills (lib/add-on-bill.ts).
 */
import type { ProductSearchResult } from '../api/pos-api.js';
import {
  addProduct,
  cartLineKey,
  quantityInCart,
  sellableQuantity,
  setUnitMode,
  type CartState,
} from './cart.js';

/** The earlier bill a reorder was started from. Audit link only — never priced from. */
export interface ReorderSource {
  saleId: string;
  invoiceNumber: string;
}

export interface ReorderTarget extends ReorderSource {
  customerName: string;
  customerPhone: string;
  customerAge: string;
  customerAddress: string;
  doctorName: string;
  /** Today's products and the cashier-confirmed quantity in base units (tablets). */
  lines: Array<{ product: ProductSearchResult; quantity: number }>;
}

export const START_REORDER_EVENT = 'pos:start-reorder';

export function requestReorder(target: ReorderTarget): void {
  window.dispatchEvent(new CustomEvent<ReorderTarget>(START_REORDER_EVENT, { detail: target }));
}

/** Validates a stored parked-bill value so a corrupt record never crashes the till. */
export function parseReorderSource(value: unknown): ReorderSource | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Partial<ReorderSource>;
  return typeof v.saleId === 'string' && typeof v.invoiceNumber === 'string'
    ? { saleId: v.saleId, invoiceNumber: v.invoiceNumber }
    : null;
}

/**
 * Adds one reorder line to the cart at `quantity` base units, capped by sellable stock left
 * after what the cart already holds (never oversells — the server re-checks at Charge anyway).
 * A quantity that is not a whole number of strips puts the line in Tablet mode, so the cart
 * shows exactly what will be billed. Returns the cart unchanged with `added: 0` when nothing fits.
 */
export function addReorderLine(
  cart: CartState,
  product: ProductSearchResult,
  quantity: number,
): { cart: CartState; added: number } {
  const key = cartLineKey({ productId: product.id, pinnedBatchId: product.pinnedBatchId });
  const room = sellableQuantity(product.availableQuantity) - quantityInCart(cart, key);
  const wanted = Math.min(Math.max(0, Math.floor(quantity)), room);
  if (wanted <= 0) return { cart, added: 0 };

  const next = quantityInCart(cart, key) + wanted;
  const withLine = addProduct(cart, product);
  const withQuantity: CartState = {
    lines: withLine.lines.map((line) => (cartLineKey(line) === key ? { ...line, quantity: next } : line)),
  };
  const line = withQuantity.lines.find((l) => cartLineKey(l) === key);
  const partStrip = line?.unitMode === 'STRIP' && line.unitsPerPack != null && next % line.unitsPerPack !== 0;
  // setUnitMode() is the one place that re-derives the per-tablet price for a mode switch.
  return { cart: partStrip ? setUnitMode(withQuantity, key, 'TABLET') : withQuantity, added: wanted };
}
