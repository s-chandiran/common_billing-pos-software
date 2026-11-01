import { describe, expect, it } from 'vitest';
import { detectInvoiceFormat } from './detect-invoice-format.js';
import { parseCsvInvoice } from './csv-invoice-parser.js';
import { parseXlsxInvoice } from './xlsx-invoice-parser.js';
import { normalizeDate, parseTabularInvoice } from './tabular-invoice-parser.js';
import { buildSampleCsv, buildSamplePdf, buildSampleXlsx } from './invoice-samples.js';
import { extractPdfText } from '../pdf/extract-pdf-text.js';
import { PurchaseInvoicePdfParser } from '../pdf/pdf-to-text-parser.js';

const HEADER =
  'Supplier Name,Bill No,Bill Date,Medicine Name,HSN Code,Batch No,Expiry Date,Quantity,MRP,Purchase Rate,CGST %,SGST %';

function csv(...rows: string[]): Buffer {
  return Buffer.from([HEADER, ...rows].join('\n'), 'utf8');
}

describe('normalizeDate', () => {
  it('reads Indian day-first dates and ISO dates', () => {
    expect(normalizeDate('05/04/2026', false)).toBe('2026-04-05');
    expect(normalizeDate('15-10-2025', false)).toBe('2025-10-15');
    expect(normalizeDate('2025-10-15', false)).toBe('2025-10-15');
  });

  it('treats a month-year expiry as the last day of the month, only when allowed', () => {
    expect(normalizeDate('08/27', true)).toBe('2027-08-31');
    expect(normalizeDate('02/2028', true)).toBe('2028-02-29');
    expect(normalizeDate('Aug-27', true)).toBe('2027-08-31');
    expect(normalizeDate('08/27', false)).toBe('');
  });

  it('converts Excel serial dates and rejects impossible dates', () => {
    expect(normalizeDate(45945, false)).toBe('2025-10-15');
    expect(normalizeDate('31/02/2026', false)).toBe('');
    expect(normalizeDate('not a date', true)).toBe('');
  });
});

describe('detectInvoiceFormat', () => {
  it('goes by content, not by name', () => {
    expect(detectInvoiceFormat(Buffer.from('%PDF-1.4 ...'))).toBe('pdf');
    expect(detectInvoiceFormat(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]))).toBe('xlsx');
    expect(detectInvoiceFormat(csv('A,B,1,PARA,3004,B1,08/27,1,10,5,6,6'))).toBe('csv');
  });

  it('rejects empty, legacy .xls and binary files', () => {
    expect(() => detectInvoiceFormat(Buffer.alloc(0))).toThrow(/empty/);
    expect(() => detectInvoiceFormat(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0x00]))).toThrow(/\.xls/);
    expect(() => detectInvoiceFormat(Buffer.from([0x89, 0x50, 0x00, 0x01]))).toThrow(/Unsupported/);
  });
});

