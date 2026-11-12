import { formatPaise } from '@retail-pos/shared-utils';
import { buildHeaderLines, DEFAULT_RECEIPT_HEADER, type ReceiptHeaderConfig } from './header-config.js';
import { invoiceItemDisplay, type InvoicePdfData } from '../pdf/invoice-pdf.js';

// The A4 invoice as a printable HTML document — the same page the PDF renderer
// produces (same header block, meta grid, item columns, totals and GST summary),
// rendered as HTML so the Print button can hand it to the browser's own print
// dialog. The PDF route stays the download/archive format; this is what comes
// out of a printer.
//
// The 80mm thermal slip in receipt-html.ts is deliberately *not* this document:
// it is the narrow-roll format and keeps its own layout.
//
// Like the thermal receipt, this document does not print itself on load — the
// parent frame calls print(), so the call stays close to the user's click.

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Quote a value for use inside a CSS string literal. HTML escaping is the wrong
 * tool here: `<style>` has no entity parsing, so `esc()`'s `&quot;` would print
 * literally, and its output could still close the element. This escapes the
 * backslash, both quotes and any newline, and strips anything that could end the
 * style block — the only value it currently guards is a server-generated invoice
 * number, but the `@page` rule must not become a hole if that ever changes.
 */
function cssString(value: string): string {
  return `"${value
    .replace(/[\\"']/g, '\\$&')
    .replace(/[\r\n]/g, ' ')
    .replace(/<\/?style/gi, '')}"`;
}

// Same format as the PDF's header/meta dates, so the two documents never show a
// bill as issued at different times.
// Always rendered in IST regardless of the server process's own timezone —
// see the matching comment in invoice-pdf.ts.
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

function gstRatePercent(taxPaise: number, taxableTotalPaise: number): string {
  if (taxableTotalPaise <= 0) return '0.0';
  return ((taxPaise / taxableTotalPaise) * 100).toFixed(1);
}

/**
 * Bare number, no currency symbol — the item table and GST summary must match
 * `amount()` in invoice-pdf.ts column for column, or the printed page and the
 * downloaded PDF of the same bill stop looking like the same document. The
 * symbol stays on the standalone amounts (Total Amount, totals block, savings).
 */
function amount(paise: number): string {
  return formatPaise(paise, '');
}

// Same rule as the PDF's buildMetaGrid: a bill with no patient info collected
// shouldn't print a block of bare "-" placeholders.
function hasPatientData(patient: InvoicePdfData['patient']): boolean {
  return Boolean(patient.name || patient.age !== null || patient.address || patient.phone || patient.doctorName);
}

export function buildInvoiceHtml(data: InvoicePdfData): string {
  const { shop, bill, patient, items, totals } = data;
  const cfg: ReceiptHeaderConfig = shop.header ?? DEFAULT_RECEIPT_HEADER;
  const showPatientBlock = cfg.showPatientBlock && hasPatientData(patient);
  const discountPaise = Math.max(0, totals.mrpTotalPaise - totals.totalPaise);
  const lines = buildHeaderLines(shop, cfg);

  const identityLine = (value: string, className = 'shop-line') =>
    value ? `<div class="${className}">${esc(value)}</div>` : '';

  // Label/value pairs of the meta grid. The bill number and date always print;
  // only the patient pairs follow `showPatientBlock`, so a bill can never lose
  // its identifiers or its total to a settings toggle.
  const cell = (label: string, value: string, strong = false) =>
    `<th>${esc(label)}</th><td class="${strong ? 'strong' : ''}">${esc(value)}</td>`;

  const metaRows = [
    `<tr class="patientdetails">${cell('Bill No.', bill.invoiceNumber)}${cell('Order Date', formatDateTime(bill.createdAt))}</tr>`,
    ...(showPatientBlock
      ? [
          `<tr class="patientdetails">${cell('Patient Name', patient.name ?? '-')}${cell('Patient Contact Number', patient.phone ?? '-')}</tr>`,
          `<tr class="patientdetails">${cell(
            'Patient Age',
            patient.age !== null && patient.age !== undefined ? String(patient.age) : '-',
          )}${cell('Address', patient.address ?? '-')}</tr>`,
          `<tr class="patientdetails">${cell('Prescribed By', patient.doctorName ?? '-')}${cell(
            'Total Amount',
            formatPaise(totals.totalPaise),
            true,
          )}</tr>`,
        ]
      : [
          `<tr class="patientdetails"><th>Total Amount</th><td class="strong" colspan="3">${esc(
            formatPaise(totals.totalPaise),
          )}</td></tr>`,
        ]),
  ].join('');

  const itemRows = items
    .map((item, index) => {
      const shown = invoiceItemDisplay(item);
      return `
        <tr>
          <td>${index + 1}</td>
          <td class="name" style="text-align: left;">${esc(item.productName)}</td>
          <td class="r">${esc(amount(shown.mrpPaise))}</td>
          <td class="r">${esc(shown.quantity)}</td>
          <td class="r">${esc(amount(shown.pricePaise))}</td>
          <td class="r">${esc(item.cgstRatePercent.toFixed(1))}</td>
          <td class="r">${esc(amount(item.cgstPaise))}</td>
          <td class="r">${esc(item.sgstRatePercent.toFixed(1))}</td>
          <td class="r">${esc(amount(item.sgstPaise))}</td>
          <td class="r">${esc(amount(item.lineTotalPaise))}</td>
        </tr>`;
        //  <tr class="batch-row">
        //   <td colspan="10">Batch: ${esc(item.batchNumber ?? '-')}    Exp: ${esc(item.expiryDate ?? '-')}</td>
        //  </tr>`;
    })
    .join('');

  const alignClass = cfg.alignment === 'center' ? 'center' : 'left';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(bill.invoiceNumber)}</title>
