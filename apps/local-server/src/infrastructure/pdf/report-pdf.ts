import PdfPrinter from 'pdfmake';
import { INVOICE_FONT, invoiceFonts } from './pdf-fonts.js';

export interface ReportPdfInput {
  title: string;
  subtitle: string;
  headers: string[];
  rows: string[][];
}

/**
 * A plain A4 table for the Reports screen. Uses the same embedded Roboto as the
 * invoice so a rupee sign, if one is ever added, does not print as a superscript.
 */
export async function buildReportPdf(input: ReportPdfInput): Promise<Buffer> {
  const body: unknown[][] = [input.headers.map((header) => ({ text: header, bold: true }))];
  const dataRows =
    input.rows.length > 0
      ? input.rows
      : [input.headers.map((_, index) => (index === 0 ? 'No records found for this date range.' : ''))];
  for (const row of dataRows) {
    body.push(row.map((cell) => ({ text: cell })));
  }

  const docDefinition = {
    pageSize: 'A4' as const,
    pageOrientation: (input.headers.length > 5 ? 'landscape' : 'portrait') as 'landscape' | 'portrait',
    pageMargins: [24, 28, 24, 28] as [number, number, number, number],
    defaultStyle: { font: INVOICE_FONT, fontSize: 9 },
    content: [
      { text: input.title, fontSize: 14, bold: true, margin: [0, 0, 0, 4] },
      { text: input.subtitle, margin: [0, 0, 0, 10] },
      {
        table: {
          headerRows: 1,
          widths: input.headers.map(() => '*'),
          body,
        },
        layout: 'lightHorizontalLines',
      },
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
