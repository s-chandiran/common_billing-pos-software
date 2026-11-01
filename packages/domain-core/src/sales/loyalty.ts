/**
 * Loyalty-point arithmetic (docs/domain/customer-loyalty.md). Pure and integer-only: money is
 * paise and points are whole numbers, so nothing here can drift the way a float rate would.
 */

/** Rupee value, in paise, of redeeming `points` at `pointValuePaise` per point. */
export function loyaltyDiscountFor(points: number, pointValuePaise: number): number {
  return points * pointValuePaise;
}

/** Points earned on a bill: `pointsPer100` for every Rs 100 (10 000 paise) of `netPaise`,
 *  rounded down. `netPaise` is the sale total after the loyalty discount, as in NodeDR POS. */
export function loyaltyPointsEarned(netPaise: number, pointsPer100: number): number {
  if (netPaise <= 0 || pointsPer100 <= 0) return 0;
  return Math.floor((netPaise * pointsPer100) / 10_000);
}

/**
 * Points to take back when a return undoes part (or all) of a sale that earned `pointsEarned`.
 * A partial return reverses a proportional, rounded-down share; the return that completes the
 * sale (`isFinalReturn`, or a void) reverses whatever remains, so repeated partial returns
 * always sum to exactly the points the sale earned — never more, never a stray point left over.
 */
export function earnedPointsToReverse(input: {
  pointsEarned: number;
  alreadyReversed: number;
  saleTotalPaise: number;
  refundPaise: number;
  isFinalReturn: boolean;
}): number {
  const remaining = Math.max(0, input.pointsEarned - input.alreadyReversed);
  if (input.isFinalReturn) return remaining;
  if (input.saleTotalPaise <= 0) return 0;
  const share = Math.floor((input.pointsEarned * input.refundPaise) / input.saleTotalPaise);
  return Math.min(share, remaining);
}
