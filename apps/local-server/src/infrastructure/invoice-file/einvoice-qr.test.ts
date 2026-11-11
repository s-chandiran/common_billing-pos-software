import { describe, expect, it } from 'vitest';
import { compareQrWithParsed, eInvoiceDateToIso, parseEInvoiceQr } from './einvoice-qr.js';

const SELLER = '34CYXPM9780J2Z9';
const BUYER = '33ABCDE1234F1Z5';

function b64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function token(data: unknown, nested: 'string' | 'object' = 'string'): string {
  const inner = nested === 'string' ? JSON.stringify(data) : data;
  const payload = JSON.stringify({ data: inner, iss: 'NIC' });
  return `${b64url('{"alg":"RS256"}')}.${b64url(payload)}.signature`;
}

const SAMPLE = {
  SellerGstin: SELLER,
  BuyerGstin: BUYER,
  DocNo: 'CP/26-27/179',
  DocTyp: 'INV',
  DocDt: '15/08/2026',
  TotInvVal: 41760.37,
  ItemCnt: 119,
  MainHsnCode: '30049099',
  Irn: 'abc123',
};

describe('parseEInvoiceQr', () => {
  it('reads a signed token with the invoice as a JSON string', () => {
    expect(parseEInvoiceQr(token(SAMPLE))).toEqual({
      sellerGstin: SELLER,
      buyerGstin: BUYER,
      billNo: 'CP/26-27/179',
      billDate: '2026-08-15',
      totalPaise: 4176037,
      itemCount: 119,
      irn: 'abc123',
    });
  });

  it('reads a token with the invoice as an object, and plain JSON', () => {
    expect(parseEInvoiceQr(token(SAMPLE, 'object'))?.billNo).toBe('CP/26-27/179');
    expect(parseEInvoiceQr(JSON.stringify(SAMPLE))?.totalPaise).toBe(4176037);
  });

  it('returns null for garbage, truncated tokens, UPI links and missing keys', () => {
    expect(parseEInvoiceQr(null)).toBeNull();
    expect(parseEInvoiceQr('')).toBeNull();
    expect(parseEInvoiceQr('hello')).toBeNull();
    expect(parseEInvoiceQr('upi://pay?pa=shop@upi&pn=Shop')).toBeNull();
    expect(parseEInvoiceQr('aaa.bbb')).toBeNull();
    expect(parseEInvoiceQr('aaa.!!!.ccc')).toBeNull();
    expect(parseEInvoiceQr(token({ DocNo: 'X1' }))).toBeNull();
    expect(parseEInvoiceQr(token({ ...SAMPLE, SellerGstin: 'not-a-gstin' }))).toBeNull();
    expect(parseEInvoiceQr('x'.repeat(5000))).toBeNull();
  });

  it('keeps going when optional fields are bad', () => {
    const qr = parseEInvoiceQr(token({ ...SAMPLE, DocDt: '31/02/2026', TotInvVal: 'abc', ItemCnt: -1 }));
    expect(qr).toMatchObject({ billDate: '', totalPaise: 0, itemCount: 0 });
  });
});

describe('eInvoiceDateToIso', () => {
  it('converts dd/mm/yyyy and rejects impossible dates', () => {
    expect(eInvoiceDateToIso('05/01/2027')).toBe('2027-01-05');
    expect(eInvoiceDateToIso('31/02/2026')).toBe('');
    expect(eInvoiceDateToIso('2026-08-15')).toBe('');
  });
});

describe('compareQrWithParsed', () => {
  const qr = parseEInvoiceQr(token(SAMPLE))!;
  const blank = { billNo: '', billDate: '', supplierGst: '', buyerGst: '', grandTotalPaise: 0, itemCount: 0 };

  it('fills only blanks', () => {
    const result = compareQrWithParsed(qr, blank, BUYER);
    expect(result.fill).toEqual({
      billNo: 'CP/26-27/179',
      billDate: '2026-08-15',
      supplierGst: SELLER,
      buyerGst: BUYER,
      grandTotalPaise: 4176037,
    });
    expect(result.warnings).toEqual([]);
  });

  it('never overwrites parsed values and warns on every difference', () => {
    const result = compareQrWithParsed(
      qr,
      {
        billNo: 'OTHER/1',
        billDate: '2026-08-16',
        supplierGst: '33AAAAA0000A1Z5',
        buyerGst: BUYER,
        grandTotalPaise: 100,
        itemCount: 3,
      },
      '27AAAAA0000A1Z5',
    );
    expect(result.fill).toEqual({});
    expect(result.warnings).toHaveLength(6);
  });

  it('is silent when everything agrees', () => {
    const result = compareQrWithParsed(
      qr,
      {
        billNo: 'cp/26-27/179',
        billDate: '2026-08-15',
        supplierGst: SELLER,
        buyerGst: BUYER,
        grandTotalPaise: 4176037,
        itemCount: 119,
      },
      BUYER,
    );
    expect(result).toEqual({ fill: {}, warnings: [] });
  });
});

describe('untrusted text is capped', () => {
  it('truncates a huge bill number instead of carrying it into the header', () => {
    const qr = parseEInvoiceQr(token({ ...SAMPLE, DocNo: 'A'.repeat(300) }));
    expect(qr?.billNo).toHaveLength(64);
  });
});
