/**
 * Add items to an existing bill: the bill detail modal starts it from any screen; App.tsx
 * listens for the event, switches to POS Checkout and hands the target to PosPage, which
 * charges only the new items and appends them to that same bill (same invoice number).
 * There is no router, so a window event avoids threading a callback through every screen
 * that shows the modal (Dashboard, Sales, Customers, POS).
 */

/** The bill the new items are appended to. */
export interface AddOnParent {
  saleId: string;
  invoiceNumber: string;
  /** The bill's customer; the server requires the append to carry the same one (or none). */
  customerId: string | null;
}

/** What POS pre-fills when an append starts. Customer fields come from the original bill. */
export interface AddOnTarget extends AddOnParent {
  customerName: string;
  customerPhone: string;
  customerAge: string;
  customerAddress: string;
  doctorName: string;
}

export const START_ADD_ON_EVENT = 'pos:start-add-on';

export function requestAddOn(target: AddOnTarget): void {
  window.dispatchEvent(new CustomEvent<AddOnTarget>(START_ADD_ON_EVENT, { detail: target }));
}

/** Validates a stored parked-bill value so a corrupt record never crashes the till. */
export function parseAddOnParent(value: unknown): AddOnParent | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Partial<AddOnParent>;
  return typeof v.saleId === 'string' && typeof v.invoiceNumber === 'string'
    ? {
        saleId: v.saleId,
        invoiceNumber: v.invoiceNumber,
        customerId: typeof v.customerId === 'string' ? v.customerId : null,
      }
    : null;
}
