/** Cashier-facing cash tender helpers. Money stays integer paise — the rupee string typed by the
 *  cashier is parsed digit by digit, never through parseFloat, so 640.50 can't land as 64049. */

const RUPEE_PATTERN = /^\d{1,7}(\.\d{1,2})?$/;

/** Parse a rupee amount typed by the cashier into integer paise.
 *  Returns null for an empty or malformed value — never a partially parsed number. */
export function parseRupeesToPaise(input: string): number | null {
  const value = input.trim();
  if (!RUPEE_PATTERN.test(value)) return null;

  const [rupees, fraction = ''] = value.split('.');
  const paiseDigits = fraction.padEnd(2, '0');
  return Number(rupees) * 100 + Number(paiseDigits);
}

export type CashStatus =
  | { kind: 'empty' }
  | { kind: 'short'; shortPaise: number }
  | { kind: 'ok'; changePaise: number };

/** Compare cash tendered against the bill total. Integer arithmetic only. */
export function cashStatus(totalPaise: number, receivedPaise: number | null): CashStatus {
  if (receivedPaise === null) return { kind: 'empty' };
  if (receivedPaise < totalPaise) return { kind: 'short', shortPaise: totalPaise - receivedPaise };
  return { kind: 'ok', changePaise: receivedPaise - totalPaise };
}
