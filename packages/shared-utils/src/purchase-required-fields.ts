/**
 * The one definition of which purchase-invoice fields must be present before a line can be
 * imported, whatever its source (PDF, CSV, Excel, or typed by hand with "+ New medicine").
 *
 * Two entry points because "blank" and "zero" differ for GST: a parser must look at the raw cell
 * text (blank cell vs an explicit 0), while the Review/Confirm gates only see numbers.
 */

export const PURCHASE_HEADER_REQUIRED = [
  { key: 'supplierName', label: 'Supplier name' },
  { key: 'billNo', label: 'Bill number' },
  { key: 'billDate', label: 'Bill date' },
] as const;

export const PURCHASE_LINE_REQUIRED = [
  { key: 'productName', label: 'Medicine name' },
  { key: 'hsnCode', label: 'HSN code' },
  { key: 'batchNo', label: 'Batch number' },
  { key: 'expDate', label: 'Expiry date' },
  { key: 'quantity', label: 'Quantity' },
  { key: 'mrp', label: 'MRP' },
  { key: 'purchaseRate', label: 'Purchase rate' },
  { key: 'gstRate', label: 'GST rate' },
] as const;

export type PurchaseHeaderRequiredKey = (typeof PURCHASE_HEADER_REQUIRED)[number]['key'];
export type PurchaseLineRequiredKey = (typeof PURCHASE_LINE_REQUIRED)[number]['key'];

import { resolveLineGst } from './purchase-gst.js';

const PLACEHOLDER_BATCH = /^unknown$/i;
const PLACEHOLDER_EXPIRY = new Set(['1970-01-01', '0000-00-00']);

export function isUsableBatchNumber(value: string | null | undefined): boolean {
  const text = (value ?? '').trim();
  return text.length > 0 && !PLACEHOLDER_BATCH.test(text);
}

export function isUsableExpiryText(value: string | null | undefined): boolean {
  const text = (value ?? '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && !PLACEHOLDER_EXPIRY.has(text);
}

function blank(value: string | null | undefined): boolean {
  return (value ?? '').trim() === '';
}

function positiveNumber(value: string | null | undefined): boolean {
  if (blank(value)) return false;
  const n = Number(String(value).replace(/,/g, '').trim());
  return Number.isFinite(n) && n > 0;
}

/** Raw cell text for one line, exactly as it appeared in the file (nothing coerced). */
export interface RawPurchaseLine {
  productName?: string | null;
  hsnCode?: string | null;
  batchNo?: string | null;
  /** Already normalised to YYYY-MM-DD by the parser; blank when the source date was unusable. */
  expDate?: string | null;
  quantity?: string | null;
  mrp?: string | null;
  purchaseRate?: string | null;
  /** CGST%, SGST% and IGST% raw cells; at least one must be non-blank. An explicit 0 counts. */
  cgstPercent?: string | null;
  sgstPercent?: string | null;
  igstPercent?: string | null;
  /** A single combined "GST %" cell; counts as a GST rate when the three above are blank. */
  gstPercent?: string | null;
}

export function missingRequiredFieldsRaw(raw: RawPurchaseLine): PurchaseLineRequiredKey[] {
  const missing: PurchaseLineRequiredKey[] = [];
  if (blank(raw.productName)) missing.push('productName');
  if (blank(raw.hsnCode)) missing.push('hsnCode');
  if (!isUsableBatchNumber(raw.batchNo)) missing.push('batchNo');
  if (!isUsableExpiryText(raw.expDate)) missing.push('expDate');
  if (!positiveNumber(raw.quantity)) missing.push('quantity');
  if (!positiveNumber(raw.mrp)) missing.push('mrp');
  if (blank(raw.purchaseRate) || !Number.isFinite(Number(String(raw.purchaseRate).replace(/,/g, '')))) {
    missing.push('purchaseRate');
  }
  if (resolveLineGst(raw).type === 'MISSING') missing.push('gstRate');
  return missing;
}

/** A line as the Review screen / Confirm gate holds it (numbers, paise). GST is not checked here:
 *  by this point a blank rate has already become a number, and the REVIEW_REQUIRED status that
 *  the parser (or the manual-add flow) set is what keeps it visible. */
export interface ReviewedPurchaseLine {
  productName: string;
  hsnCode: string | null | undefined;
  batchNo: string;
  expDate: string;
  quantity: number;
  mrpPaise: number;
  purchaseCostPaise: number | null;
}

export function missingRequiredFields(
  item: ReviewedPurchaseLine,
): Exclude<PurchaseLineRequiredKey, 'gstRate'>[] {
  const missing: Exclude<PurchaseLineRequiredKey, 'gstRate'>[] = [];
  if (blank(item.productName)) missing.push('productName');
  if (blank(item.hsnCode)) missing.push('hsnCode');
  if (!isUsableBatchNumber(item.batchNo)) missing.push('batchNo');
  if (!isUsableExpiryText(item.expDate)) missing.push('expDate');
  if (!(item.quantity > 0)) missing.push('quantity');
  if (!(item.mrpPaise > 0)) missing.push('mrp');
  if (item.purchaseCostPaise == null) missing.push('purchaseRate');
  return missing;
}

export function requiredFieldLabel(key: PurchaseLineRequiredKey): string {
  return PURCHASE_LINE_REQUIRED.find((field) => field.key === key)?.label ?? key;
}
