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

/**
 * How many loyalty points the cashier's typed amount actually redeems, and what they are worth.
 * Capped three ways — the customer's balance, what is still due on the bill, and whole points
 * only — so the figure shown always equals what the server will recompute at commit time.
 * Returns zero when the programme is off (`pointValuePaise` 0) or the input is not a whole number.
 */
export function loyaltyRedemption(input: {
  typed: string;
  availablePoints: number;
  pointValuePaise: number;
  remainingPaise: number;
}): { points: number; discountPaise: number } {
  const { typed, availablePoints, pointValuePaise, remainingPaise } = input;
  if (pointValuePaise <= 0 || availablePoints <= 0 || remainingPaise <= 0) {
    return { points: 0, discountPaise: 0 };
  }
  const value = typed.trim();
  if (!/^\d{1,7}$/.test(value)) return { points: 0, discountPaise: 0 };
  const points = Math.min(Number(value), availablePoints, Math.floor(remainingPaise / pointValuePaise));
  return { points, discountPaise: points * pointValuePaise };
}

/** Preview of the points a bill will earn: the server's `floor(net × pointsPer100 / 10 000)`. */
export function loyaltyPointsPreview(netPaise: number, pointsPer100: number): number {
  if (netPaise <= 0 || pointsPer100 <= 0) return 0;
  return Math.floor((netPaise * pointsPer100) / 10_000);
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
