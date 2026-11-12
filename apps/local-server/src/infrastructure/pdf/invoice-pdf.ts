import PdfPrinter from 'pdfmake';
import { formatPaise } from '@retail-pos/shared-utils';
import { buildHeaderLines, DEFAULT_RECEIPT_HEADER, type ReceiptHeaderConfig } from '../receipt/header-config.js';
import { INVOICE_FONT, invoiceFonts } from './pdf-fonts.js';

/**
 * Amounts inside the item table and the GST summary print as bare numbers —
 * `360.60`, not `₹360.60` — exactly like the reference pharmacy bill. Two
 * reasons, both load-bearing: a currency symbol repeated 60 times on a bill
 * carries no information, and dropping it gives every money column a character
 * back, which is width the Medicine Name column gets instead. The symbol is
 * kept where an amount is read on its own: the meta grid's Total Amount, the
 * totals block, and the savings line.
 */
function amount(paise: number): string {
  return formatPaise(paise, '');
}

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
  /** Tablets per strip; null/absent when the product has no strip pricing. */
  unitsPerPack?: number | null;
}

/**
 * What the A4 item row prints for MRP / Qty / Price-per-Strip. `sale_items.mrp_paise` is the
 * line's TOTAL MRP and `quantity` is base tablets, so printing them raw gave "MRP 1008.00,
 * Qty 100" for 10 strips. For a strip-priced line that divides into whole strips, print per
 * strip (MRP 100.80, Qty 10, Price/Strip = line total / strips). Otherwise print per base
 * unit. The Total MRP and Sub Total figures are unchanged. Shared by the PDF and HTML twin.
 */
