import { describe, expect, it } from 'vitest';
import { formatRupeeInput, paiseToRupeeInput, rupeeInputToPaise, sanitizeRupeeTyping } from './rupee-input.js';

describe('rupee input', () => {
  it('keeps 82.35 as 8235 paise and shows two decimal places', () => {
    expect(rupeeInputToPaise('82.35')).toBe(8235);
    expect(formatRupeeInput('82.35')).toBe('82.35');
    expect(paiseToRupeeInput(8235)).toBe('82.35');
    expect(formatRupeeInput('82.4')).toBe('82.40');
    expect(paiseToRupeeInput(8240)).toBe('82.40');
  });

  it('blocks a third decimal while typing', () => {
    expect(sanitizeRupeeTyping('82.356')).toBe('82.35');
    expect(sanitizeRupeeTyping('82.35')).toBe('82.35');
  });
});
