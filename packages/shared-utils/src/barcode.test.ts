import { describe, expect, it } from 'vitest';
import { generateEan13, generateSku, isEan13 } from './barcode.js';

describe('generateEan13', () => {
  it('returns a structurally valid internal EAN-13', () => {
    const code = generateEan13([], () => 0.123456789);
    expect(isEan13(code)).toBe(true);
    expect(code.startsWith('20')).toBe(true);
  });

  it('avoids barcodes already in use', () => {
    const first = generateEan13();
    const second = generateEan13([first]);
    expect(second).not.toBe(first);
    expect(isEan13(second)).toBe(true);
  });
});

describe('generateSku', () => {
  it('returns an IMP-prefixed 8-digit SKU', () => {
    const sku = generateSku([], () => 0.123456789);
    expect(sku).toMatch(/^IMP-\d{8}$/);
  });

  it('avoids SKUs already in use', () => {
    const first = generateSku();
    const second = generateSku([first]);
    expect(second).not.toBe(first);
    expect(second).toMatch(/^IMP-\d{8}$/);
  });
});