export function invoiceItemDisplay(item: InvoicePdfItem): {
  mrpPaise: number;
  quantity: number;
  pricePaise: number;
} {
  const upp = item.unitsPerPack ?? 0;
  const units = upp > 1 && item.quantity % upp === 0 ? item.quantity / upp : item.quantity;
  if (units <= 0) {
    return { mrpPaise: item.mrpPaise, quantity: item.quantity, pricePaise: item.unitPricePaise };
  }
  return {
    mrpPaise: Math.round(item.mrpPaise / units),
    quantity: units,
    pricePaise: Math.round(item.lineTotalPaise / units),
  };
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

// Always rendered in IST regardless of the server process's own timezone
// (e.g. a Docker container defaulting to UTC) — without an explicit
// `timeZone`, `toLocaleString` falls back to the host's local zone, which
// silently shifted every printed bill's time off the actual India sale time.
function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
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
function hasPatientData(patient: InvoicePdfPatient): boolean {
  return Boolean(patient.name || patient.age !== null || patient.address || patient.phone || patient.doctorName);
}

function buildMetaGrid(bill: InvoicePdfBill, patient: InvoicePdfPatient, totals: InvoicePdfTotals, cfg: ReceiptHeaderConfig): unknown {
  const cell = (label: string, value: string, emphasise = false) => [
    { text: label, style: 'metaLabel' },
    { text: value, style: emphasise ? 'metaValueStrong' : 'metaValue' },
  ];

  const showPatientBlock = cfg.showPatientBlock && hasPatientData(patient);

  const rows = [
    [...cell('Bill No.', bill.invoiceNumber), ...cell('Order Date', formatDateTime(bill.createdAt))],
    ...(showPatientBlock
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
      { text: 'Product Name', style: 'tableHeader' },
      { text: 'MRP', style: 'tableHeader', alignment: 'right' },
      { text: 'Qty', style: 'tableHeader', alignment: 'right' },
      { text: 'Price/Strip', style: 'tableHeader', alignment: 'right' },
      { text: 'CGST %', style: 'tableHeader', alignment: 'right' },
      { text: 'CGST Amt', style: 'tableHeader', alignment: 'right' },
      { text: 'SGST %', style: 'tableHeader', alignment: 'right' },
      { text: 'SGST Amt', style: 'tableHeader', alignment: 'right' },
      { text: 'Sub Total', style: 'tableHeader', alignment: 'right' },
    ],
  ];

  items.forEach((item, index) => {
    const shown = invoiceItemDisplay(item);
    itemTableBody.push([
      { text: String(index + 1) },
      { text: wrappableName(item.productName), noWrap: false },
      { text: amount(shown.mrpPaise), alignment: 'right' },
      { text: String(shown.quantity), alignment: 'right' },
      { text: amount(shown.pricePaise), alignment: 'right' },
      { text: item.cgstRatePercent.toFixed(1), alignment: 'right' },
      { text: amount(item.cgstPaise), alignment: 'right' },
      { text: item.sgstRatePercent.toFixed(1), alignment: 'right' },
      { text: amount(item.sgstPaise), alignment: 'right' },
      { text: amount(item.lineTotalPaise), alignment: 'right' },
    ]);
    itemTableBody.push([
      {
        text: `Batch: ${item.batchNumber ?? '-'}    Exp: ${item.expiryDate ?? '-'}`,
        colSpan: 10,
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
    ]);
  });

  const docDefinition = {
    defaultStyle: { font: INVOICE_FONT, fontSize: 9, color: INK },
    // Bills run to several sheets once a basket is large, and a loose sheet has
    // to be placeable — "Page 2 of 4" plus the bill number is what makes that
    // possible. pdfmake resolves pageCount only after layout, so this has to be
    // a footer function rather than content.
    footer: (currentPage: number, pageCount: number) => ({
      columns: [
        { text: bill.invoiceNumber, style: 'pageFoot' },
        { text: `Page ${currentPage} of ${pageCount}`, style: 'pageFoot', alignment: 'right' },
      ],
      margin: [40, 8, 40, 0],
    }),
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
      pageFoot: { fontSize: 7.5, color: MUTED },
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
          // Sized to the widest realistic value each column holds (Sub Total
          // must fit `99999.99` at 8pt without wrapping); everything left over
          // goes to Medicine Name.
          widths: [13, '*', 38, 17, 38, 20, 33, 20, 33, 42],
          body: itemTableBody,
        },
        layout: {
          // Each medicine occupies two body rows — the priced line and the
          // Batch/Exp/Pack line under it. Suppressing the rule *above* a batch
          // row (body rows go header=0, item=1, batch=2, item=3, batch=4 …)
          // binds the pair into one visible block, so a wrapped product name
          // can no longer be misread as belonging to the batch above it.
          hLineWidth: (i: number) => (i > 0 && i % 2 === 0 ? 0 : 0.5),
          vLineWidth: () => 0.5,
          hLineColor: () => RULE,
          vLineColor: () => RULE,
          // Tighter gutters than pdfmake's 4pt default: the eight numeric
          // columns each hand 2pt back to Medicine Name, which is the only
          // flexible column, so long tablet names wrap over fewer lines.
          paddingLeft: () => 3,
          paddingRight: () => 3,
          paddingTop: () => 2,
          paddingBottom: () => 2,
        },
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
                  ['Total MRP', { text: amount(totals.mrpTotalPaise), alignment: 'right' }],
                  ['Discount / Savings', { text: amount(discountPaise), alignment: 'right' }],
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
              { text: 'Taxable Amount', style: 'tableHeader', alignment: 'right' },
              { text: 'CGST %', style: 'tableHeader', alignment: 'right' },
              { text: 'CGST Amount', style: 'tableHeader', alignment: 'right' },
              { text: 'SGST %', style: 'tableHeader', alignment: 'right' },
              { text: 'SGST Amount', style: 'tableHeader', alignment: 'right' },
            ],
            [
              { text: amount(totals.taxableTotalPaise), alignment: 'right' },
              { text: `${gstRatePercent(totals.cgstTotalPaise, totals.taxableTotalPaise)} %`, alignment: 'right' },
              { text: amount(totals.cgstTotalPaise), alignment: 'right' },
              { text: `${gstRatePercent(totals.sgstTotalPaise, totals.taxableTotalPaise)} %`, alignment: 'right' },
              { text: amount(totals.sgstTotalPaise), alignment: 'right' },
            ],
          ],
        },
        layout: {
          hLineWidth: () => 0.5,
          vLineWidth: () => 0.5,
          hLineColor: () => RULE,
          vLineColor: () => RULE,
        },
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

  // Buffers, not paths — see the FontDictionary note in pdf-fonts.ts.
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
