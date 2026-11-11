import { formatPaise } from '@retail-pos/shared-utils';
import { DEFAULT_RECEIPT_HEADER, type ReceiptHeaderConfig } from './header-config.js';
import type {
  InvoicePdfBill,
  InvoicePdfItem,
  InvoicePdfPatient,
  InvoicePdfShop,
  InvoicePdfTotals,
} from '../pdf/invoice-pdf.js';

// Renders the same invoice the PDF builder renders, but as a standalone HTML
// document sized for an 80mm thermal roll. It backs the "Print" button: the web
// app loads this into a hidden same-page iframe and calls print() on it, so the
// browser's own print dialog handles printer selection (thermal, laser, "Save
// as PDF") and the cashier's screen never navigates away.
//
// The document deliberately does NOT print itself on load — the parent frame
// triggers print() so the call stays close to the originating click (browsers
// gate window.print() on a recent user gesture).

export interface ReceiptHtmlData {
  shop: InvoicePdfShop;
  bill: InvoicePdfBill;
  patient: InvoicePdfPatient;
  items: InvoicePdfItem[];
  totals: InvoicePdfTotals;
}

// Every value below comes from operator-entered data (product names, patient
// name/address, shop details), and the result is injected into an iframe on our
// own origin — escape it rather than trusting it.
function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Always rendered in IST regardless of the server process's own timezone —
// see the matching comment in invoice-pdf.ts.
function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function gstRatePercent(taxPaise: number, taxableTotalPaise: number): string {
  if (taxableTotalPaise <= 0) return '0.0';
  return ((taxPaise / taxableTotalPaise) * 100).toFixed(1);
}

