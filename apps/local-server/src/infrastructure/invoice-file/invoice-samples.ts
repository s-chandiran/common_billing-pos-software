import ExcelJS from 'exceljs';
import PdfPrinter from 'pdfmake';
import { INVOICE_FONT, invoiceFonts } from '../pdf/pdf-fonts.js';
import { SAMPLE_INVOICE, sampleGrid } from './invoice-columns.js';

export type SampleFormat = 'pdf' | 'csv' | 'xlsx';

export const SAMPLE_FORMATS: SampleFormat[] = ['pdf', 'csv', 'xlsx'];

export const SAMPLE_CONTENT_TYPES: Record<SampleFormat, string> = {
  pdf: 'application/pdf',
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const NUMERIC_HEADERS = new Set(['S No', 'Quantity', 'MRP', 'Purchase Rate', 'CGST %', 'SGST %', 'IGST %']);

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function buildSampleCsv(): Buffer {
  const text = sampleGrid()
    .map((row) => row.map(csvCell).join(','))
    .join('\r\n');
  return Buffer.from(`${text}\r\n`, 'utf8');
}

export async function buildSampleXlsx(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Purchase invoice');
  const [header, ...rows] = sampleGrid();
  sheet.columns = header!.map((title) => ({ header: title, key: title, width: 18 }));
  sheet.getRow(1).font = { bold: true };
  // Only amounts/counts are numeric; dates and codes stay text so Excel does not reinterpret
  // 08/27 or 30049099.
  for (const row of rows) {
    sheet.addRow(row.map((value, index) => (NUMERIC_HEADERS.has(header![index]!) ? Number(value) : value)));
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function lastDayDdMmYyyy(monthYear: string): string {
  const [month, year] = monthYear.split('/').map(Number) as [number, number];
  const fullYear = year < 100 ? 2000 + year : year;
  const day = new Date(Date.UTC(fullYear, month, 0)).getUTCDate();
  return `${String(day).padStart(2, '0')}-${String(month).padStart(2, '0')}-${fullYear}`;
}

const PDF_HEADERS = [
  'S No',
  'HSN Code',
  'Product Name',
  'Batch No.',
  'Exp. Date',
  'MRP (Pack)',
  // The parser's header matcher wants "Sale" and "Rate" as separate items; a lone "Rate" matches too.
  'Rate',
  'Quantity',
  'Amount',
  'Taxable Amount',
  'CGST %',
  'CGST Amount',
  'SGST %',
  'SGST Amount',
  'Total',
];
const PDF_WIDTHS = [20, 44, 120, 46, 50, 42, 42, 36, 42, 56, 34, 48, 34, 48, 44];

// extract-pdf-text.ts needs the first body row more than 15pt below the header baseline and rows
// more than 13.5pt apart; vertical padding of 6pt gives ~20pt pitch at 7pt text.
const PDF_TABLE_LAYOUT = {
  hLineWidth: () => 0.5,
  vLineWidth: () => 0,
  hLineColor: () => '#cccccc',
  paddingTop: () => 6,
  paddingBottom: () => 6,
  paddingLeft: () => 2,
  paddingRight: () => 2,
};

/**
 * A text-based PDF in the column layout PurchaseInvoicePdfParser reads (S No … Total, CGST + SGST).
 * Every cell is left-aligned and unwrapped so extract-pdf-text.ts can place each one by its x
 * coordinate. Verified only by reading the parser, not by running it — see docs/screens/purchase-import.md.
 */
export async function buildSamplePdf(): Promise<Buffer> {
  const money = (paise: number) => (paise / 100).toFixed(2);
  const cell = (text: string) => ({ text, noWrap: true });

  let grandTotalPaise = 0;
  const body: unknown[][] = [PDF_HEADERS.map((header) => ({ text: header, bold: true, noWrap: true }))];
  SAMPLE_INVOICE.lines.forEach((line, index) => {
    const amount = Math.round(line.purchaseRate * 100) * line.quantity;
    const cgst = Math.round((amount * line.cgstPercent) / 100);
    const sgst = Math.round((amount * line.sgstPercent) / 100);
    const total = amount + cgst + sgst;
    grandTotalPaise += total;
    body.push(
      [
        String(index + 1),
        line.hsnCode,
        line.productName,
        line.batchNo,
        lastDayDdMmYyyy(line.expDate),
        line.mrp.toFixed(2),
        line.purchaseRate.toFixed(2),
        String(line.quantity),
        money(amount),
        money(amount),
        line.cgstPercent.toFixed(2),
        money(cgst),
        line.sgstPercent.toFixed(2),
        money(sgst),
        money(total),
      ].map(cell),
    );
  });

  const docDefinition = {
    pageSize: 'A4' as const,
    pageOrientation: 'landscape' as const,
    pageMargins: [20, 30, 20, 30] as [number, number, number, number],
    defaultStyle: { font: INVOICE_FONT, fontSize: 7 },
    content: [
      { text: 'Tax Invoice (sample)', fontSize: 12, bold: true, margin: [0, 0, 0, 6] },
      { text: `Seller: ${SAMPLE_INVOICE.supplierName}`, noWrap: true },
      { text: `GSTIN: ${SAMPLE_INVOICE.supplierGst}` },
      { text: `Bill No: ${SAMPLE_INVOICE.billNo}` },
      { text: `Bill Date: ${SAMPLE_INVOICE.billDate}`, margin: [0, 0, 0, 10] },
      { table: { headerRows: 1, widths: PDF_WIDTHS, body }, layout: PDF_TABLE_LAYOUT },
      { text: `Grand Total: ${money(grandTotalPaise)}`, bold: true, margin: [0, 10, 0, 0] },
    ],
  };

  const printer = new PdfPrinter(invoiceFonts() as unknown as ConstructorParameters<typeof PdfPrinter>[0]);
  const pdfDoc = printer.createPdfKitDocument(docDefinition);
  return await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    pdfDoc.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdfDoc.on('end', () => resolve(Buffer.concat(chunks)));
    pdfDoc.on('error', reject);
    pdfDoc.end();
  });
}

export async function buildSample(format: SampleFormat): Promise<Buffer> {
  if (format === 'csv') return buildSampleCsv();
  if (format === 'xlsx') return buildSampleXlsx();
  return buildSamplePdf();
}
