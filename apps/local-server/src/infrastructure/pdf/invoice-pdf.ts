import PdfPrinter from 'pdfmake';
import { formatPaise } from '@retail-pos/shared-utils';
import { buildHeaderLines, DEFAULT_RECEIPT_HEADER, type ReceiptHeaderConfig } from '../receipt/header-config.js';

const fonts = {
  Helvetica: {
    normal: 'Helvetica',
    bold: 'Helvetica-Bold',
    italics: 'Helvetica-Oblique',
    bolditalics: 'Helvetica-BoldOblique',
  },
};

export interface InvoicePdfShop {
  name: string;
  address: string | null;
  phone: string | null;
  gstNumber: string | null;
  drugLicenseNumber: string | null;
  logoBase64: string | null;
  /**
   * Operator-configured header (Shop Settings → Print Header). Optional so older
   * callers and tests keep working; missing means "use the defaults".
   */
  header?: ReceiptHeaderConfig;
}

export interface InvoicePdfPatient {
  name: string | null;
  age: number | null;
  address: string | null;
  phone: string | null;
  doctorName: string | null;
}

export interface InvoicePdfBill {
  invoiceNumber: string;
  createdAt: string;
}

export interface InvoicePdfItem {
  productName: string;
  batchNumber: string | null;
  expiryDate: string | null;
  hsnCode?: string | null;
  packSize?: string | null;
  mrpPaise: number;
  quantity: number;
  unitPricePaise: number;
  cgstRatePercent: number;
  cgstPaise: number;
  sgstRatePercent: number;
  sgstPaise: number;
  lineTotalPaise: number;
}

export interface InvoicePdfTotals {
  mrpTotalPaise: number;
  totalPaise: number;
  taxableTotalPaise: number;
  cgstTotalPaise: number;
  sgstTotalPaise: number;
}

export interface InvoicePdfData {
  shop: InvoicePdfShop;
  bill: InvoicePdfBill;
  patient: InvoicePdfPatient;
  items: InvoicePdfItem[];
  totals: InvoicePdfTotals;
}

function gstRatePercent(taxPaise: number, taxableTotalPaise: number): string {
  if (taxableTotalPaise <= 0) return '0.0';
  return ((taxPaise / taxableTotalPaise) * 100).toFixed(1);
}

// pdfmake only wraps on whitespace, so a long unbroken token (a packed product
// code, or a name typed without spaces) overflows the Medicine Name cell and
// runs into the HSN column instead of wrapping. Inserting zero-width spaces
// gives it legal break points — the name still reads and copies as one word,
// but it can now wrap inside the column, so the full name always prints.
const MAX_UNBROKEN_CHARS = 16;
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const UNBROKEN_CHUNK = new RegExp(`.{1,${MAX_UNBROKEN_CHARS}}`, 'g');

