import { describe, expect, it } from 'vitest';
import { resolveLineGst } from './purchase-gst.js';

describe('resolveLineGst', () => {
  it('prefers IGST when present', () => {
    expect(resolveLineGst({ igstPercent: '12', cgstPercent: '6', sgstPercent: '6' })).toEqual({
      type: 'IGST',
      igstPercent: 12,
    });
  });

  it('uses CGST + SGST when IGST is blank', () => {
    expect(resolveLineGst({ cgstPercent: '2.5', sgstPercent: '2.5' })).toEqual({
      type: 'CGST_SGST',
      cgstPercent: 2.5,
      sgstPercent: 2.5,
    });
  });

  it('splits a single GST rate in half as in-state', () => {
    expect(resolveLineGst({ gstPercent: '5%' })).toEqual({
      type: 'GST_ONLY',
      totalPercent: 5,
      cgstPercent: 2.5,
      sgstPercent: 2.5,
    });
  });

  it('builds the rate from tax amounts when no rate is present', () => {
    expect(resolveLineGst({ igstAmount: '60', taxableAmount: 500 })).toEqual({ type: 'IGST', igstPercent: 12 });
    expect(resolveLineGst({ cgstAmount: '12.5', sgstAmount: '12.5', taxableAmount: 500 })).toEqual({
      type: 'CGST_SGST',
      cgstPercent: 2.5,
      sgstPercent: 2.5,
    });
    expect(resolveLineGst({ gstAmount: '25', taxableAmount: 500 })).toEqual({
      type: 'GST_ONLY',
      totalPercent: 5,
      cgstPercent: 2.5,
      sgstPercent: 2.5,
    });
  });

  it('stays missing when an amount has no taxable base to divide by', () => {
    expect(resolveLineGst({ gstAmount: '25', taxableAmount: 0 })).toEqual({ type: 'MISSING' });
  });

  it('treats an explicit 0 as present and all-blank as missing', () => {
    expect(resolveLineGst({ gstPercent: '0' }).type).toBe('GST_ONLY');
    expect(resolveLineGst({ cgstPercent: '', sgstPercent: ' ' })).toEqual({ type: 'MISSING' });
  });
});