export function buildReceiptHtml(data: ReceiptHtmlData): string {
  const { shop, bill, patient, items, totals } = data;
  const cfg: ReceiptHeaderConfig = shop.header ?? DEFAULT_RECEIPT_HEADER;
  const discountPaise = Math.max(0, totals.mrpTotalPaise - totals.totalPaise);

  // Same configured lines as the A4 PDF header, stacked for a 72mm column: each
  // one is a Shop Settings value that was filled in and left switched on.
  const shopLines = [
    cfg.showAddress ? shop.address : null,
    cfg.showPhone && shop.phone ? `Ph: ${shop.phone}` : null,
    cfg.showEmail ? cfg.email : null,
    cfg.showWebsite ? cfg.website : null,
  ]
    .filter(Boolean)
    .map((line) => `<div class="shop-line">${esc(line)}</div>`)
    .join('');

  const complianceLines = [
    cfg.showGst && shop.gstNumber ? `GSTIN: ${shop.gstNumber}` : null,
    cfg.showDrugLicense && shop.drugLicenseNumber ? `DL No: ${shop.drugLicenseNumber}` : null,
  ]
    .filter(Boolean)
    .map((line) => `<div class="shop-compliance">${esc(line)}</div>`)
    .join('');

  // Batch/expiry sits on its own sub-line under the item, as on the PDF —
  // an 80mm roll has no room for it as a column.
  const itemRows = items
    .map((item) => {
      const meta = [
        `Batch: ${item.batchNumber ?? '-'}`,
        `Exp: ${item.expiryDate ?? '-'}`,
        ...(item.packSize ? [`Pack: ${item.packSize}`] : []),
      ].join('  ');
      return `
        <tr>
          <td class="name">${esc(item.productName)}</td>
          <td class="num">${esc(item.quantity)}</td>
          <td class="num">${esc(formatPaise(item.unitPricePaise))}</td>
          <td class="num">${esc(formatPaise(item.lineTotalPaise))}</td>
        </tr>
        <tr class="meta-row">
          <td colspan="4" class="meta">${esc(meta)}</td>
        </tr>`;
    })
    .join('');

  // Label/value pairs rather than "Label: value" sentences — the label column is
  // fixed, so the values line up down the roll even when one wraps.
  const metaRow = (label: string, value: string) =>
    `<div class="meta-line"><span class="meta-key">${esc(label)}</span><span class="meta-val">${esc(value)}</span></div>`;

  // The document-title band already draws a rule under itself; adding the usual
  // dashed separator too prints as a double line on the roll.
  const metaTopRule = cfg.documentTitle ? '' : '<hr />';

  const billLines = [
    metaRow('Bill No', bill.invoiceNumber),
    bill.parentInvoiceNumber ? metaRow('Add-on to', bill.parentInvoiceNumber) : '',
    metaRow('Date', formatDateTime(bill.createdAt)),
  ].join('');

  const patientLines = cfg.showPatientBlock
    ? [
        patient.name ? metaRow('Patient', patient.name) : null,
        patient.age !== null && patient.age !== undefined ? metaRow('Age', String(patient.age)) : null,
        patient.phone ? metaRow('Contact', patient.phone) : null,
        patient.address ? metaRow('Address', patient.address) : null,
        patient.doctorName ? metaRow('Doctor', patient.doctorName) : null,
      ]
        .filter(Boolean)
        .join('')
    : '';

  const totalLine = (label: string, value: string, bold = false) =>
    `<tr class="${bold ? 'grand' : ''}"><td>${esc(label)}</td><td class="num">${esc(value)}</td></tr>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${esc(bill.invoiceNumber)}</title>
<style>
  @page { size: 80mm auto; margin: 4mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    font-size: 11px;
    color: #000;
    width: 72mm;
  }
  .center { text-align: center; }
  .left { text-align: left; }
  .logo { max-width: 40mm; max-height: 18mm; margin: 0 auto 4px; display: block; }
  .logo-left { margin: 0 0 4px; }
  /* Thermal paper renders greys as dither noise, so the header gets its
     hierarchy from size, weight and letter-spacing only — never from colour. */
  .shop-name { font-size: 16px; font-weight: 700; letter-spacing: 0.6px; line-height: 1.2; }
  .tagline { font-size: 9px; font-style: italic; margin-top: 1px; }
  .shop-line { font-size: 10px; line-height: 1.35; }
  .shop-compliance { font-size: 9px; font-weight: 600; letter-spacing: 0.2px; }
  .doc-title {
    margin: 6px 0 0;
    padding: 2px 0;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 2px;
    border-top: 1px solid #000;
    border-bottom: 1px solid #000;
  }
  hr { border: none; border-top: 1px dashed #000; margin: 6px 0; }
  hr.solid { border-top: 1px solid #000; }
  .bill-meta { font-size: 10px; }
  .meta-line { display: flex; gap: 6px; line-height: 1.4; }
  .meta-key { flex: 0 0 17mm; font-weight: 600; }
  .meta-val { flex: 1; word-break: break-word; }
  table { width: 100%; border-collapse: collapse; }
  th { font-size: 10px; text-align: left; padding: 2px 0; }
  td { font-size: 10px; padding: 1px 0; vertical-align: top; }
  .num { text-align: right; white-space: nowrap; padding-left: 4px; }
  .name { word-break: break-word; }
  .meta-row td.meta { font-size: 8px; color: #444; padding-bottom: 3px; }
  .grand td { font-size: 13px; font-weight: 700; padding-top: 3px; }
  .savings { font-size: 10px; font-style: italic; }
  .footer { font-size: 10px; margin-top: 8px; }
</style>
</head>
<body>
  <div class="${cfg.alignment === 'left' ? 'left' : 'center'}">
    ${
      cfg.showLogo && shop.logoBase64
        ? `<img class="logo${cfg.alignment === 'left' ? ' logo-left' : ''}" src="${esc(shop.logoBase64)}" alt="" />`
        : ''
    }
    <div class="shop-name">${esc(shop.name)}</div>
    ${cfg.tagline ? `<div class="tagline">${esc(cfg.tagline)}</div>` : ''}
    ${shopLines}
    ${complianceLines}
    ${cfg.documentTitle ? `<div class="doc-title">${esc(cfg.documentTitle)}</div>` : ''}
  </div>

  ${metaTopRule}
  <div class="bill-meta">
    ${billLines}
    ${patientLines}
  </div>
  <hr />

  <table>
    <thead>
      <tr>
        <th>Item</th>
        <th class="num">Qty</th>
        <th class="num">Rate</th>
        <th class="num">Amount</th>
      </tr>
    </thead>
    <tbody>${itemRows}</tbody>
  </table>

  <hr />

  <table>
    ${totalLine('Total MRP', formatPaise(totals.mrpTotalPaise))}
    ${totalLine('Discount / Savings', formatPaise(discountPaise))}
    ${totalLine('Taxable Amount', formatPaise(totals.taxableTotalPaise))}
    ${totalLine(
      `CGST (${gstRatePercent(totals.cgstTotalPaise, totals.taxableTotalPaise)}%)`,
      formatPaise(totals.cgstTotalPaise),
    )}
    ${totalLine(
      `SGST (${gstRatePercent(totals.sgstTotalPaise, totals.taxableTotalPaise)}%)`,
      formatPaise(totals.sgstTotalPaise),
    )}
  </table>
  <hr class="solid" />
  <table>
    ${totalLine('TOTAL', formatPaise(totals.totalPaise), true)}
  </table>

  ${
    discountPaise > 0
      ? `<div class="center savings">You saved ${esc(formatPaise(discountPaise))} on this bill!</div>`
      : ''
  }

  ${cfg.footerNote ? `<hr />\n  <div class="center footer">${esc(cfg.footerNote)}</div>` : ''}
</body>
</html>`;
}
