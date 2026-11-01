import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extractPdfText } from './extract-pdf-text.js';
import { PurchaseInvoicePdfParser } from './pdf-to-text-parser.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const INVOICE_JSON = join(__dirname, '../../../scripts/data/invoice-CP-26-27-179.json');
const REAL_INVOICE_PDF = join(
  __dirname,
  '../../../data/purchase-invoices/1788281581245_89490581_1788160149_invoice_file_96951.pdf',
);

interface InvoiceFixtureLine {
  name: string;
  batchNumber: string;
  expiryDate: string;
  mrp: number;
  saleRate: number;
  quantity: number;
}

function isoToDdMmYyyy(iso: string): string {
  const [year, month, day] = iso.split('-');
  return `${day}-${month}-${year}`;
}

function money(value: number): string {
  return value.toFixed(2);
}

function wrapName(name: string): string {
  if (name.length < 48) return name;
  const words = name.split(' ');
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > 42 && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines.join('\n');
}

function gstAmounts(amount: number, zeroGst: boolean): { cgstPct: number; cgst: number; sgstPct: number; sgst: number; total: number } {
  if (zeroGst) {
    return { cgstPct: 0, cgst: 0, sgstPct: 0, sgst: 0, total: amount };
  }
  const cgst = Math.round(amount * 2.5) / 100;
  const sgst = Math.round(amount * 2.5) / 100;
  return { cgstPct: 2.5, cgst, sgstPct: 2.5, sgst, total: amount + cgst + sgst };
}

function buildCredencePdfText(lines: InvoiceFixtureLine[]): string {
  const rows = lines.map((line, index) => {
    const sNo = index + 1;
    const amount = Math.round(line.saleRate * line.quantity * 100) / 100;
    const zeroGst = /i-pill/i.test(line.name);
    let cgstPct = 2.5;
    let sgstPct = 2.5;
    let cgst = Math.round(amount * 2.5) / 100;
    let sgst = Math.round(amount * 2.5) / 100;
    let total = amount + cgst + sgst;
    let taxable = amount;

    if (sNo === 1) {
      cgst = 4.42;
      sgst = 4.43;
      total = 185.85;
      taxable = 176.99;
    } else if (zeroGst) {
      const g = gstAmounts(amount, true);
      cgstPct = g.cgstPct;
      sgstPct = g.sgstPct;
      cgst = g.cgst;
      sgst = g.sgst;
      total = g.total;
    } else if (sNo === 119) {
      cgst = 3.28;
      sgst = 3.27;
      total = 137.55;
    }

    const numbers = [
      money(line.mrp),
      money(line.saleRate),
      String(line.quantity),
      money(amount),
      money(taxable),
      money(cgstPct),
      money(cgst),
      money(sgstPct),
      money(sgst),
      money(total),
    ].join(' ');

    return `${sNo} 300490 ${wrapName(line.name)} ${line.batchNumber} ${isoToDdMmYyyy(line.expiryDate)} ${numbers}`;
  });

  return [
    'CREDENCE PHARMA PRIVATE LIMITED',
    'GSTIN: 33AABCC1234D1Z5',
    'Invoice No: CP/26-27/179',
    'Bill Date: 15-08-2026',
    'Buyer GSTIN: 33XYZAB1234F1Z8',
    'S No HSN Code Product Name Batch No. Exp. Date MRP (Pack) Sale Rate Quantity Amount Taxable Amount CGST % CGST Amount SGST % SGST Amount Total',
    ...rows,
    'Grand Total: 41,760.37',
  ].join('\n');
}

// Fixtures live in gitignored data/ folders, so CI does not have them; skip rather than fail.
const fixturesAvailable = existsSync(INVOICE_JSON) && existsSync(REAL_INVOICE_PDF);

