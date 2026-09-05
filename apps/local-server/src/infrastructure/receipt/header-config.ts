// The shape of the printed invoice/receipt header, as configured per shop in
// Shop Settings and persisted in `shops.receipt_header_json` (migration 024).
//
// Both renderers read this: invoice-pdf.ts (A4) and receipt-html.ts (80mm roll).
// Neither of them decides what to show — everything that can be hidden, retitled
// or re-aligned lives here, so the two documents can never drift apart on which
// lines the operator asked for.
//
// Identity values themselves (name, address, phone, GST, drug licence, logo) stay
// on the `shops` row where the rest of the app reads them; this config only adds
// the extra print-only lines and the show/hide + alignment switches.

export type ReceiptHeaderAlignment = 'left' | 'center';

export interface ReceiptHeaderConfig {
  /** Short line under the shop name, e.g. "Your neighbourhood pharmacy". */
  tagline: string | null;
  email: string | null;
  website: string | null;
  /** Document title printed in the header band, e.g. "TAX INVOICE". */
  documentTitle: string | null;
  /** Closing line at the bottom of the receipt/invoice. */
  footerNote: string | null;
  alignment: ReceiptHeaderAlignment;
  showLogo: boolean;
  showAddress: boolean;
  showPhone: boolean;
  showEmail: boolean;
  showWebsite: boolean;
  showGst: boolean;
  showDrugLicense: boolean;
  /** The bill/patient meta grid under the identity band. */
  showPatientBlock: boolean;
}

// Defaults reproduce today's printed output plus the document title, so a shop
// that never opens the new settings section sees the same lines it saw before —
// only laid out with the new design.
export const DEFAULT_RECEIPT_HEADER: ReceiptHeaderConfig = {
  tagline: null,
  email: null,
  website: null,
  documentTitle: 'TAX INVOICE',
  footerNote: 'Thank You! Visit Again.',
  // The reference pharmacy bill stacks the identity block on the left; a shop
  // that prefers it centred still switches this in Shop Settings.
  alignment: 'left',
  showLogo: true,
  showAddress: true,
  showPhone: true,
  showEmail: true,
  showWebsite: true,
  showGst: true,
  showDrugLicense: true,
  showPatientBlock: true,
};

function text(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLength);
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Normalizes anything read out of `receipt_header_json` into a complete config.
 *
 * Deliberately total: a missing column, malformed JSON, a field added by a newer
 * version, or a half-written document all resolve to the defaults rather than
 * throwing. A bad settings row must never make a bill unprintable.
 */
export function parseReceiptHeader(raw: string | null | undefined): ReceiptHeaderConfig {
  if (!raw) return { ...DEFAULT_RECEIPT_HEADER };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_RECEIPT_HEADER };
  }
  if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_RECEIPT_HEADER };

  const source = parsed as Record<string, unknown>;
  const alignment = source.alignment === 'left' || source.alignment === 'center' ? source.alignment : DEFAULT_RECEIPT_HEADER.alignment;

  return {
    tagline: text(source.tagline, 120),
    email: text(source.email, 200),
    website: text(source.website, 200),
    // `documentTitle` and `footerNote` are nullable on purpose: an operator who
    // clears the field means "print nothing there", which is why an empty string
    // is not replaced by the default.
    documentTitle: 'documentTitle' in source ? text(source.documentTitle, 60) : DEFAULT_RECEIPT_HEADER.documentTitle,
    footerNote: 'footerNote' in source ? text(source.footerNote, 200) : DEFAULT_RECEIPT_HEADER.footerNote,
    alignment,
    showLogo: flag(source.showLogo, DEFAULT_RECEIPT_HEADER.showLogo),
    showAddress: flag(source.showAddress, DEFAULT_RECEIPT_HEADER.showAddress),
    showPhone: flag(source.showPhone, DEFAULT_RECEIPT_HEADER.showPhone),
    showEmail: flag(source.showEmail, DEFAULT_RECEIPT_HEADER.showEmail),
    showWebsite: flag(source.showWebsite, DEFAULT_RECEIPT_HEADER.showWebsite),
    showGst: flag(source.showGst, DEFAULT_RECEIPT_HEADER.showGst),
    showDrugLicense: flag(source.showDrugLicense, DEFAULT_RECEIPT_HEADER.showDrugLicense),
    showPatientBlock: flag(source.showPatientBlock, DEFAULT_RECEIPT_HEADER.showPatientBlock),
  };
}

export function serializeReceiptHeader(config: ReceiptHeaderConfig): string {
  return JSON.stringify(config);
}

/** The identity fields the header lines are built from — the `shops` columns. */
export interface HeaderShopIdentity {
  address: string | null;
  phone: string | null;
  gstNumber: string | null;
  drugLicenseNumber: string | null;
}

export interface HeaderLines {
  /** "Store Address : … CONTACT NO:-…" — one sentence, as on the reference bill. */
  address: string;
  /** Email/website, joined — they have no place on the reference bill's lines. */
  contact: string;
  /** "Drug License Number : …, GST : …" */
  compliance: string;
}

function join(parts: Array<string | null | undefined>, separator: string): string {
  return parts.filter((part): part is string => Boolean(part && part.trim())).join(separator);
}

/**
 * Builds the three identity lines of the printed header from the shop row and
 * its config. Both A4 renderers (PDF and HTML) call this, so the wording and the
 * show/hide toggles can only ever be changed in one place.
 */
export function buildHeaderLines(shop: HeaderShopIdentity, cfg: ReceiptHeaderConfig): HeaderLines {
  return {
    address: join(
      [
        cfg.showAddress && shop.address ? `Store Address : ${shop.address}` : null,
        cfg.showPhone && shop.phone ? `CONTACT NO:-${shop.phone}` : null,
      ],
      ' ',
    ),
    contact: join([cfg.showEmail ? cfg.email : null, cfg.showWebsite ? cfg.website : null], '   •   '),
    compliance: join(
      [
        cfg.showDrugLicense && shop.drugLicenseNumber ? `Drug License Number : ${shop.drugLicenseNumber}` : null,
        cfg.showGst && shop.gstNumber ? `GST : ${shop.gstNumber}` : null,
      ],
      ', ',
    ),
  };
}
