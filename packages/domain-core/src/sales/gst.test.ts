import { describe, expect, it } from 'vitest';
import { splitGst } from './gst.js';

describe('splitGst', () => {
  it.each([
    [1000, 5],
    [1000, 12],
    [1000, 18],
    [4137, 12],
    [1, 18],
    [99999, 5],
    [50000, 18],
  ])('lineTotal=%i rate=%i%% sums back exactly', (lineTotalPaise, gstRatePercent) => {
    const split = splitGst(lineTotalPaise, gstRatePercent);
    expect(split.taxableAmountPaise + split.cgstPaise + split.sgstPaise).toBe(lineTotalPaise);
    expect(split.cgstRatePercent).toBe(gstRatePercent / 2);
    expect(split.sgstRatePercent).toBe(gstRatePercent / 2);
  });

  it('handles zero rate with no tax', () => {
    const split = splitGst(1000, 0);
    expect(split).toEqual({
      taxableAmountPaise: 1000,
      cgstRatePercent: 0,
      cgstPaise: 0,
      sgstRatePercent: 0,
      sgstPaise: 0,
    });
  });

  it('splits CGST and SGST evenly when the remainder allows', () => {
    // 1180 @ 18% -> taxable 1000, tax 180 total -> 90/90 exactly
    const split = splitGst(1180, 18);
    expect(split.taxableAmountPaise).toBe(1000);
    expect(split.cgstPaise).toBe(90);
    expect(split.sgstPaise).toBe(90);
  });

  it('absorbs a 1-paise rounding remainder into sgst', () => {
    // Odd paise amount that does not divide evenly across taxable/cgst/sgst
    const split = splitGst(4137, 12);
    expect(split.taxableAmountPaise + split.cgstPaise + split.sgstPaise).toBe(4137);
    // cgst and sgst should be within 1 paise of each other
    expect(Math.abs(split.cgstPaise - split.sgstPaise)).toBeLessThanOrEqual(1);
  });

  it('handles quantity-scaled line totals (qty > 1)', () => {
    const unitPaise = 4750;
    const qty = 7;
    const lineTotalPaise = unitPaise * qty;
    const split = splitGst(lineTotalPaise, 18);
    expect(split.taxableAmountPaise + split.cgstPaise + split.sgstPaise).toBe(lineTotalPaise);
  });
});