function wrappableName(name: string): string {
  return name
    .split(/(\s+)/)
    .map((token) =>
      token.length > MAX_UNBROKEN_CHARS
        ? (token.match(UNBROKEN_CHUNK) ?? [token]).join(ZERO_WIDTH_SPACE)
        : token,
    )
    .join('');
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// ── Header palette ──────────────────────────────────────────────────────────
// Mirrors the web app's tokens (styles.css) so a printed bill and the screen it
// came from read as the same product: the teal used for primary actions, slate
// ink, cool greys.
const INK = '#102a43';
const ACCENT = '#0f766e';
const MUTED = '#64748b';
const RULE = '#e2e8f0';
const PANEL = '#f8fafc';
const CONTENT_WIDTH = 515;

/**
 * The configurable header band, laid out like the reference pharmacy bill: the
 * shop identity stacked in a single block — name, then a labelled "Store
 * Address : … CONTACT NO:-…" line, then "Drug License Number : …, GST : …" —
 * with the bill identifiers moved down into the meta grid rather than sitting
 * opposite the name. Nothing here decides what to print: every line is a
 * settings value that was left blank or switched off in Shop Settings.
 */
function buildHeaderBlock(shop: InvoicePdfShop, cfg: ReceiptHeaderConfig): unknown[] {
  const centered = cfg.alignment === 'center';
  const align = centered ? 'center' : 'left';

  // Wording and toggles live in header-config so the HTML twin of this document
  // can never print a different set of lines.
  const { address: addressLine, contact: contactLine, compliance: complianceLine } = buildHeaderLines(shop, cfg);

  const logo = cfg.showLogo && shop.logoBase64 ? shop.logoBase64 : null;
  const identity: unknown[] = [
    { text: shop.name, style: 'shopName', alignment: align },
    ...(cfg.tagline ? [{ text: cfg.tagline, style: 'tagline', alignment: align }] : []),
    ...(addressLine ? [{ text: addressLine, style: 'headerContact', alignment: align, margin: [0, 4, 0, 0] }] : []),
    ...(contactLine ? [{ text: contactLine, style: 'headerContact', alignment: align, margin: [0, 1, 0, 0] }] : []),
    ...(complianceLine
      ? [{ text: complianceLine, style: 'headerCompliance', alignment: align, margin: [0, 2, 0, 0] }]
      : []),
    ...(cfg.documentTitle
      ? [{ text: cfg.documentTitle, style: 'docTitle', alignment: align, margin: [0, 4, 0, 0] }]
      : []),
  ];

  const topRow = centered
    ? [...(logo ? [{ image: logo, width: 54, alignment: 'center', margin: [0, 0, 0, 4] }] : []), ...identity]
    : [
        {
          columns: [
            ...(logo ? [{ image: logo, width: 54, margin: [0, 0, 10, 0] }] : []),
            { width: '*', stack: identity },
          ],
          columnGap: 8,
        },
      ];

  return [
    ...topRow,
    // A single hairline closes the identity block off from the bill grid — the
    // reference bill separates them with rule and whitespace, not a heavy frame.
    {
      canvas: [{ type: 'line', x1: 0, y1: 6, x2: CONTENT_WIDTH, y2: 6, lineWidth: 0.8, lineColor: RULE }],
      margin: [0, 2, 0, 0],
    },
  ];
}

/**
 * The bill/patient meta grid — the bordered panel from the reference bill,
 * rebuilt as a 4-column label/value grid so every pair stays on one baseline.
 * The bill number and date lead it (they are not part of the identity band any
 * more) and always print; the patient pairs below them are the part Shop
 * Settings can switch off. Empty patient fields print as "-" rather than
 * collapsing, so the grid keeps its shape across bills.
 */
function buildMetaGrid(bill: InvoicePdfBill, patient: InvoicePdfPatient, totals: InvoicePdfTotals, cfg: ReceiptHeaderConfig): unknown {
  const cell = (label: string, value: string, emphasise = false) => [
    { text: label, style: 'metaLabel' },
    { text: value, style: emphasise ? 'metaValueStrong' : 'metaValue' },
  ];

  const rows = [
    [...cell('Bill No.', bill.invoiceNumber), ...cell('Order Date', formatDateTime(bill.createdAt))],
    ...(cfg.showPatientBlock
      ? [
          [...cell('Patient Name', patient.name ?? '-'), ...cell('Patient Contact Number', patient.phone ?? '-')],
          [
            ...cell('Patient Age', patient.age !== null && patient.age !== undefined ? String(patient.age) : '-'),
            ...cell('Address', patient.address ?? '-'),
          ],
          [
            ...cell('Prescribed By', patient.doctorName ?? '-'),
            ...cell('Total Amount', formatPaise(totals.totalPaise), true),
          ],
        ]
      : // Patient block switched off: the total still has to show, so it takes
        // the whole width of the row on its own.
        [
          [
            { text: 'Total Amount', style: 'metaLabel' },
            { text: formatPaise(totals.totalPaise), style: 'metaValueStrong', colSpan: 3 },
            {},
            {},
          ],
        ]),
  ];

  return {
    table: { widths: ['auto', '*', 'auto', '*'], body: rows },
    layout: {
      hLineWidth: () => 0.5,
      vLineWidth: () => 0.5,
      hLineColor: () => RULE,
      vLineColor: () => RULE,
      fillColor: (_row: number, _node: unknown, colIndex: number) => (colIndex % 2 === 0 ? PANEL : null),
      paddingTop: () => 4,
      paddingBottom: () => 4,
      paddingLeft: () => 6,
      paddingRight: () => 6,
    },
    margin: [0, 10, 0, 0],
  };
}

export async function buildInvoicePdf(data: InvoicePdfData): Promise<Buffer> {
  const { shop, bill, patient, items, totals } = data;
  const headerConfig = shop.header ?? DEFAULT_RECEIPT_HEADER;
  const discountPaise = Math.max(0, totals.mrpTotalPaise - totals.totalPaise);

  const itemTableBody: unknown[][] = [
    [
      { text: '#', style: 'tableHeader' },
      { text: 'Medicine Name', style: 'tableHeader' },
      { text: 'HSN', style: 'tableHeader' },
      { text: 'MRP', style: 'tableHeader' },
      { text: 'Qty', style: 'tableHeader' },
      { text: 'Price/Strip', style: 'tableHeader' },
      { text: 'CGST %', style: 'tableHeader' },
      { text: 'CGST Amt', style: 'tableHeader' },
      { text: 'SGST %', style: 'tableHeader' },
      { text: 'SGST Amt', style: 'tableHeader' },
      { text: 'Sub Total', style: 'tableHeader' },
    ],
  ];

  items.forEach((item, index) => {
    itemTableBody.push([
      { text: String(index + 1) },
      { text: wrappableName(item.productName), noWrap: false },
      { text: item.hsnCode ?? '-', alignment: 'center' },
      { text: formatPaise(item.mrpPaise), alignment: 'right' },
      { text: String(item.quantity), alignment: 'center' },
      { text: formatPaise(item.unitPricePaise), alignment: 'right' },
      { text: item.cgstRatePercent.toFixed(1), alignment: 'right' },
      { text: formatPaise(item.cgstPaise), alignment: 'right' },
      { text: item.sgstRatePercent.toFixed(1), alignment: 'right' },
      { text: formatPaise(item.sgstPaise), alignment: 'right' },
      { text: formatPaise(item.lineTotalPaise), alignment: 'right' },
    ]);
    const packBit = item.packSize ? `    Pack: ${item.packSize}` : '';
    itemTableBody.push([
      {
        text: `Batch: ${item.batchNumber ?? '-'}    Exp: ${item.expiryDate ?? '-'}${packBit}`,
        colSpan: 11,
        fontSize: 8,
        italics: true,
        color: '#555555',
      },
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
      {},
    ]);
  });

  const docDefinition = {
    defaultStyle: { font: 'Helvetica', fontSize: 9, color: INK },
    styles: {
      shopName: { fontSize: 15, bold: true, color: INK },
      tagline: { fontSize: 9, color: MUTED, margin: [0, 1, 0, 0] },
      docTitle: { fontSize: 11, bold: true, color: ACCENT, characterSpacing: 1 },
      headerMeta: { fontSize: 9, color: INK },
      headerContact: { fontSize: 8.5, color: MUTED, lineHeight: 1.25 },
      // Licence/GST is the compliance line — same size as the address but in
      // ink, so it reads as a statutory detail rather than contact chatter.
      headerCompliance: { fontSize: 8.5, color: INK, lineHeight: 1.25 },
      metaLabel: { fontSize: 8, bold: true, color: MUTED },
      metaValue: { fontSize: 9, color: INK },
      metaValueStrong: { fontSize: 11, bold: true, color: ACCENT },
      sectionTitle: { fontSize: 10, bold: true },
      tableHeader: { bold: true, fillColor: '#eeeeee' },
    },
    content: [
      ...buildHeaderBlock(shop, headerConfig),
      buildMetaGrid(bill, patient, totals, headerConfig),
      {
        // Medicine Name is the only flexible column ('*'), so every point the
        // ten fixed columns give back goes to it. They are trimmed as far as
        // their widest realistic value allows, and the whole table drops to 8pt
        // — together that keeps full product names on one or two lines instead
        // of shredding them down the column.
        table: {
          headerRows: 1,
          widths: [14, '*', 30, 36, 20, 40, 24, 36, 24, 36, 42],
          body: itemTableBody,
        },
        layout: 'lightHorizontalLines',
        fontSize: 8,
        margin: [0, 10, 0, 10],
      },
      {
        columns: [
          [{ text: ' ' }],
          [
            {
              table: {
                widths: ['*', 'auto'],
                body: [
                  ['Total MRP', { text: formatPaise(totals.mrpTotalPaise), alignment: 'right' }],
                  ['Discount / Savings', { text: formatPaise(discountPaise), alignment: 'right' }],
                  [
                    { text: 'Total', bold: true },
                    { text: formatPaise(totals.totalPaise), alignment: 'right', bold: true },
                  ],
                ],
              },
              layout: 'noBorders',
            },
          ],
        ],
      },
      {
        text: 'GST Summary',
        style: 'sectionTitle',
        margin: [0, 12, 0, 4],
      },
      {
        table: {
          widths: ['*', 'auto', 'auto', 'auto', 'auto'],
          body: [
            [
              { text: 'Taxable Amount', style: 'tableHeader' },
              { text: 'CGST %', style: 'tableHeader' },
              { text: 'CGST Amount', style: 'tableHeader' },
              { text: 'SGST %', style: 'tableHeader' },
              { text: 'SGST Amount', style: 'tableHeader' },
            ],
            [
              formatPaise(totals.taxableTotalPaise),
              { text: `${gstRatePercent(totals.cgstTotalPaise, totals.taxableTotalPaise)} %`, alignment: 'right' },
              { text: formatPaise(totals.cgstTotalPaise), alignment: 'right' },
              { text: `${gstRatePercent(totals.sgstTotalPaise, totals.taxableTotalPaise)} %`, alignment: 'right' },
              { text: formatPaise(totals.sgstTotalPaise), alignment: 'right' },
            ],
          ],
        },
        layout: 'lightHorizontalLines',
      },
      discountPaise > 0
        ? {
            text: `Congratulations, you saved ${formatPaise(discountPaise)} on this bill!`,
            margin: [0, 8, 0, 0],
            italics: true,
          }
        : { text: '' },
      {
        text: 'Authorized Signatory',
        alignment: 'right',
        margin: [0, 40, 0, 0],
      },
      // Same configured sign-off as the thermal receipt, so both documents close
      // with whatever the shop typed in Settings (blank prints nothing).
      ...(headerConfig.footerNote
        ? [{ text: headerConfig.footerNote, alignment: 'center', style: 'headerContact', margin: [0, 16, 0, 0] }]
        : []),
    ],
  };

  const printer = new PdfPrinter(fonts);
  const pdfDoc = printer.createPdfKitDocument(docDefinition);

  return await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    pdfDoc.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdfDoc.on('end', () => resolve(Buffer.concat(chunks)));
    pdfDoc.on('error', reject);
    pdfDoc.end();
  });
}
