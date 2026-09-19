import { splitGst } from '@retail-pos/shared-utils';

export interface CartLine {
  productId: string;
  name: string;
  unitPricePaise: number;
  quantity: number;
  gstRatePercent: number;
  batchNumber?: string | null;
  expiryDate?: string | null;
  mrpPaise?: number | null;
  availableQuantity?: number | undefined;
}

export interface CartState {
  lines: CartLine[];
}

export function createCart(): CartState {
  return { lines: [] };
}

export function addProduct(
  cart: CartState,
  product: {
    id: string;
    name: string;
    sellingPricePaise: number;
    gstRatePercent?: number;
    batchNumber?: string | null;
    expiryDate?: string | null;
    mrpPaise?: number | null;
    availableQuantity?: number | undefined;
  },
): CartState {
  const existing = cart.lines.find((line) => line.productId === product.id);
  if (existing) {
    return {
      lines: cart.lines.map((line) =>
        line.productId === product.id ? { ...line, quantity: line.quantity + 1 } : line,
      ),
    };
  }
  return {
    lines: [
      ...cart.lines,
      {
        productId: product.id,
        name: product.name,
        unitPricePaise: product.sellingPricePaise,
        quantity: 1,
        gstRatePercent: product.gstRatePercent ?? 0,
        batchNumber: product.batchNumber ?? null,
        expiryDate: product.expiryDate ?? null,
        mrpPaise: product.mrpPaise ?? null,
        availableQuantity: product.availableQuantity,
      },
    ],
  };
}

export function updateQuantity(cart: CartState, productId: string, quantity: number): CartState {
  if (quantity <= 0) {
    return { lines: cart.lines.filter((line) => line.productId !== productId) };
  }
  return {
    lines: cart.lines.map((line) => (line.productId === productId ? { ...line, quantity } : line)),
  };
}

export function clearCart(): CartState {
  return createCart();
}

export function lineTotalPaise(line: CartLine): number {
  return line.unitPricePaise * line.quantity;
}

export function lineGst(line: CartLine) {
  return splitGst(lineTotalPaise(line), line.gstRatePercent);
}

export function lineMrpTotalPaise(line: CartLine): number {
  return (line.mrpPaise ?? line.unitPricePaise) * line.quantity;
}

export function cartTotalPaise(cart: CartState): number {
  return cart.lines.reduce((sum, line) => sum + lineTotalPaise(line), 0);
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
  return cart.lines.find((line) => line.productId === productId)?.quantity ?? 0;
}

export function sellableQuantity(availableQuantity: number | undefined): number {
  return Math.max(0, availableQuantity ?? 0);
}

export function canAddUnit(cart: CartState, productId: string, availableQuantity: number | undefined): boolean {
  return quantityInCart(cart, productId) < sellableQuantity(availableQuantity);
}