<style>
  /* Page numbering, to match the PDF's "Page X of Y" footer. The @page margin
     boxes below are the only standards-compliant way to number a paged document
     — CSS counters cannot see the page count from normal flow. Firefox, Safari
     and headless paged-media engines honour this; Chromium still does not
     implement margin boxes, so a bill printed from Chrome shows numbers only if
     the user ticks "Headers and footers" in the print dialog. The PDF download
     is the format with guaranteed numbering. */
  @page {
    size: A4;
    margin: 6mm;
    @bottom-left { content: ${cssString(bill.invoiceNumber)}; font-size: 7.5pt; color: #64748b; }
    @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 7.5pt; color: #64748b; }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    /* Roboto first: it is the face the PDF embeds, so the printed page and the
       downloaded PDF of the same bill set identically wherever it is installed. */
    font-family: Roboto, "Segoe UI", Arial, Helvetica, sans-serif;
    font-size: 9pt;
    color: #102a43;
  }
   .patientdetails th, .patientdetails td{
   text-align: left !important;
   }
  .header.center { text-align: center; }
  .header-row { display: flex; align-items: flex-start; gap: 30px; }
  .header.center .header-row { flex-direction: column; align-items: center; }
  .logo { width: 54px; height: auto; }
  .identity { flex: 1; min-width: 0; }
  .shop-name { font-size: 15pt; font-weight: 700; line-height: 1.2; }
  .tagline { font-size: 9pt; color: #64748b; margin-top: 1px; }
  .shop-line { font-size: 8.5pt; color: #64748b; line-height: 1.25; margin-top: 4px; }
  .shop-compliance { font-size: 8.5pt; color: #102a43; line-height: 1.25; margin-top: 2px; }
  .doc-title {
    font-size: 11pt;
    font-weight: 700;
    letter-spacing: 1px;
    color: #0f766e;
    margin-top: 4px;
  }
  .rule { height: 1px; background: #e2e8f0; margin: 8px 0 0; }
  table { width: 100%; border-collapse: collapse; }
  .meta { margin-top: 10px; }
  .meta th, .meta td { border: 0.5px solid #e2e8f0; padding: 4px 6px; text-align: center; vertical-align: top; }
  .meta th { background: #f8fafc; font-size: 8pt; font-weight: 700; color: #64748b; width: 1%; white-space: nowrap; }
  .meta td { font-size: 9pt;text-align: center; }
  .meta td.strong { font-size: 11pt; font-weight: 700; color: #0f766e; }
  /* table-layout: fixed + the colgroup below reproduce the PDF's fixed column
     widths, so the printed page and the downloaded PDF break product names at
     the same places instead of the browser re-dividing the row on its own. */
  .items { margin: 10px 0; font-size: 8pt; table-layout: fixed; }
  .items th {
    text-align: center;
    font-weight: 700;
    background: #eeeeee;
    padding: 2px 3px;
    border: 0.5px solid #e2e8f0;
  }
  .items td { padding: 2px 3px; border: 0.5px solid #eef2f6; vertical-align: top;text-align: center;  }
  /* Medicine Name is the only column that may wrap; it takes every point the
     numeric columns give back, so long tablet names print in full. */
  .items td.name, .items th.name { overflow-wrap: anywhere; white-space: normal; text-align: left; }
  .items th.name { text-align: center; }
  .items .r { text-align: right; white-space: nowrap; }
  .items .c { text-align: center; white-space: nowrap; }
  .items th.r { text-align: right; }
  .items td.r { padding-right: 4px; }
  /* The Batch/Exp/Pack line belongs to the priced row above it: no rule between
     the two, so a wrapped name can't be misread as part of the previous item. */
  .items .batch-row td { font-size: 8pt; font-style: italic; color: #555; border-top: none; }
  .items tbody tr:not(.batch-row) td { border-top: 0.5px solid #e2e8f0; }
  /* Keep an item and its batch line on the same sheet. */
  .items tbody tr { break-inside: avoid; }
  .items tbody tr:not(.batch-row) { break-after: avoid; }
  /* Repeat the column headings on every printed sheet of a long bill. */
  .items thead { display: table-header-group; }
  .totals { width: 45%; margin-left: auto; }
  .totals td { padding: 2px 0; }
  .totals td.r { text-align: right; padding-right: 6px; white-space: nowrap; }
  .totals tr.grand td { font-weight: 700; }
  .section-title { font-size: 10pt; font-weight: 700; margin: 12px 0 4px; }
  .gst th.r { text-align: right; }
  .gst th { text-align: left; font-weight: 700; background: #eeeeee; padding: 3px 4px; border: 0.5px solid #e2e8f0; }
  .totals th, .totals td{ border: 0.5px solid #e2e8f0;}
  .gst td { padding: 3px 4px; border: 0.5px solid #eef2f6; }
  .gst td.r, .gst th.r { text-align: right; }
  .savings { margin-top: 8px; font-style: italic; }
  .signatory { text-align: right; margin-top: 40px; }
  .footer-note { text-align: center; font-size: 8.5pt; color: #64748b; margin-top: 16px; }
</style>
</head>
<body>
  <div class="header ${alignClass}">
    <div class="header-row">
      ${cfg.showLogo && shop.logoBase64 ? `<img class="logo" src="${esc(shop.logoBase64)}" alt="" />` : ''}
      <div class="identity">
        <div class="shop-name">${esc(shop.name)}</div>
        ${cfg.tagline ? `<div class="tagline">${esc(cfg.tagline)}</div>` : ''}
        ${identityLine(lines.address)}
        ${identityLine(lines.contact)}
        ${identityLine(lines.compliance, 'shop-compliance')}
        ${cfg.documentTitle ? `<div class="doc-title">${esc(cfg.documentTitle)}</div>` : ''}
      </div>
    </div>
    <div class="rule"></div>
  </div>

  <table class="meta">${metaRows}</table>

  <table class="items">
    <colgroup>
      <col style="width:2.5%" />
      <col style="" />
      <col style="width:7.5%" />
      <col style="width:3.5%" />
      <col style="width:7.5%" />
      <col style="width:4%" />
      <col style="width:6.5%" />
      <col style="width:4%" />
      <col style="width:6.5%" />
      <col style="width:8%" />
    </colgroup>
    <thead>
      <tr>
        <th>#</th>
        <th class="name">Product Name</th>
        <th class="r">MRP</th>
        <th class="r">Qty</th>
        <th class="r">Price/Strip</th>
        <th class="r">CGST %</th>
        <th class="r">CGST Amt</th>
        <th class="r">SGST %</th>
        <th class="r">SGST Amt</th>
        <th class="r">Sub Total</th>
      </tr>
    </thead>
    <tbody>${itemRows}</tbody>
  </table>

  <table class="totals">
    <tr><td>Total MRP</td><td class="r">${esc(amount(totals.mrpTotalPaise))}</td></tr>
    <tr><td>Discount / Savings</td><td class="r">${esc(amount(discountPaise))}</td></tr>
    <tr class="grand"><td>Total</td><td class="r">${esc(formatPaise(totals.totalPaise))}</td></tr>
  </table>

  <div class="section-title">GST Summary</div>
  <table class="gst">
    <thead>
      <tr>
        <th class="r">Taxable Amount</th>
        <th class="r">CGST %</th>
        <th class="r">CGST Amount</th>
        <th class="r">SGST %</th>
        <th class="r">SGST Amount</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td class="r">${esc(amount(totals.taxableTotalPaise))}</td>
        <td class="r">${esc(gstRatePercent(totals.cgstTotalPaise, totals.taxableTotalPaise))} %</td>
        <td class="r">${esc(amount(totals.cgstTotalPaise))}</td>
        <td class="r">${esc(gstRatePercent(totals.sgstTotalPaise, totals.taxableTotalPaise))} %</td>
        <td class="r">${esc(amount(totals.sgstTotalPaise))}</td>
      </tr>
    </tbody>
  </table>

  ${
    discountPaise > 0
      ? `<div class="savings">Congratulations, you saved ${esc(formatPaise(discountPaise))} on this bill!</div>`
      : ''
  }

  <div class="signatory">Authorized Signatory</div>
  ${cfg.footerNote ? `<div class="footer-note">${esc(cfg.footerNote)}</div>` : ''}
</body>
</html>`;
}
