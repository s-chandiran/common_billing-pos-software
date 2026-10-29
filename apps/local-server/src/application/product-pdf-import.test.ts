import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseProductInvoiceText, parseProductPdf } from './product-pdf-import.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const INVOICE_JSON = join(__dirname, '../../scripts/data/invoice-CP-26-27-179.json');

interface InvoiceFixtureLine {
  name: string;
  batchNumber: string;
  expiryDate: string;
  mrp: number;
  saleRate: number;
  quantity: number;
}

function buildCredencePdfText(lines: InvoiceFixtureLine[]): string {
  const rows = lines.map((line, index) => {
    const sNo = index + 1;
    const amount = Math.round(line.saleRate * line.quantity * 100) / 100;
    const cgst = Math.round(amount * 2.5) / 100;
    const sgst = cgst;
    const total = amount + cgst + sgst;
    const numbers = [
      line.mrp.toFixed(2),
      line.saleRate.toFixed(2),
      String(line.quantity),
      amount.toFixed(2),
      amount.toFixed(2),
      '2.50',
      cgst.toFixed(2),
      '2.50',
      sgst.toFixed(2),
      total.toFixed(2),
    ].join(' ');
    return `${sNo} 300490 ${line.name} ${line.batchNumber} ${line.expiryDate.split('-').reverse().join('-')} ${numbers}`;
  });

  return [
    'CREDENCE PHARMA PRIVATE LIMITED',
    'Invoice No: CP/26-27/179',
    'Bill Date: 15-08-2026',
    'S No HSN Code Product Name Batch No. Exp. Date MRP (Pack) Sale Rate Quantity Amount Taxable Amount CGST % CGST Amount SGST % SGST Amount Total',
    ...rows.slice(0, 3),
    'Grand Total: 1000.00',
  ].join('\n');
}

// Fixture lives in gitignored data/ folders, so CI does not have it; skip rather than fail.
const fixtureAvailable = existsSync(INVOICE_JSON);

describe.skipIf(!fixtureAvailable)('parseProductPdf', () => {
  it('parses Credence invoice text into import lines', () => {
    const fixture = JSON.parse(readFileSync(INVOICE_JSON, 'utf8')) as InvoiceFixtureLine[];
    const text = buildCredencePdfText(fixture);

    const result = parseProductInvoiceText(text);
    expect(result.lines.length).toBeGreaterThan(0);
    expect(result.lines[0]).toMatchObject({
      name: expect.any(String),
      batchNumber: expect.any(String),
      expiryDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      quantity: expect.any(Number),
    });
  });

  it('rejects empty buffers', async () => {
    await expect(parseProductPdf(Buffer.alloc(0))).rejects.toThrow(/empty/i);
  });
});
