import { describe, expect, it } from 'vitest';
import { fillTemplate, isWaPhone, waLink } from './whatsapp-link.js';

describe('fillTemplate', () => {
  it('replaces known placeholders and keeps unknown ones', () => {
    expect(fillTemplate('Hi {name}, {shop} {unknown}', { name: 'Asha', shop: 'SRP' })).toBe(
      'Hi Asha, SRP {unknown}',
    );
  });
});

describe('waLink', () => {
  it('strips the plus and encodes the text', () => {
    expect(waLink('+919876543210', 'Hello Asha & co')).toBe(
      'https://wa.me/919876543210?text=Hello%20Asha%20%26%20co',
    );
  });

  it('rejects numbers that are not international E.164', () => {
    expect(() => waLink('9876543210', 'x')).toThrow();
    expect(() => waLink('+0123456789', 'x')).toThrow();
    expect(() => waLink('+91 98765 43210', 'x')).toThrow();
    expect(() => waLink('+12345', 'x')).toThrow();
    expect(() => waLink('', 'x')).toThrow();
  });

  it('reports validity without throwing', () => {
    expect(isWaPhone('+919876543210')).toBe(true);
    expect(isWaPhone('98765')).toBe(false);
  });
});
