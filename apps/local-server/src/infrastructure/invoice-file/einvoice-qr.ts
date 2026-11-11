/**
 * GST e-invoice QR (docs/domain/purchase-qr-import.md).
 *
 * The QR is a signed token (JWT) whose payload carries only invoice-header data. It holds no
 * medicine lines, so it can prefill / cross-check a header but never replace a file import.
 * The signature is NOT verified (needs the NIC certificate) — every value is an unverified hint.
 */

export interface EInvoiceQr {
  sellerGstin: string;
  buyerGstin: string;
  billNo: string;
  /** ISO date (YYYY-MM-DD) or '' when the QR date was unreadable. */
  billDate: string;
  /** Integer paise; 0 when absent. */
  totalPaise: number;
  /** 0 when absent. */
  itemCount: number;
  irn: string;
}

/** Hard cap on what we will even try to parse. A real e-invoice QR is ~1.5-3 KB. */
export const MAX_QR_TEXT_LENGTH = 4096;

const GSTIN_SHAPE = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/;

function decodeBase64Url(segment: string): string | null {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(segment)) return null;
  try {
    return Buffer.from(segment.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  } catch {
    return null;
  }
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** A QR is untrusted text that ends up in the header and warnings, so every free-text value is capped. */
const MAX_FIELD_LENGTH = 64;

function str(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value).trim().slice(0, MAX_FIELD_LENGTH)
    : '';
}

function gstin(value: unknown): string {
  const text = str(value).toUpperCase();
  return GSTIN_SHAPE.test(text) ? text : '';
}

/** `dd/mm/yyyy` (or dd-mm-yyyy) to ISO; '' when not a real calendar date. */
export function eInvoiceDateToIso(value: string): string {
  const match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value.trim());
  if (!match) return '';
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return '';
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function toPaise(value: unknown): number {
  const number = typeof value === 'number' ? value : Number(str(value).replace(/,/g, ''));
  return Number.isFinite(number) && number > 0 ? Math.round(number * 100) : 0;
}

function toCount(value: unknown): number {
  const number = Number(str(value));
  return Number.isInteger(number) && number > 0 ? number : 0;
}

/** Returns the invoice data from a QR string, or null for anything that is not an e-invoice QR. */
export function parseEInvoiceQr(text: string | null | undefined): EInvoiceQr | null {
  if (!text) return null;
  const raw = text.trim();
  if (!raw || raw.length > MAX_QR_TEXT_LENGTH) return null;

  let payload: Record<string, unknown> | null = null;
  const segments = raw.split('.');
  if (segments.length === 3) {
    const decoded = decodeBase64Url(segments[1]!);
    payload = decoded ? parseJsonObject(decoded) : null;
  } else if (raw.startsWith('{')) {
    payload = parseJsonObject(raw);
  }
  if (!payload) return null;

  // Signed tokens nest the invoice under `data`, as a JSON string or an object.
  let data: Record<string, unknown> | null = payload;
  if ('data' in payload) {
    const inner = payload.data;
    data =
      typeof inner === 'string'
        ? parseJsonObject(inner)
        : inner !== null && typeof inner === 'object' && !Array.isArray(inner)
          ? (inner as Record<string, unknown>)
          : null;
  }
  if (!data) return null;

  const sellerGstin = gstin(data.SellerGstin);
  const billNo = str(data.DocNo);
  // Not an e-invoice QR unless it names a seller and an invoice number.
  if (!sellerGstin || !billNo) return null;

  return {
    sellerGstin,
    buyerGstin: gstin(data.BuyerGstin),
    billNo,
    billDate: eInvoiceDateToIso(str(data.DocDt)),
    totalPaise: toPaise(data.TotInvVal),
    itemCount: toCount(data.ItemCnt),
    irn: str(data.Irn),
  };
}

export interface QrComparison {
  /** Header fields the parser left blank that the QR can fill. */
  fill: { billNo?: string; billDate?: string; supplierGst?: string; buyerGst?: string; grandTotalPaise?: number };
  /** Human-readable differences. Warnings only — they never block Confirm. */
  warnings: string[];
}

function normBill(value: string): string {
  return value.trim().toUpperCase();
}

/**
 * Fill-blanks-only merge plus mismatch warnings (business rules 2 and 3).
 * `parsed` is what the file parser found; `shopGstin` is the importing shop's own GSTIN.
 */
export function compareQrWithParsed(
  qr: EInvoiceQr,
  parsed: {
    billNo: string;
    billDate: string;
    supplierGst: string;
    buyerGst: string;
    grandTotalPaise: number;
    itemCount: number;
  },
  shopGstin: string | null,
): QrComparison {
  const fill: QrComparison['fill'] = {};
  const warnings: string[] = [];

  if (!parsed.billNo.trim()) fill.billNo = qr.billNo;
  else if (normBill(parsed.billNo) !== normBill(qr.billNo)) {
    warnings.push(`QR bill number ${qr.billNo} differs from the invoice (${parsed.billNo}).`);
  }

  if (!parsed.billDate.trim() && qr.billDate) fill.billDate = qr.billDate;
  else if (qr.billDate && parsed.billDate.trim() && parsed.billDate.trim() !== qr.billDate) {
    warnings.push(`QR bill date ${qr.billDate} differs from the invoice (${parsed.billDate}).`);
  }

  if (!parsed.supplierGst.trim()) fill.supplierGst = qr.sellerGstin;
  else if (parsed.supplierGst.trim().toUpperCase() !== qr.sellerGstin) {
    warnings.push(`QR supplier GSTIN ${qr.sellerGstin} differs from the invoice (${parsed.supplierGst}).`);
  }

  if (!parsed.buyerGst.trim() && qr.buyerGstin) fill.buyerGst = qr.buyerGstin;

  if (qr.totalPaise > 0) {
    if (parsed.grandTotalPaise <= 0) fill.grandTotalPaise = qr.totalPaise;
    else if (parsed.grandTotalPaise !== qr.totalPaise) {
      warnings.push(
        `QR total ${(qr.totalPaise / 100).toFixed(2)} differs from the invoice total ${(parsed.grandTotalPaise / 100).toFixed(2)}.`,
      );
    }
  }

  if (qr.itemCount > 0 && parsed.itemCount > 0 && qr.itemCount !== parsed.itemCount) {
    warnings.push(`QR lists ${qr.itemCount} items but ${parsed.itemCount} were read from the invoice.`);
  }

  if (qr.buyerGstin && shopGstin && shopGstin.trim().toUpperCase() !== qr.buyerGstin) {
    warnings.push('QR buyer GSTIN does not match this pharmacy — the invoice may be for another business.');
  }

  return { fill, warnings };
}