describe('parseCsvInvoice', () => {
  it('parses a complete row with no review flags', () => {
    const parsed = parseCsvInvoice(
      csv('Acme Pharma,AC/1,15-10-2025,PARACETAMOL 500MG,30049099,B1,08/27,20,32.50,22,6,6'),
    );
    expect(parsed.supplierName).toBe('Acme Pharma');
    expect(parsed.billNo).toBe('AC/1');
    expect(parsed.billDate).toBe('2025-10-15');
    const [item] = parsed.items;
    expect(item).toMatchObject({
      sNo: 1,
      expDate: '2027-08-31',
      mrpPaise: 3250,
      purchaseCostPaise: 2200,
      quantity: 20,
      amountPaise: 44000,
      cgstPaise: 2640,
      sgstPaise: 2640,
      totalPaise: 49280,
      parseStatus: 'OK',
    });
  });

  it('keeps a comma inside a quoted medicine name', () => {
    const parsed = parseCsvInvoice(csv('Acme,AC/1,15-10-2025,"COUGH SYRUP, 100ML",30049099,B1,08/27,2,50,30,6,6'));
    expect(parsed.items[0]!.productName).toBe('COUGH SYRUP, 100ML');
  });

  it('accepts semicolon delimiters and a UTF-8 BOM', () => {
    const text = `﻿${HEADER.replace(/,/g, ';')}\nAcme;AC/1;15-10-2025;PARA;30049099;B1;08/27;1;10;5;6;6`;
    const parsed = parseCsvInvoice(Buffer.from(text, 'utf8'));
    expect(parsed.items[0]!.parseStatus).toBe('OK');
  });

  it('leaves missing supplier columns blank and warns, without failing', () => {
    const text = 'Medicine Name,HSN Code,Batch No,Expiry Date,Quantity,MRP,Purchase Rate,CGST %,SGST %\nPARA,3004,B1,08/27,1,10,5,6,6';
    const parsed = parseCsvInvoice(Buffer.from(text, 'utf8'));
    expect(parsed.supplierName).toBe('');
    expect(parsed.billNo).toBe('');
    expect(parsed.validationWarnings.join(' ')).toMatch(/Supplier name is not in the file/);
    expect(parsed.items[0]!.parseStatus).toBe('OK');
  });

  it('sends a blank GST cell to review but accepts an explicit 0', () => {
    const blankGst = parseCsvInvoice(csv('Acme,AC/1,15-10-2025,PARA,30049099,B1,08/27,1,10,5,,'));
    expect(blankGst.items[0]!.parseStatus).toBe('REVIEW_REQUIRED');
    const zeroGst = parseCsvInvoice(csv('Acme,AC/1,15-10-2025,PARA,30049099,B1,08/27,1,10,5,0,0'));
    expect(zeroGst.items[0]!.parseStatus).toBe('OK');
  });

  it('flags a blank HSN, an unreadable expiry and a fractional quantity for review', () => {
    const parsed = parseCsvInvoice(
      csv(
        'Acme,AC/1,15-10-2025,A,,B1,08/27,1,10,5,6,6',
        'Acme,AC/1,15-10-2025,B,3004,B1,someday,1,10,5,6,6',
        'Acme,AC/1,15-10-2025,C,3004,B1,08/27,1.5,10,5,6,6',
      ),
    );
    expect(parsed.items.map((item) => item.parseStatus)).toEqual([
      'REVIEW_REQUIRED',
      'REVIEW_REQUIRED',
      'REVIEW_REQUIRED',
    ]);
    expect(parsed.items[1]!.expDate).toBe('');
  });

  it('rejects a file with no recognisable header or no data rows', () => {
    expect(() => parseCsvInvoice(Buffer.from('foo,bar\n1,2', 'utf8'))).toThrow(/column headings/);
    expect(() => parseCsvInvoice(Buffer.from(`${HEADER}\n`, 'utf8'))).toThrow(/No medicine rows/);
  });
});

describe('parseTabularInvoice', () => {
  it('rejects more than 500 rows', () => {
    const grid: string[][] = [['Medicine Name', 'Batch No']];
    for (let i = 0; i < 501; i++) grid.push([`MED ${i}`, 'B1']);
    expect(() => parseTabularInvoice(grid)).toThrow(/at most 500/);
  });

  it('splits a single GST % column evenly into CGST and SGST', () => {
    const parsed = parseTabularInvoice([
      ['Medicine Name', 'HSN', 'Batch', 'Expiry', 'Qty', 'MRP', 'Rate', 'GST %'],
      ['PARA', '3004', 'B1', '08/27', 1, 10, 5, 12],
    ]);
    expect(parsed.items[0]).toMatchObject({ cgstPercent: 6, sgstPercent: 6, igstPercent: 0, parseStatus: 'OK' });
  });
});

describe('sample files', () => {
  it('the CSV sample parses with every required field present', () => {
    const parsed = parseCsvInvoice(buildSampleCsv());
    expect(parsed.items).toHaveLength(3);
    expect(parsed.items.every((item) => item.parseStatus === 'OK')).toBe(true);
    expect(parsed.supplierName).not.toBe('');
    expect(parsed.billNo).not.toBe('');
    expect(parsed.billDate).toBe('2025-10-15');
  });

  it('the Excel sample parses to the same invoice as the CSV sample', async () => {
    const fromXlsx = await parseXlsxInvoice(await buildSampleXlsx());
    const fromCsv = parseCsvInvoice(buildSampleCsv());
    expect(fromXlsx.items).toEqual(fromCsv.items);
    expect(fromXlsx.billNo).toBe(fromCsv.billNo);
  });

  it('the PDF sample is read by the PDF parser (all three lines OK)', async () => {
    const parsed = PurchaseInvoicePdfParser.parse(await extractPdfText(await buildSamplePdf()));
    expect(parsed.items).toHaveLength(3);
    expect(parsed.items.every((item) => item.parseStatus === 'OK')).toBe(true);
    expect(parsed.billNo).toBe('SPD/25-26/001');
  });

  it('rejects a ZIP that is not a workbook', async () => {
    await expect(parseXlsxInvoice(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]))).rejects.toThrow(
      /not a valid Excel/,
    );
  });
});
