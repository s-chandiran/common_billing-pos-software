/**
 * Add-on bills (docs/domain/sale-add-on-bill.md): a new sale for extra items, linked to a
 * completed bill of the same day. The bill detail modal starts one from any screen; App.tsx
 * listens for the event, switches to POS Checkout and hands the target to PosPage.
 * There is no router, so a window event avoids threading a callback through every screen
 * that shows the modal (Dashboard, Sales, Customers, POS).
 */

/** The bill the add-on links to. The server always links to the root bill, so the UI
 *  passes the root too. */
export interface AddOnParent {
  saleId: string;
  invoiceNumber: string;
}

/** What POS pre-fills when an add-on starts. Customer fields come from the original bill. */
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
    ? { saleId: v.saleId, invoiceNumber: v.invoiceNumber }
    : null;
}
