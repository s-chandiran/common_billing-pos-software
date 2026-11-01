import { describe, expect, it } from 'vitest';
import { earnedPointsToReverse, loyaltyDiscountFor, loyaltyPointsEarned } from './loyalty.js';

describe('loyalty arithmetic', () => {
  it('values redeemed points in paise', () => {
    expect(loyaltyDiscountFor(50, 100)).toBe(5000);
    expect(loyaltyDiscountFor(0, 100)).toBe(0);
  });

  it('earns per Rs 100 of the net total, rounded down', () => {
    expect(loyaltyPointsEarned(10_800, 1)).toBe(1);
    expect(loyaltyPointsEarned(25_000, 2)).toBe(5);
    expect(loyaltyPointsEarned(9_999, 1)).toBe(0);
  });

  it('earns nothing when disabled or the net total is zero', () => {
    expect(loyaltyPointsEarned(50_000, 0)).toBe(0);
    expect(loyaltyPointsEarned(0, 5)).toBe(0);
  });

  it('reverses a proportional share on a partial return', () => {
    expect(
      earnedPointsToReverse({
        pointsEarned: 10,
        alreadyReversed: 0,
        saleTotalPaise: 100_000,
        refundPaise: 25_000,
        isFinalReturn: false,
      }),
    ).toBe(2);
  });

  it('reverses exactly the remainder on the final return, so shares sum to what was earned', () => {
    const first = earnedPointsToReverse({
      pointsEarned: 10,
      alreadyReversed: 0,
      saleTotalPaise: 100_000,
      refundPaise: 33_333,
      isFinalReturn: false,
    });
    const last = earnedPointsToReverse({
      pointsEarned: 10,
      alreadyReversed: first,
      saleTotalPaise: 100_000,
      refundPaise: 66_667,
      isFinalReturn: true,
    });
    expect(first + last).toBe(10);
  });

  it('never reverses more than is left', () => {
    expect(
      earnedPointsToReverse({
        pointsEarned: 4,
        alreadyReversed: 4,
        saleTotalPaise: 100_000,
        refundPaise: 50_000,
        isFinalReturn: false,
      }),
    ).toBe(0);
  });
});