describe.skipIf(!fixturesAvailable)('PurchaseInvoicePdfParser', () => {
  // describe.skipIf still runs this callback to collect the tests, so the read must not
  // throw when the gitignored fixture is absent (CI).
  const lines = fixturesAvailable
    ? (JSON.parse(readFileSync(INVOICE_JSON, 'utf8')) as InvoiceFixtureLine[])
    : [];
  const text = buildCredencePdfText(lines);
  const parsed = PurchaseInvoicePdfParser.parse(text);

  it('extracts invoice header fields', () => {
    expect(parsed.billNo).toBe('CP/26-27/179');
    expect(parsed.billDate).toBe('2026-08-15');
    expect(parsed.supplierName).toBe('Credence Pharma');
    expect(parsed.supplierGst).toBe('33AABCC1234D1Z5');
    expect(parsed.buyerGst).toBe('33XYZAB1234F1Z8');
    expect(parsed.grandTotalPaise).toBe(4176037);
  });

  it('extracts all 119 items with required fields', () => {
    expect(lines).toHaveLength(119);
    expect(parsed.items).toHaveLength(119);
    const numericBatch = parsed.items.filter((item) => /^\d+$/.test(item.batchNo));
    expect(numericBatch.length).toBeGreaterThan(0);
    expect(numericBatch.every((item) => item.parseStatus === 'REVIEW_REQUIRED')).toBe(true);
    expect(parsed.items.filter((item) => item.parseStatus === 'OK').length).toBe(119 - numericBatch.length);
    for (const item of parsed.items) {
      expect(item.productName.length).toBeGreaterThan(1);
      expect(item.expDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(item.mrpPaise).toBeGreaterThan(0);
      expect(item.saleRatePaise).toBeGreaterThanOrEqual(0);
      expect(item.quantity).toBeGreaterThan(0);
    }
  });

  it('matches known rows from bill CP/26-27/179', () => {
    const item1 = parsed.items[0]!;
    expect(item1.productName).toMatch(/Amlodipine 5 mg \+ Atenolol/i);
    expect(item1.batchNo).toBe('169AM13');
    expect(item1.quantity).toBe(30);
    expect(item1.saleRatePaise).toBe(590);
    expect(item1.totalPaise).toBe(18585);

    const item58 = parsed.items[57]!;
    expect(item58.productName).toMatch(/I-Pill/i);
    expect(item58.cgstPercent).toBe(0);
    expect(item58.sgstPercent).toBe(0);
    expect(item58.totalPaise).toBe(19220);

    const item119 = parsed.items[118]!;
    expect(item119.productName).toMatch(/Voglibose 0\.3 mg/i);
    expect(item119.batchNo).toBe('169DQ06');
    expect(item119.quantity).toBe(20);
    expect(item119.totalPaise).toBe(13755);
  });

  it('does not drop unparseable rows', () => {
    const broken = PurchaseInvoicePdfParser.parse(
      'S No HSN Code Product Name Batch No. Exp. Date MRP (Pack) Sale Rate Quantity Amount Taxable Amount CGST % CGST Amount SGST % SGST Amount Total\n1 300490 Broken row without enough numbers\nGrand Total: 0.00',
    );
    expect(broken.items).toHaveLength(1);
    expect(broken.items[0]?.parseStatus).toBe('REVIEW_REQUIRED');
  });

  it('flags a purely numeric token before expiry as REVIEW_REQUIRED', () => {
    const text = [
      'S No HSN Code Product Name Batch No. Exp. Date MRP (Pack) Sale Rate Quantity Amount Taxable Amount CGST % CGST Amount SGST % SGST Amount Total',
      '1 300490 Paracetamol 500mg 30 30-05-2028 25.00 18.50 10 185.00 185.00 2.50 4.63 2.50 4.63 194.26',
      'Grand Total: 194.26',
    ].join('\n');
    const parsed = PurchaseInvoicePdfParser.parse(text);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.parseStatus).toBe('REVIEW_REQUIRED');
    expect(parsed.items[0]?.batchNo).toBe('30');
    expect(parsed.items[0]?.productName).toMatch(/Paracetamol/i);
    expect(parsed.items[0]?.quantity).toBe(10);
    expect(parsed.items[0]?.saleRatePaise).toBe(1850);
  });

  it('clears a decimal token that was mistaken for a batch number', () => {
    const text = [
      'S No HSN Code Product Name Batch No. Exp. Date MRP (Pack) Sale Rate Quantity Amount Taxable Amount CGST % CGST Amount SGST % SGST Amount Total',
      '1 300490 Paracetamol 500mg 18.50 30-05-2028 25.00 18.50 10 185.00 185.00 2.50 4.63 2.50 4.63 194.26',
      'Grand Total: 194.26',
    ].join('\n');
    const parsed = PurchaseInvoicePdfParser.parse(text);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.parseStatus).toBe('REVIEW_REQUIRED');
    expect(parsed.items[0]?.batchNo).toBe('');
    expect(parsed.items[0]?.quantity).toBe(10);
  });

  it('parses the real Credence Pharma PDF (not a synthetic fixture)', async () => {
    const buffer = readFileSync(REAL_INVOICE_PDF);
    const text = await extractPdfText(buffer);
    const real = PurchaseInvoicePdfParser.parse(text);

    expect(real.billNo).toBe('CP/26-27/179');
    expect(real.billDate).toBe('2026-08-15');
    expect(real.items).toHaveLength(119);

    const item1 = real.items[0]!;
    expect(item1.hsnCode).toBe('30049099');
    expect(item1.productName).toMatch(/Amlodipine 5 mg \+ Atenolol/i);
    expect(item1.batchNo).toBe('169AM13');
    expect(item1.expDate).toBe('2028-05-30');
    expect(item1.quantity).toBe(30);
    expect(item1.saleRatePaise).toBe(590);
    expect(item1.totalPaise).toBe(18585);

    const item119 = real.items[118]!;
    expect(item119.productName).toMatch(/Voglibose 0\.3 mg/i);
    expect(item119.batchNo).toBe('169DQ06');
    expect(item119.quantity).toBe(20);
    expect(item119.totalPaise).toBe(13755);
  });

  it('keeps rows whose HSN is outside 5–9 digits and flags them for review', () => {
    const header =
      'S No HSN Code Product Name Batch No. Exp. Date MRP (Pack) Sale Rate Quantity Amount Taxable Amount CGST % CGST Amount SGST % SGST Amount Total';
    const numbers = '25.00 18.50 10 185.00 185.00 2.50 4.63 2.50 4.63 194.26';
    const text = [
      header,
      `1 3004 Four Digit HSN AB12CD 30-05-2028 ${numbers}`,
      `2 3004909901 Ten Digit HSN XY99ZZ 30-05-2028 ${numbers}`,
      'Grand Total: 388.52',
    ].join('\n');
    const parsed = PurchaseInvoicePdfParser.parse(text);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.items.map((item) => item.parseStatus)).toEqual(['REVIEW_REQUIRED', 'REVIEW_REQUIRED']);
    expect(parsed.items[0]?.hsnCode).toBe('3004');
    expect(parsed.items[0]?.productName).toMatch(/Four Digit HSN/i);
    expect(parsed.items[1]?.hsnCode).toBe('3004909901');
    expect(parsed.items[1]?.productName).toMatch(/Ten Digit HSN/i);
  });

  it('reads a Bill No that is not a Credence number, and an IGST line', () => {
    const text = [
      'GENERIC AADHAAR',
      'Bill No: GAR/26-27/4527',
      'DATE 13-Oct-2026',
      'Bill To:',
      'Buyer GSTIN: 34BBVPT2438L1ZW',
      'S No HSN Code Product Name Batch No. Exp. Date MRP (Pack) Rate Quantity Amount Taxable Amount IGST % IGST Amount Total',
      '1 30049099 Ambroxol Hydrochloride UBL26278 30-05-2028 62.80 12.38 10 123.80 123.80 5.00 6.19 129.99',
    ].join('\n');
    const parsed = PurchaseInvoicePdfParser.parse(text);
    expect(parsed.billNo).toBe('GAR/26-27/4527');
    expect(parsed.billDate).toBe('2026-10-13');
    expect(parsed.supplierName).toBe('GENERIC AADHAAR');
    expect(parsed.buyerGst).toBe('34BBVPT2438L1ZW');
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]?.batchNo).toBe('UBL26278');
    expect(parsed.items[0]?.quantity).toBe(10);
    expect(parsed.items[0]?.igstPercent).toBe(5);
    expect(parsed.items[0]?.igstPaise).toBe(619);
    expect(parsed.items[0]?.cgstPaise).toBe(0);
    expect(parsed.items[0]?.totalPaise).toBe(12999);
  });
});
