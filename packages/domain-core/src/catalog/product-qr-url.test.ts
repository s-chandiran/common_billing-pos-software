import { describe, expect, it } from 'vitest';
import { compactProductQrCode, parseProductQrUrl } from './product-qr-url.js';

describe('parseProductQrUrl', () => {
  it('extracts the id from a label URL with a token', () => {
    expect(parseProductQrUrl('https://pos.example.com/v1/products/qr-view/prod-1?token=abc.def')).toBe('prod-1');
  });

  it('ignores origin and port', () => {
    expect(parseProductQrUrl('http://192.168.1.14:3080/v1/products/qr-view/p9')).toBe('p9');
  });

  it('returns null for plain barcodes and other URLs', () => {
    expect(parseProductQrUrl('8901234567890')).toBeNull();
    expect(parseProductQrUrl('https://example.com/other/qr-view/p1')).toBeNull();
    expect(parseProductQrUrl('https://example.com/v1/products/qr-view/p1/extra')).toBeNull();
    expect(parseProductQrUrl('javascript:alert(1)')).toBeNull();
  });
});

describe('compact form', () => {
  it('parses the bare path and ignores a query string', () => {
    expect(parseProductQrUrl('/v1/products/qr-view/p1')).toBe('p1');
    expect(parseProductQrUrl('/v1/products/qr-view/p1?token=abc')).toBe('p1');
    expect(parseProductQrUrl('/v1/other/p1')).toBeNull();
  });

  it('drops the origin and the long token, and leaves other codes alone', () => {
    const long = 'https://pos.example.com/v1/products/qr-view/prod-1?token=' + 'x'.repeat(300);
    expect(compactProductQrCode(long)).toBe('/v1/products/qr-view/prod-1');
    expect(compactProductQrCode('/v1/products/qr-view/prod-1')).toBe('/v1/products/qr-view/prod-1');
    expect(compactProductQrCode('8901234567890')).toBe('8901234567890');
  });
});
