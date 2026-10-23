import { describe, expect, it } from 'vitest';
import { addGstCapped } from './gst.js';

describe('addGstCapped', () => {
  it('caps at MRP when the GST rate is 0% and the ex-GST price is above MRP', () => {
    const result = addGstCapped(700, 0, 600);
    expect(result.chargedPaise).toBe(600);
    expect(result.taxableAmountPaise).toBe(600);
    expect(result.cgstPaise).toBe(0);
    expect(result.sgstPaise).toBe(0);
    expect(result.cappedAtMrp).toBe(true);
  });

  it('leaves a 0% price unchanged when it is at or under MRP', () => {
    expect(addGstCapped(500, 0, 600)).toMatchObject({
      chargedPaise: 500,
      cappedAtMrp: false,
    });
  });

  it('does not cap a 0% price when MRP is missing or zero', () => {
    expect(addGstCapped(700, 0, null).chargedPaise).toBe(700);
    expect(addGstCapped(700, 0, 0).chargedPaise).toBe(700);
    expect(addGstCapped(700, 0).cappedAtMrp).toBe(false);
  });
});
