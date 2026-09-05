import type { Paise } from '@retail-pos/shared-types';

const PAISA_PER_RUPEE = 100;

/**
 * Convert rupees (decimal) to integer paise.
 * Rule 1: Never store or calculate money as JS float — always convert to paise first.
 */
export function toPaise(rupees: number): Paise {
  if (!Number.isFinite(rupees)) {
    throw new Error('Invalid rupee amount');
  }
  return Math.round(rupees * PAISA_PER_RUPEE);
}

/** Assert value is integer paise — use at API boundaries. */
export function validatePaise(paise: number): asserts paise is Paise {
  if (!Number.isInteger(paise) || paise < 0) {
    throw new Error('Paise must be a non-negative integer');
  }
}

export function addPaise(a: Paise, b: Paise): Paise {
  validatePaise(a);
  validatePaise(b);
  return a + b;
}

export function subtractPaise(a: Paise, b: Paise): Paise {
  validatePaise(a);
  validatePaise(b);
  const result = a - b;
  if (result < 0) {
    throw new Error('Paise subtraction would result in negative amount');
  }
  return result;
}

export function multiplyPaise(unitPaise: Paise, quantity: number): Paise {
  validatePaise(unitPaise);
  if (!Number.isInteger(quantity) || quantity < 0) {
    throw new Error('Quantity must be a non-negative integer');
  }
  return unitPaise * quantity;
}

/** Format integer paise for display (₹125.50). */
export function formatPaise(paise: Paise, currencySymbol = '₹'): string {
  validatePaise(paise);
  const rupees = Math.floor(paise / PAISA_PER_RUPEE);
  const remainingPaisa = paise % PAISA_PER_RUPEE;
  return `${currencySymbol}${rupees}.${remainingPaisa.toString().padStart(2, '0')}`;
}

/** Generate invoice number: INV-2026-000001 */
export function formatInvoiceNumber(prefix: string, year: number, sequence: number): string {
  return `${prefix}-${year}-${sequence.toString().padStart(6, '0')}`;
}
