import type { CartLine } from './cart.js';
import { parseAddOnParent, type AddOnParent } from './add-on-bill.js';
import { parseReorderSource, type ReorderSource } from './reorder.js';

/** A checkout suspended by the cashier. Parking never creates a sale and never touches stock —
 *  this is only the POS screen's own state, saved so another customer can be served meanwhile. */
export interface ParkedBill {
  id: string;
  /** Display identifier only (`Parked #101`). Per-user sequential, not globally unique —
   *  `id` is the identity used for resume/delete. */
  number: number;
  parkedAt: string;
  lines: CartLine[];
  paymentMethod: 'CASH' | 'CARD' | 'UPI';
  doctorName: string;
  customerName: string;
  customerPhone: string;
  /** Raw Age box. Empty when the cashier left it blank. */
  customerAge: string;
  /** Raw Address box. Empty when the cashier left it blank. */
  customerAddress: string;
  /** Bill-level discount, in paise — see distributeBillDiscount() in cart.ts. */
  billDiscountPaise: number;
  remark: string;
  /** Set when the parked bill is an add-on to an earlier bill; restored on resume so the
   *  link is not lost. docs/domain/sale-add-on-bill.md. */
  addOnParent: AddOnParent | null;
  /** Set when the parked bill is a reorder of an earlier bill; restored on resume so the audit
   *  link is still sent at Charge. docs/domain/sale-reorder.md. Absent on older records. */
  reorderSource: ReorderSource | null;
}

const FIRST_NUMBER = 101;

function storageKey(userId: string): string {
  return `pos.parkedBills.${userId}`;
}

function isParkedBill(value: unknown): value is ParkedBill {
  if (typeof value !== 'object' || value === null) return false;
  const bill = value as Partial<ParkedBill>;
  return (
    typeof bill.id === 'string' &&
    typeof bill.number === 'number' &&
    typeof bill.parkedAt === 'string' &&
    Array.isArray(bill.lines) &&
    (bill.paymentMethod === 'CASH' || bill.paymentMethod === 'CARD' || bill.paymentMethod === 'UPI')
  );
}

/** Normalise a stored bill so a partially-written record can't crash the screen. */
function hydrate(bill: ParkedBill): ParkedBill {
  return {
    ...bill,
    doctorName: typeof bill.doctorName === 'string' ? bill.doctorName : '',
    customerName: typeof bill.customerName === 'string' ? bill.customerName : '',
    customerPhone: typeof bill.customerPhone === 'string' ? bill.customerPhone : '',
    customerAge: typeof bill.customerAge === 'string' ? bill.customerAge : '',
    customerAddress: typeof bill.customerAddress === 'string' ? bill.customerAddress : '',
    billDiscountPaise: typeof bill.billDiscountPaise === 'number' ? bill.billDiscountPaise : 0,
    remark: typeof bill.remark === 'string' ? bill.remark : '',
    addOnParent: parseAddOnParent(bill.addOnParent),
    reorderSource: parseReorderSource(bill.reorderSource),
  };
}

/** Read the parked bills for a user. Corrupt, foreign or unavailable storage yields an empty
 *  list — a bad record must never stop the cashier from billing. */
export function loadParkedBills(userId: string): ParkedBill[] {
  try {
    const raw = sessionStorage.getItem(storageKey(userId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isParkedBill).map(hydrate);
  } catch {
    return [];
  }
}

/** Persist the given list. Always called with the list the caller just computed, never with a
 *  value read back out of React state. */
export function saveParkedBills(userId: string, bills: ParkedBill[]): void {
  try {
    sessionStorage.setItem(storageKey(userId), JSON.stringify(bills));
  } catch {
    // Storage full or blocked (private mode): the in-memory list still works for this session.
  }
}

/** Next display number for a user's list. Display only — reusing a number after a delete is fine. */
export function nextParkedNumber(bills: ParkedBill[]): number {
  return bills.reduce((max, bill) => Math.max(max, bill.number), FIRST_NUMBER - 1) + 1;
}

export function addParked(bills: ParkedBill[], bill: ParkedBill): ParkedBill[] {
  return [...bills, bill];
}

export function removeParked(bills: ParkedBill[], id: string): ParkedBill[] {
  return bills.filter((bill) => bill.id !== id);
}

export function findParked(bills: ParkedBill[], id: string): ParkedBill | undefined {
  return bills.find((bill) => bill.id === id);
}
