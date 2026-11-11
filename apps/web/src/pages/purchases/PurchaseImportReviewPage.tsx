import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { formatPaise, missingRequiredFields, saleRateAboveMrp } from '@retail-pos/shared-utils';
import {
  confirmPurchaseInvoice,
  confirmUploadedPurchase,
  getPurchaseInvoice,
  searchProducts,
  updatePurchaseInvoiceItems,
  type ProductSearchResult,
  type PurchaseBaseUnit,
  type PurchaseInvoiceItemView,
  type PurchaseInvoiceView,
  type PurchaseItemPatch,
  type PurchaseUnit,
} from '../../api/pos-api.js';
import { ApiError } from '../../api/client.js';
import { getAccessToken } from '../../lib/session.js';
import { SaleRateEditor } from '../../components/SaleRateEditor.js';
import {
  deriveStripPricing,
  gstFactor,
  isStripTabletRow,
  isUsableBatch,
  isUsableExpiry,
  lineProfitPaise,
  lineSalesPaise,
  recalcLineAmounts,
  rowFieldIssues,
  batchExpiryConflicts,
  totalGstRatePercent,
  type FieldIssue,
  type IssueField,
  type SaleRateUnit,
} from '../../lib/purchase-line.js';
import { IconCheck, IconPencil } from '../../components/ActionIcons.js';
import { ProductQrLabel } from '../../components/ProductQrLabel.js';
import { TooltipButton } from '../../components/TooltipButton.js';

const PAGE_SIZE = 10;

/** How the typed Purchase Cost on a row is interpreted — UI-only, never sent to the server.
 *  'FLAT' stores it as typed; 'NET' treats it as GST-inclusive and divides out the row's
 *  CGST+SGST before storing, mirroring the existing per-row Sale-Rate-unit toggle pattern. */
type RateBasis = 'FLAT' | 'NET';
const DEFAULT_RATE_BASIS: RateBasis = 'FLAT';

/** The grid columns a reviewer can show via the "Columns" button, persisted per browser (a UI
 *  convenience, not shared state — see apps/web/src/lib/theme.ts for the same localStorage
 *  pattern). The always-visible core is S No, Product Name, Match, MRP, Purchase Rate, Quantity,
 *  Sale Rate, Tablets / strip and Actions (which holds the Edit/Done toggle, plus an Accept
 *  checkbox on rows still needing review) — in that column order. S No through Purchase Rate
 *  still follows the printed supplier invoice's own layout (S No, HSN, Product, Batch, Exp, MRP,
 *  their rate — our Purchase Rate); Sale Rate — what WE charge, which never appears on a
 *  supplier's bill — sits right after Quantity (v6) rather than at the end, so the reviewer's own
 *  price decision is visible without scrolling past every invoice-matching column; Tablet Price,
 *  Profit and Margin (everything else derived from Sale Rate) stay grouped at the very end. HSN
 *  Code, Batch No. and Exp. Date rarely change on a given invoice and moved from always-visible to
 *  optional once the GST/MRP columns alongside them made the table wide, but (v6) default back to
 *  visible — same for Amount, Taxable Amount, IGST % and IGST Amt — to match a reference vendor
 *  invoice layout; reopen/hide any of them via Columns per invoice. Purchase total and Sales total
 *  also default to visible (so the headline financial figures are on screen without an extra
 *  click); Profit and Margin default to hidden — they're rounding-sensitive (see
 *  lineSalesPaise() in purchase-line.ts) and easier to misread as "wrong" at a glance than the two
 *  totals they're derived from. Everything else here also defaults to hidden, including the
 *  catalog-snapshot fields (SKU/Pack/GST %/Pharmacy), which replaced the old "Invoice details"
 *  accordion — every field on this screen now lives in a real column, either always-visible or
 *  opt-in via Columns; there is no hidden drawer any more. All four totals/margin figures are
 *  read-only derived totals also shown in the footer row (the three totals), so hiding them hides
 *  nothing. */
type OptionalColumn =
  | 'free'
  | 'scheme'
  | 'schPercent'
  | 'discPercent'
  | 'margin'
  | 'barcode'
  | 'hsnCode'
  | 'batchNo'
  | 'expDate'
  | 'purchaseUnit'
  | 'baseUnit'
  | 'tabletPrice'
  | 'purchaseTotal'
  | 'salesTotal'
  | 'profit'
  | 'gstPercent'
  | 'gstAmount'
  | 'cgstPercent'
  | 'sgstPercent'
  | 'cgstAmount'
  | 'sgstAmount'
  | 'taxType'
  | 'igstPercent'
  | 'igstAmount'
  | 'amount'
  | 'taxableAmount'
  | 'sku'
  | 'catalogPack'
  | 'catalogGstPercent'
  | 'pharmacy';

const OPTIONAL_COLUMNS: Array<{ key: OptionalColumn; label: string }> = [
  { key: 'barcode', label: 'Barcode' },
  { key: 'hsnCode', label: 'HSN Code' },
  { key: 'batchNo', label: 'Batch No.' },
  { key: 'expDate', label: 'Exp. Date' },
  { key: 'free', label: 'Free' },
  { key: 'purchaseUnit', label: 'Purchase Unit' },
  { key: 'baseUnit', label: 'Base Unit' },
  { key: 'amount', label: 'Amount' },
  { key: 'taxableAmount', label: 'Taxable Amount' },
  { key: 'gstPercent', label: 'GST %' },
  { key: 'gstAmount', label: 'GST Amt' },
  { key: 'cgstPercent', label: 'CGST %' },
  { key: 'sgstPercent', label: 'SGST %' },
  { key: 'cgstAmount', label: 'CGST Amt' },
  { key: 'sgstAmount', label: 'SGST Amt' },
  { key: 'taxType', label: 'Tax Type' },
  { key: 'igstPercent', label: 'IGST %' },
  { key: 'igstAmount', label: 'IGST Amt' },
  { key: 'tabletPrice', label: 'Tablet Price' },
  { key: 'scheme', label: 'Scheme' },
  { key: 'schPercent', label: 'Sch %' },
  { key: 'discPercent', label: 'Disc %' },
  { key: 'sku', label: 'SKU' },
  { key: 'catalogPack', label: 'Pack' },
  { key: 'catalogGstPercent', label: 'GST % (catalog)' },
  { key: 'pharmacy', label: 'Pharmacy' },
  { key: 'purchaseTotal', label: 'Purchase total (incl. GST)' },
  { key: 'salesTotal', label: 'Sales total (incl. GST)' },
  { key: 'profit', label: 'Profit' },
  { key: 'margin', label: 'Margin' },
];

// v2: the default flipped from "all on" to "all off", so a v1 value saved while everything was
// visible must not be read back. v3: Purchase total / Sales total / Profit / Margin flipped back
// to default-visible (the rest stay default-hidden). v4: Profit and Margin flipped back to
// default-hidden again — the user found their rounding-sensitive values confusing until the
// underlying Sales Total rounding issue was fixed (see lineSalesPaise() in purchase-line.ts;
// a second, separate per-strip-GST-rounding-then-multiply bug in the same function was found
// and fixed later, computing GST once on the line's total instead — see the gotcha in
// .claude/CLAUDE.md). Purchase total and Sales total stay default-visible. v5: HSN Code / Batch No. / Exp. Date moved
// from always-visible columns to optional ones (default hidden), and Tax Type / IGST % / IGST Amt
// were added (also default hidden) — a v4 value has no entries for any of these six keys, so they
// fall back to loadVisibleColumns()'s defaults either way, but the key is still bumped per this
// file's established convention. v6: HSN Code / Batch No. / Exp. Date / Amount / Taxable Amount /
// IGST % / IGST Amt flipped to default-visible (joining Purchase total / Sales total), to match a
// reference vendor-invoice layout the user circled; Sale Rate and Sales total also moved earlier
// in column order, from the very end to right after Quantity (see OPTIONAL_COLUMNS comment and
// the <thead>/ReviewRow/<tfoot> column order below). Bumped each time so a value saved under the
// old default doesn't mask the new one for existing users. v7: one combined GST % / GST Amt pair
// (CGST + SGST + IGST, whichever the row carries) replaces the default-visible IGST % / IGST Amt;
// the separate CGST/SGST/IGST columns stay available but default hidden. Tax Type is default-visible
// so a single-rate invoice can be flipped from in-state to IGST.
const COLUMNS_STORAGE_KEY = 'pos.purchaseReview.columns.v7';
const DEFAULT_VISIBLE_COLUMNS: OptionalColumn[] = [
  'hsnCode',
  'batchNo',
  'expDate',
  'amount',
  'taxableAmount',
  'gstPercent',
  'gstAmount',
  'taxType',
  'purchaseTotal',
  'salesTotal',
];

function loadVisibleColumns(): Record<OptionalColumn, boolean> {
  const defaults = Object.fromEntries(
    OPTIONAL_COLUMNS.map((c) => [c.key, DEFAULT_VISIBLE_COLUMNS.includes(c.key)]),
  ) as Record<OptionalColumn, boolean>;
  try {
    const raw = localStorage.getItem(COLUMNS_STORAGE_KEY);
    if (!raw) return defaults;
    const saved = JSON.parse(raw) as Partial<Record<OptionalColumn, boolean>>;
    return { ...defaults, ...saved };
  } catch {
    return defaults;
  }
}

// Starting values for fields the PDF never carries — purchase unit/base
// unit/pack size — before a reviewer corrects them against the real
// invoice/product. Matching (matchStatus/productId/matchedProduct) is no
// longer defaulted here: it comes straight from the backend's name-based
// catalog match, and is only overridden by an explicit user choice in the
// review UI (see the match picker in ReviewRow).
const DEFAULT_PURCHASE_UNIT: PurchaseUnit = 'STRIP';
const DEFAULT_BASE_UNIT: PurchaseBaseUnit = 'TABLET';
const DEFAULT_PACK_SIZE = 1;
// Most strips in this catalog are 10 tablets. Pre-filling it lets a STRIP +
// TABLET row confirm without a manual edit; the reviewer can still change it
// (12, 20, ...) before Confirm, and that edit is what gets imported.
const DEFAULT_STRIP_PACK_SIZE = 10;

const PURCHASE_UNITS: PurchaseUnit[] = ['STRIP', 'BOTTLE', 'BOX', 'TUBE', 'SACHET', 'UNIT'];
const PURCHASE_BASE_UNITS: PurchaseBaseUnit[] = ['TABLET', 'ML', 'G', 'CAPSULE', 'UNIT'];

interface PurchaseImportReviewPageProps {
  /** Parsed bill held in the browser. Upload did not write it. */
  pending: { file: File; view: PurchaseInvoiceView } | null;
  /** An invoice already stored (confirmed, or an older draft). */
  savedImportId: string | null;
  onBack: () => void;
  onConfirmed: (importId: string) => void;
}

function rupees(paise: number | null | undefined): string {
  if (paise == null) return '';
  return (paise / 100).toFixed(2);
}

// isStripTabletRow, deriveStripPricing, lineSalesPaise, lineProfitPaise and recalcLineAmounts live
// in lib/purchase-line.ts (pure, unit-tested). Which unit a strip/tablet row's "Sale Rate" was
// quoted in is a per-row reviewer choice — the PDF parser can't know it.
const DEFAULT_SALE_RATE_UNIT: SaleRateUnit = 'STRIP';

/** A row is either intrastate (CGST+SGST) or interstate (IGST) — never both at once. Unlike
 *  saleRateUnits (a fixed default, since the PDF never states a unit), the tax type has a real
 *  signal in the data: the PDF parser already detects an "IGST layout" invoice and fills
 *  igstPercent, zeroing cgstPercent/sgstPercent (see pdf-to-text-parser.ts). So the default here
 *  is derived from the row itself — igstPercent > 0 means IGST — not a fixed constant, with the
 *  reviewer able to override it per row via the Tax Type column when the parser gets it wrong. */
type TaxType = 'CGST_SGST' | 'IGST';

function rowTaxType(item: PurchaseInvoiceItemView, overrides: Record<string, TaxType>): TaxType {
  return overrides[item.id] ?? (item.igstPercent > 0 ? 'IGST' : 'CGST_SGST');
}

function withImportDefaults(item: PurchaseInvoiceItemView): PurchaseInvoiceItemView {
  // Unit fields must be resolved to their defaults *before* checking whether
  // this is a strip/tablet row — a freshly-parsed line always arrives with
  // purchaseUnit/baseUnit null (the PDF parser never infers them), so
  // checking isStripTabletRow() against the raw item always read `false`
  // and the pack-size default below never fired for any fresh import.
  const purchaseUnit = item.purchaseUnit ?? DEFAULT_PURCHASE_UNIT;
  const baseUnit = item.baseUnit ?? DEFAULT_BASE_UNIT;
  const strip = isStripTabletRow({ purchaseUnit, baseUnit });
  // A strip row must not inherit pack size 1 — that default means "not
  // entered" (packSize is never a PDF-parsed value, only ever a UI/system
  // default or a reviewer edit — see the file-level comment above). It
  // defaults to 10 (the common strip size) instead, so the row is
  // import-ready without a manual edit; the reviewer can still change it.
  // A row saved earlier under the old `1` placeholder is treated the same
  // way — `1` was never something a reviewer typed on purpose here, it was
  // the previous default leaking onto strip rows.
  const packSize = strip
    ? (item.packSize == null || item.packSize === DEFAULT_PACK_SIZE ? DEFAULT_STRIP_PACK_SIZE : item.packSize)
    : (item.packSize ?? DEFAULT_PACK_SIZE);
  // The backend already resolved matching against the catalog: MATCHED (one
  // unique existing product), UNMATCHED + candidates (an ambiguous name the
  // reviewer must resolve below), or UNMATCHED + no candidates (genuinely no
  // existing product — safe to default straight to NEW so Confirm doesn't
  // wait on a decision that has only one possible answer). Never override an
  // ambiguous UNMATCHED row here — that's exactly the bug this replaces:
  // silently treating "which of several existing products is this?" as "none
  // of them" mints a duplicate product on every re-import.
  const noCandidates = item.matchStatus === 'UNMATCHED' && item.matchCandidates.length === 0;
  // A fresh strip/tablet row (never edited/saved — unitSellingPricePaise is still null) gets its
  // Tablet Price derived from Sale Rate up front, so the first render already shows the correct
  // per-tablet figure instead of the raw Sale Rate. A row reloaded from a saved draft that already
  // has a value here keeps it untouched — we can't know retroactively which unit it was derived
  // from, and it was presumably already correct or already reviewed.
  const derived =
    strip && item.unitSellingPricePaise == null ? deriveStripPricing({ ...item, packSize }, DEFAULT_SALE_RATE_UNIT) : null;
  return {
    ...item,
    matchStatus: noCandidates ? 'NEW' : item.matchStatus,
    productId: noCandidates ? null : item.productId,
    purchaseUnit,
    baseUnit,
    packSize,
    unitSellingPricePaise: derived ? derived.unitSellingPricePaise : item.unitSellingPricePaise,
    sellingPricePaise: derived ? derived.sellingPricePaise : (item.sellingPricePaise ?? item.mrpPaise),
    baseQuantity: packSize != null ? item.quantity * packSize : null,
  };
}

/** Margin % on the line, computed and displayed only — never sent to the server (same rule as
 *  the existing Profit column). `sellingPricePaise` and `purchaseCostPaise` are both ex-GST
 *  (docs/domain/gst-on-top-pricing.md) and already the same per-strip/per-unit basis, so no
 *  conversion is needed any more before comparing them — unlike before this change. */
function marginPercent(item: PurchaseInvoiceItemView): number | null {
  if (item.sellingPricePaise == null || item.sellingPricePaise <= 0 || item.purchaseCostPaise == null) return null;
  const exGstSellingPricePaise = item.sellingPricePaise;
  return ((exGstSellingPricePaise - item.purchaseCostPaise) / exGstSellingPricePaise) * 100;
}

/** A blank row for the reviewer to fill in by hand — see the "+ New medicine" button. Starts in
 *  NEW-match state (free-typed product name) until the medicine typeahead resolves it to an
 *  existing product. sNo continues the existing sequence; the server re-assigns it on save for
 *  the saved-draft path, but a unique local value avoids key collisions until then. */
function blankManualItem(nextSno: number): PurchaseInvoiceItemView {
  return {
    id: crypto.randomUUID(),
    sNo: nextSno,
    hsnCode: null,
    productName: '',
    batchNo: '',
    expDate: '',
    mrpPaise: 0,
    saleRatePaise: 0,
    purchaseCostPaise: null,
    sellingPricePaise: null,
    unitSellingPricePaise: null,
    quantity: 1,
    purchaseUnit: DEFAULT_PURCHASE_UNIT,
    packSize: DEFAULT_PACK_SIZE,
    baseUnit: DEFAULT_BASE_UNIT,
    baseQuantity: DEFAULT_PACK_SIZE,
    amountPaise: 0,
    taxablePaise: 0,
    cgstPercent: 0,
    cgstPaise: 0,
    sgstPercent: 0,
    sgstPaise: 0,
    igstPercent: 0,
    igstPaise: 0,
    totalPaise: 0,
    productId: null,
    matchStatus: 'NEW',
    // A typed row starts in review so its GST rate has to be entered or consciously accepted
    // (a blank rate and an explicit 0% are both 0 once stored); Accept needs HSN, batch and expiry.
    parseStatus: 'REVIEW_REQUIRED',
    freeQty: null,
    scheme: null,
    schemePercent: null,
    discountPercent: null,
    barcodeValue: null,
    isManual: true,
    matchedProduct: null,
    matchCandidates: [],
    productSku: null,
    productCategoryId: null,
    productSellingPricePaise: null,
    productIsActive: null,
    productIsPharmacy: null,
    productGstRatePercent: null,
    productHsnCode: null,
    productPackLabel: null,
    productCatalogName: null,
    barcodeId: null,
    qrcodeId: null,
  };
}

function hasHsn(item: PurchaseInvoiceItemView): boolean {
  return !missingRequiredFields(item).includes('hsnCode');
}

function rowReady(item: PurchaseInvoiceItemView): boolean {
  return (
    item.parseStatus === 'OK' &&
    hasHsn(item) &&
    Boolean(item.purchaseUnit) &&
    Boolean(item.baseUnit) &&
    (item.packSize ?? 0) > 0 &&
    item.purchaseCostPaise != null &&
    item.sellingPricePaise != null &&
    !saleRateAboveMrp(item.sellingPricePaise, item.mrpPaise) &&
    isUsableBatch(item.batchNo) &&
    isUsableExpiry(item.expDate)
  );
}

function rupeesInputToPaise(value: string): number {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  return Math.round(amount * 100);
}

function HeaderFields({
  billNo,
  billDate,
  supplierName,
  grandTotalPaise,
  lockedBillNo,
  lockedBillDate,
  lockedSupplier,
  lockedTotal,
  onBillNo,
  onBillDate,
  onSupplier,
  onGrandTotal,
  typedGrandTotal,
}: {
  billNo: string;
  billDate: string;
  supplierName: string;
  grandTotalPaise: number;
  lockedBillNo: boolean;
  lockedBillDate: boolean;
  lockedSupplier: boolean;
  lockedTotal: boolean;
  onBillNo: (value: string) => void;
  onBillDate: (value: string) => void;
  onSupplier: (value: string) => void;
  onGrandTotal: (value: string) => void;
  typedGrandTotal: string;
}) {
  return (
    <div className="review-header-fields">
      <label>
        Bill number
        <input value={billNo} disabled={lockedBillNo} onChange={(e) => onBillNo(e.target.value)} />
      </label>
      <label>
        Bill date
        <input type="date" value={billDate} disabled={lockedBillDate} onChange={(e) => onBillDate(e.target.value)} />
      </label>
      <label>
        Supplier name
        <input value={supplierName} disabled={lockedSupplier} onChange={(e) => onSupplier(e.target.value)} />
      </label>
      <label>
        Grand total (₹)
        {lockedTotal ? (
          <input value={(grandTotalPaise / 100).toFixed(2)} disabled />
        ) : (
          <input value={typedGrandTotal} inputMode="decimal" onChange={(e) => onGrandTotal(e.target.value)} />
        )}
      </label>
    </div>
  );
}

export function PurchaseImportReviewPage({
  pending,
  savedImportId,
  onBack,
  onConfirmed,
}: PurchaseImportReviewPageProps) {
  const token = getAccessToken();
  const [view, setView] = useState<PurchaseInvoiceView | null>(pending?.view ?? null);
  const [items, setItems] = useState<PurchaseInvoiceItemView[]>(() =>
    pending ? pending.view.items.map(withImportDefaults) : [],
  );
  const [loading, setLoading] = useState(pending == null);
  const seenPendingId = useRef(pending?.view.invoice.id ?? null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [typedBillNo, setTypedBillNo] = useState('');
  const [typedBillDate, setTypedBillDate] = useState('');
  const [typedSupplier, setTypedSupplier] = useState('');
  const [typedGrandTotal, setTypedGrandTotal] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  // One row is editable at a time; every other row is read-only text.
  const [editingId, setEditingId] = useState<string | null>(null);
  // Which unit each strip/tablet row's Sale Rate was quoted in on the source invoice — a
  // per-row reviewer choice, since the PDF never states this. Missing entry means the default
  // (DEFAULT_SALE_RATE_UNIT, 'STRIP'), matching what withImportDefaults() already assumed.
  const [saleRateUnits, setSaleRateUnits] = useState<Record<string, SaleRateUnit>>({});
  // Per-row CGST+SGST vs IGST override — missing entry means "trust the auto-detection" (see
  // rowTaxType()). Only present once a reviewer has manually flipped a row's Tax Type.
  const [taxTypeOverrides, setTaxTypeOverrides] = useState<Record<string, TaxType>>({});
  const [showLabels, setShowLabels] = useState(false);
  // How each row's typed Purchase Cost is interpreted (flat vs GST-inclusive) — UI-only.
  const [rateBasisById, setRateBasisById] = useState<Record<string, RateBasis>>({});
  const [visibleColumns, setVisibleColumns] = useState<Record<OptionalColumn, boolean>>(loadVisibleColumns);
  const [columnsMenuOpen, setColumnsMenuOpen] = useState(false);
  // Whole-invoice discount and the editable "Total printed on the bill" override.
  const [billDiscountPaise, setBillDiscountPaise] = useState(0);
  const [netAmountPaise, setNetAmountPaise] = useState(0);
  const [netAmountTouched, setNetAmountTouched] = useState(false);

  useEffect(() => {
    if (pending) {
      if (seenPendingId.current === pending.view.invoice.id) return;
      seenPendingId.current = pending.view.invoice.id;
      setView(pending.view);
      setItems(pending.view.items.map(withImportDefaults));
      setPage(0);
      setShowLabels(false);
      setLoading(false);
      return;
    }
    if (!token || !savedImportId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    getPurchaseInvoice(token, savedImportId)
      .then((invoice) => {
        if (cancelled) return;
        setView(invoice);
        setItems(invoice.items.map(withImportDefaults));
        setPage(0);
        setShowLabels(false);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Failed to load invoice');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, savedImportId, pending]);

  useEffect(() => {
    try {
      localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(visibleColumns));
    } catch {
      // Best-effort only — a blocked/full localStorage just means the preference doesn't persist.
    }
  }, [visibleColumns]);

  // Sync the footer's Bill Discount / Net amount from whatever invoice is currently loaded,
  // whenever it changes (initial load, a fresh upload, or after Save/Confirm refetches it).
  useEffect(() => {
    if (!view) return;
    setBillDiscountPaise(view.invoice.billDiscountPaise ?? 0);
    setNetAmountPaise(view.invoice.netAmountPaise ?? Math.max(0, view.invoice.grandTotalPaise - (view.invoice.billDiscountPaise ?? 0)));
    setNetAmountTouched(false);
  }, [view]);

  function acceptParse(id: string) {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, parseStatus: 'OK' } : item)));
    setStatus(null);
  }

  // Resolves an ambiguous (UNMATCHED + candidates) row: either the reviewer
  // picked one of the existing products this name could mean, or explicitly
  // chose "Add as new product". Picking a candidate stops the import from
  // minting a duplicate product for a name the catalog already has.
  function setItemMatch(id: string, productId: string | null) {
    setItems((current) =>
      current.map((item) => {
        if (item.id !== id) return item;
        if (productId == null) {
          return { ...item, matchStatus: 'NEW', productId: null, matchedProduct: null };
        }
        const candidate = item.matchCandidates.find((c) => c.id === productId) ?? null;
        return {
          ...item,
          matchStatus: 'MATCHED',
          productId,
          matchedProduct: candidate ? { id: candidate.id, name: candidate.name, sku: null, barcode: null } : item.matchedProduct,
        };
      }),
    );
    setStatus(null);
  }

  // Batch/Expiry are also always editable on a REVIEW_REQUIRED row, even
  // outside row-edit mode — there the parsed PDF value is missing or
  // unusable (e.g. an invalid source date like 30-02-2028), so a manual
  // correction is the only way to ever accept and confirm that row.
  type EditableField =
    | 'productName'
    | 'hsnCode'
    | 'batchNo'
    | 'expDate'
    | 'mrpPaise'
    | 'saleRatePaise'
    | 'unitSellingPricePaise'
    | 'quantity'
    | 'cgstPercent'
    | 'sgstPercent'
    | 'igstPercent'
    | 'purchaseUnit'
    | 'baseUnit'
    | 'packSize'
    | 'purchaseCostPaise'
    | 'freeQty'
    | 'scheme'
    | 'schemePercent'
    | 'discountPercent'
    | 'barcodeValue'
    | 'productId'
    | 'matchStatus'
    | 'matchedProduct';

  function editReviewField(id: string, patch: Partial<Pick<PurchaseInvoiceItemView, EditableField>>) {
    setItems((current) =>
      current.map((item) => {
        if (item.id !== id) return item;
        const next = { ...item, ...patch };
        const becameStrip = isStripTabletRow(next) && !isStripTabletRow(item);
        // Switching onto STRIP → TABLET resets the load-time pack size of 1 to
        // the strip default (10) rather than leaving the reviewer's non-strip
        // value in place. An explicit value typed into that field arrives as a
        // packSize patch and is kept.
        if (
          becameStrip &&
          !('packSize' in patch) &&
          (next.packSize == null || next.packSize === DEFAULT_PACK_SIZE)
        ) {
          next.packSize = DEFAULT_STRIP_PACK_SIZE;
        }
        if (!isStripTabletRow(next) && next.packSize == null) {
          next.packSize = DEFAULT_PACK_SIZE;
        }
        if (
          'quantity' in patch ||
          'packSize' in patch ||
          'purchaseUnit' in patch ||
          'baseUnit' in patch
        ) {
          next.baseQuantity = next.packSize != null ? next.quantity * next.packSize : null;
        }
        // On a strip row, Sale Rate is quoted per-strip or per-tablet depending on the reviewer's
        // "Sale Rate is per" toggle (saleRateUnits, defaults to STRIP — see setSaleRateUnit()).
        // A direct Tablet Price edit takes precedence over the Sale-Rate-driven derivation below
        // for Tablet Price/whole-strip price, but it also writes Sale Rate back (in whatever unit
        // the toggle currently reads) so the two fields never go stale relative to each other.
        // Any other change that could affect the derived price (the rate itself, the pack size, or
        // the row just becoming a strip/tablet row) re-derives both Tablet Price and the whole-strip
        // price together from Sale Rate, so they can never disagree.
        if (isStripTabletRow(next) && 'unitSellingPricePaise' in patch) {
          // sellingPricePaise/unitSellingPricePaise are ex-GST (docs/domain/gst-on-top-pricing.md)
          // — no MRP clamp here any more, GST is added and capped at MRP at sale time.
          next.sellingPricePaise = next.packSize ? next.unitSellingPricePaise! * next.packSize : next.unitSellingPricePaise!;
          // Keep Sale Rate in step with the just-typed Tablet Price, in whichever unit the
          // "Sale Rate is per" toggle currently reads — otherwise Sale Rate goes stale the
          // moment the reviewer edits Tablet Price directly instead of Sale Rate.
          const rateUnit = saleRateUnits[id] ?? DEFAULT_SALE_RATE_UNIT;
          next.saleRatePaise = rateUnit === 'STRIP' ? next.sellingPricePaise : next.unitSellingPricePaise!;
        } else if (
          isStripTabletRow(next) &&
          (becameStrip || 'saleRatePaise' in patch || 'packSize' in patch || 'purchaseUnit' in patch || 'baseUnit' in patch)
        ) {
          const derived = deriveStripPricing(next, saleRateUnits[id] ?? DEFAULT_SALE_RATE_UNIT);
          next.unitSellingPricePaise = derived.unitSellingPricePaise;
          next.sellingPricePaise = derived.sellingPricePaise;
        } else if (isStripTabletRow(next) && next.packSize != null) {
          // Re-derive from Sale Rate in its own unit — multiplying the rounded per-tablet figure
          // back out (1.31 × 10) turned an exact ₹13.09 strip into ₹13.10 on any unrelated edit.
          next.sellingPricePaise = deriveStripPricing(next, saleRateUnits[id] ?? DEFAULT_SALE_RATE_UNIT).sellingPricePaise;
        }
        // Purchase amounts are derived from the edited inputs (qty × purchase cost, GST on top),
        // never typed. confirm() sends these figures and the server prices stock from
        // amountPaise, so a stale value here would import the wrong cost. Untouched rows keep
        // their parsed amounts.
        if (
          'quantity' in patch ||
          'purchaseCostPaise' in patch ||
          'cgstPercent' in patch ||
          'sgstPercent' in patch ||
          'igstPercent' in patch
        ) {
          const amounts = recalcLineAmounts(next);
          if (amounts) Object.assign(next, amounts);
        }
        return next;
      }),
    );
    setStatus(null);
  }

  /** Flips a strip/tablet row's "Sale Rate is per" choice. The Sale Rate box holds one raw
   *  number that means something different depending on the active unit, so flipping the unit
   *  must also rescale that displayed number — not just re-derive the hidden Tablet Price /
   *  whole-strip price from it under the new unit, which would silently reinterpret the same
   *  figure (e.g. "4" read as per-tablet, then as per-strip) without ever changing what's shown.
   *  Interpret the current saleRatePaise under the OLD unit via deriveStripPricing() to recover
   *  the row's real tablet/strip prices, then set saleRatePaise to whichever of those two the
   *  NEW unit quotes — the number the reviewer sees always matches the active unit. */
  function setSaleRateUnit(id: string, unit: SaleRateUnit) {
    setItems((current) =>
      current.map((item) => {
        if (item.id !== id || !isStripTabletRow(item)) return item;
        const previousUnit = saleRateUnits[id] ?? DEFAULT_SALE_RATE_UNIT;
        const derived = deriveStripPricing(item, previousUnit);
        return {
          ...item,
          saleRatePaise: unit === 'STRIP' ? derived.sellingPricePaise : derived.unitSellingPricePaise,
          unitSellingPricePaise: derived.unitSellingPricePaise,
          sellingPricePaise: derived.sellingPricePaise,
        };
      }),
    );
    setSaleRateUnits((current) => ({ ...current, [id]: unit }));
    setStatus(null);
  }

  /** Flips a row's CGST+SGST / IGST tax type and zeroes out whichever side is no longer in use,
   *  so the two never both carry a non-zero value after a manual switch. */
  function setRowTaxType(id: string, type: TaxType) {
    setTaxTypeOverrides((current) => ({ ...current, [id]: type }));
    editReviewField(id, type === 'IGST' ? { cgstPercent: 0, sgstPercent: 0 } : { igstPercent: 0 });
  }

  /** Appends a blank row the reviewer fills in by hand, and opens it for editing immediately —
   *  reuses the existing edit-mode machinery rather than a separate mode system. */
  function addManualRow() {
    if (!view) return;
    const nextSno = items.reduce((max, item) => Math.max(max, item.sNo), 0) + 1;
    const row = blankManualItem(nextSno);
    setItems((current) => [...current, row]);
    setEditingId(row.id);
    setStatus(null);
  }

  /** Sets a row's Flat/Net rate-basis toggle and re-interprets its already-typed Purchase Cost
   *  under the new basis, so switching the toggle doesn't silently change what gets charged. */
  function setRateBasis(id: string, basis: RateBasis) {
    setItems((current) =>
      current.map((item) => {
        if (item.id !== id || item.purchaseCostPaise == null) return item;
        const from = rateBasisById[id] ?? DEFAULT_RATE_BASIS;
        if (from === basis) return item;
        const factor = gstFactor(item);
        const flatPaise = from === 'NET' ? Math.round(item.purchaseCostPaise * factor) : item.purchaseCostPaise;
        const nextPaise = basis === 'NET' ? Math.round(flatPaise / factor) : flatPaise;
        const next = { ...item, purchaseCostPaise: nextPaise };
        return { ...next, ...recalcLineAmounts(next) };
      }),
    );
    setRateBasisById((current) => ({ ...current, [id]: basis }));
  }

  /** Opening a row closes whichever row was open; clicking the open row again closes it.
   *  Closing a strip/tablet row also resets its "Sale Rate is per" toggle back to STRIP (via
   *  setSaleRateUnit, which rescales saleRatePaise to match) — so the resting display is always
   *  "<strip price> per strip / <tablet price> / tablet", even when the reviewer typed the price
   *  in Tablet mode. The reviewer can still switch back to Tablet the next time they open the row. */
  function toggleRowEdit(id: string) {
    setEditingId((current) => {
      if (current !== id) return id;
      const item = items.find((it) => it.id === id);
      if (item && isStripTabletRow(item) && (saleRateUnits[id] ?? DEFAULT_SALE_RATE_UNIT) !== 'STRIP') {
        setSaleRateUnit(id, 'STRIP');
      }
      return null;
    });
  }

  // Same product + batch number + different expiry is never merged (batch-integrity.md §2.1).
  // Advisory here; Confirm re-checks inside its transaction.
  const batchConflicts = useMemo(
    () => batchExpiryConflicts(items, view?.existingBatches ?? {}),
    [items, view],
  );

  const blockers = useMemo(() => {
    const review = items.filter((item) => item.parseStatus === 'REVIEW_REQUIRED').length;
    const missing = items.filter((item) => !rowReady(item) || batchConflicts.has(item.id)).length;
    const unresolvedMatch = items.filter((item) => item.matchStatus === 'UNMATCHED').length;
    return { review, missing, unresolvedMatch };
  }, [items, batchConflicts]);

  const totals = useMemo(
    () => ({
      ok: items.filter((item) => item.parseStatus === 'OK').length,
      review: items.filter((item) => item.parseStatus === 'REVIEW_REQUIRED').length,
      quantity: items.reduce((sum, item) => sum + item.quantity, 0),
      amountPaise: items.reduce((sum, item) => sum + item.amountPaise, 0),
      taxablePaise: items.reduce((sum, item) => sum + item.taxablePaise, 0),
      cgstPaise: items.reduce((sum, item) => sum + item.cgstPaise, 0),
      sgstPaise: items.reduce((sum, item) => sum + item.sgstPaise, 0),
      igstPaise: items.reduce((sum, item) => sum + item.igstPaise, 0),
      totalPaise: items.reduce((sum, item) => sum + item.totalPaise, 0),
      salesPaise: items.reduce((sum, item) => sum + (lineSalesPaise(item) ?? 0), 0),
      profitPaise: items.reduce((sum, item) => sum + (lineProfitPaise(item) ?? 0), 0),
    }),
    [items],
  );

  // Anything that still blocks Confirm — a parse needing review, an
  // ambiguous match still needing the reviewer's pick, or a row missing a
  // usable batch/expiry/price — surfaces on page 1 instead of being buried
  // among 100+ clean rows. S.No order preserved within each group.
  const needsAttention = (item: PurchaseInvoiceItemView) =>
    item.parseStatus === 'REVIEW_REQUIRED' ||
    item.matchStatus === 'UNMATCHED' ||
    !rowReady(item) ||
    batchConflicts.has(item.id);

  const sortedItems = useMemo(
    () =>
      items.slice().sort((a, b) => {
        const aAttn = needsAttention(a);
        const bAttn = needsAttention(b);
        if (aAttn !== bAttn) return aAttn ? -1 : 1;
        return a.sNo - b.sNo;
      }),
    [items, batchConflicts],
  );

  const headerBillNo = view?.invoice.billNo || typedBillNo;
  const headerBillDate = view?.invoice.billDate || typedBillDate;
  const headerSupplier = view?.invoice.supplierName || typedSupplier;
  const headerGrandTotalPaise =
    view && view.invoice.grandTotalPaise > 0
      ? view.invoice.grandTotalPaise
      : rupeesInputToPaise(typedGrandTotal);
  const headerReady =
    headerBillNo.trim().length > 0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(headerBillDate.trim()) &&
    headerSupplier.trim().length > 0 &&
    headerGrandTotalPaise > 0;

  const canConfirm =
    view?.invoice.status === 'REVIEW' &&
    blockers.review === 0 &&
    blockers.unresolvedMatch === 0 &&
    items.every(rowReady) &&
    headerReady;

  // Read from the freshly fetched view, not the locally-defaulted `items`
  // state (withImportDefaults blanks productId/matchedProduct on every
  // load so pre-confirm editing always treats a row as a new product).
  // Only rows confirm() actually created a product for carry a barcode.
  const printLabelItems = useMemo(() => {
    if (view?.invoice.status !== 'CONFIRMED') return [];
    const seen = new Set<string>();
    const list: Array<{ id: string; name: string; barcode: string; sku: string | null }> = [];
    for (const item of view.items) {
      const product = item.matchStatus === 'NEW' ? item.matchedProduct : null;
      if (!product?.barcode || seen.has(product.id)) continue;
      seen.add(product.id);
      list.push({ id: product.id, name: item.productName, barcode: product.barcode, sku: product.sku });
    }
    return list;
  }, [view]);

  async function persist(): Promise<PurchaseInvoiceView | null> {
    if (!token) return null;
    const payload: PurchaseItemPatch[] = items.map((item) => ({
      id: item.id,
      productId: item.productId,
      matchStatus: item.matchStatus,
      productName: item.productName,
      hsnCode: item.hsnCode,
      batchNo: item.batchNo,
      expDate: item.expDate,
      mrpPaise: item.mrpPaise,
      saleRatePaise: item.saleRatePaise,
      cgstPercent: item.cgstPercent,
      sgstPercent: item.sgstPercent,
      igstPercent: item.igstPercent,
      purchaseCostPaise: item.purchaseCostPaise,
      quantity: item.quantity,
      purchaseUnit: item.purchaseUnit ? (item.purchaseUnit as PurchaseUnit) : null,
      packSize: item.packSize,
      baseUnit: item.baseUnit ? (item.baseUnit as PurchaseBaseUnit) : null,
      sellingPricePaise: item.sellingPricePaise,
      unitSellingPricePaise: item.unitSellingPricePaise,
      parseStatus: item.parseStatus,
      freeQty: item.freeQty,
      scheme: item.scheme,
      schemePercent: item.schemePercent,
      discountPercent: item.discountPercent,
      barcodeValue: item.barcodeValue,
    }));
    if (!savedImportId) return null;
    return updatePurchaseInvoiceItems(token, savedImportId, payload, { billDiscountPaise, netAmountPaise });
  }

  async function handleSave() {
    setError(null);
    setSaving(true);
    try {
      const updated = await persist();
      if (updated) {
        setView(updated);
        setItems(updated.items.map(withImportDefaults));
        setEditingId(null);
        setStatus('Draft saved');
      }
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirm() {
    if (!token || !canConfirm || !view) return;
    setError(null);
    setSaving(true);
    try {
      let importId = savedImportId;
      let productsCreated = 0;
      let batchesCreated = 0;
      let batchesUpdated = 0;
      if (pending) {
        const summary = await confirmUploadedPurchase(token, pending.file, {
          invoice: {
            billNo: headerBillNo,
            billDate: headerBillDate,
            supplierName: headerSupplier,
            supplierGst: view.invoice.supplierGst ?? null,
            buyerGst: view.invoice.buyerGst ?? null,
            grandTotalPaise: headerGrandTotalPaise,
            billDiscountPaise,
            netAmountPaise,
            validationWarnings: view.invoice.validationWarnings,
          },
          items: items.map((item) => ({
            id: item.id,
            productId: item.productId,
            matchStatus: item.matchStatus,
            productName: item.productName,
            hsnCode: item.hsnCode,
            batchNo: item.batchNo,
            expDate: item.expDate,
            mrpPaise: item.mrpPaise,
            saleRatePaise: item.saleRatePaise,
            cgstPercent: item.cgstPercent,
            sgstPercent: item.sgstPercent,
            igstPercent: item.igstPercent,
            purchaseCostPaise: item.purchaseCostPaise,
            quantity: item.quantity,
            purchaseUnit: item.purchaseUnit ? (item.purchaseUnit as PurchaseUnit) : null,
            packSize: item.packSize,
            baseUnit: item.baseUnit ? (item.baseUnit as PurchaseBaseUnit) : null,
            sellingPricePaise: item.sellingPricePaise,
            unitSellingPricePaise: item.unitSellingPricePaise,
            parseStatus: item.parseStatus,
            freeQty: item.freeQty,
            scheme: item.scheme,
            schemePercent: item.schemePercent,
            discountPercent: item.discountPercent,
            barcodeValue: item.barcodeValue,
            sNo: item.sNo,
            amountPaise: item.amountPaise,
            taxablePaise: item.taxablePaise,
            cgstPaise: item.cgstPaise,
            sgstPaise: item.sgstPaise,
            igstPaise: item.igstPaise,
            totalPaise: item.totalPaise,
          })),
        });
        importId = summary.importId;
        productsCreated = summary.productsCreated;
        batchesCreated = summary.batchesCreated;
        batchesUpdated = summary.batchesUpdated;
        onConfirmed(summary.importId);
      } else if (importId) {
        await persist();
        const summary = await confirmPurchaseInvoice(token, importId);
        productsCreated = summary.productsCreated;
        batchesCreated = summary.batchesCreated;
        batchesUpdated = summary.batchesUpdated;
      } else {
        return;
      }
      setStatus(
        `Confirmed: ${productsCreated} new products, ${batchesCreated} new batches, ${batchesUpdated} updated batches. Stock is the tablet count (strips × tablets per strip).`,
      );
      const refreshed = await getPurchaseInvoice(token, importId);
      setView(refreshed);
      setItems(refreshed.items.map(withImportDefaults));
      setEditingId(null);
      setShowLabels(false);
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Confirm failed');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <p className="muted dashboard-loading">Loading invoice…</p>;
  if (!view) return <p className="error">{error ?? 'Invoice not found'}</p>;

  const confirmed = view.invoice.status === 'CONFIRMED';

  const pageCount = Math.max(1, Math.ceil(sortedItems.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageStart = currentPage * PAGE_SIZE;
  const pageItems = sortedItems.slice(pageStart, pageStart + PAGE_SIZE);

  return (
    <div className="dashboard-page purchase-review">
      <div className="dashboard-header">
        <div>
          <h2>Review import</h2>
          <HeaderFields
            billNo={headerBillNo}
            billDate={headerBillDate}
            supplierName={headerSupplier}
            grandTotalPaise={headerGrandTotalPaise}
            lockedBillNo={Boolean(view.invoice.billNo)}
            lockedBillDate={Boolean(view.invoice.billDate)}
            lockedSupplier={Boolean(view.invoice.supplierName)}
            lockedTotal={view.invoice.grandTotalPaise > 0}
            onBillNo={setTypedBillNo}
            onBillDate={setTypedBillDate}
            onSupplier={setTypedSupplier}
            onGrandTotal={setTypedGrandTotal}
            typedGrandTotal={typedGrandTotal}
          />
        </div>
        <div className="header-actions">
          <button type="button" className="ghost" onClick={onBack} disabled={saving}>
            Back
          </button>
          {!confirmed && !pending ? (
            <button type="button" className="ghost" onClick={() => void handleSave()} disabled={saving}>
              Save draft
            </button>
          ) : null}
          {!confirmed ? (
            <button type="button" onClick={() => void handleConfirm()} disabled={!canConfirm || saving}>
              {saving ? 'Working…' : 'Confirm import'}
            </button>
          ) : null}
          {confirmed && printLabelItems.length > 0 ? (
            <button type="button" className="ghost" onClick={() => setShowLabels((current) => !current)}>
              {showLabels ? 'Hide QR labels' : 'Print QR labels'}
            </button>
          ) : null}
        </div>
      </div>

      {view.qrRead ? (
        <p className="muted" role="status">
          Invoice QR read (unverified): blank header fields were filled from it and any differences are listed
          below. Check them before confirming.
        </p>
      ) : null}

      {view.invoice.validationWarnings.length > 0 ? (
        <div className="banner-warning" role="status">
          {view.invoice.validationWarnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}

      <div className="muted review-help">
        <p>
          Review the details read from your invoice. Click the pencil icon to edit a row.
        </p>
        {pending ? (
          <>
            <p>Existing medicines will be updated with the purchased stock. New medicines will be added to your inventory.</p>
            <p>
              Nothing is saved until you click <strong>Confirm</strong> below. Leaving this page will discard the import.
            </p>
          </>
        ) : (
          <p>
            Edit a row, then click <strong>Save draft</strong> or <strong>Confirm</strong> below.
          </p>
        )}
        {blockers.review > 0 ? (
          <p>
            {blockers.review} {blockers.review === 1 ? 'row needs' : 'rows need'} a check.
          </p>
        ) : null}
        {blockers.unresolvedMatch > 0 ? (
          <p>
            Choose the product in the <strong>Match</strong> column for {blockers.unresolvedMatch}{' '}
            {blockers.unresolvedMatch === 1 ? 'row' : 'rows'}.
          </p>
        ) : null}
      </div>

      {!canConfirm && !confirmed ? (
        <p className="muted">
          Confirm is off. Every row needs a batch number and expiry date, and every product match must be chosen
          {blockers.unresolvedMatch > 0 ? ` (${blockers.unresolvedMatch} left)` : ''}.
        </p>
      ) : null}

      {error ? <p className="error">{error}</p> : null}
      {status ? <p className="status">{status}</p> : null}

      {showLabels && printLabelItems.length > 0 ? (
        <section className="panel">
          <h3>QR labels for imported items</h3>
          <p className="muted">Print these and stick them on the pack. Scan at Counter to add the item.</p>
          <div className="qr-label-grid">
            {printLabelItems.map((item) => (
              <ProductQrLabel key={item.id} name={item.sku ? `${item.name} (${item.sku})` : item.name} value={item.barcode} />
            ))}
          </div>
        </section>
      ) : null}

      <section className="panel">
        <div className="panel-header-row">
          <h3>
            {items.length} line{items.length === 1 ? '' : 's'}, {totals.quantity} unit
            {totals.quantity === 1 ? '' : 's'}
          </h3>
          <div className="header-actions">
            {!confirmed ? (
              <button type="button" className="ghost" disabled={saving} onClick={addManualRow}>
                + New medicine
              </button>
            ) : null}
            <div className="columns-menu">
              <button
                type="button"
                className="ghost"
                aria-expanded={columnsMenuOpen}
                onClick={() => setColumnsMenuOpen((open) => !open)}
              >
                Columns
              </button>
              {columnsMenuOpen ? (
                <div className="columns-menu-panel" role="menu">
                  <p className="muted">Columns on this screen</p>
                  {OPTIONAL_COLUMNS.map((col) => (
                    <label key={col.key} className="columns-menu-item">
                      <input
                        type="checkbox"
                        checked={visibleColumns[col.key]}
                        onChange={(e) =>
                          setVisibleColumns((current) => ({ ...current, [col.key]: e.target.checked }))
                        }
                      />
                      {col.label}
                    </label>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
        <div className="table-wrap">
          <table className="review-table table-card-mobile label-stack">
            <thead>
              <tr>
                {/* Columns up to and including "Purchase total" follow the printed supplier
                    invoice's own column order (S No, HSN, Product, Batch, Exp, MRP, the
                    supplier's rate — our Purchase Rate, Qty, Amount, Taxable, CGST/SGST, Total).
                    Our own pricing decision — Sale Rate (what WE charge), which never appears on
                    a supplier's bill — sits right after Quantity (v6), ahead of the
                    quantity-adjustment columns and Tablets / strip, so it's visible without
                    scrolling past the rest of the invoice-matching block; Tablet Price, Profit
                    and Margin (also derived from Sale Rate) stay grouped at the very end. See
                    CLAUDE.md for the full reasoning. */}
                <th className="sticky-col sticky-col-sno col-center">S No</th>
                {visibleColumns.hsnCode ? <th>HSN Code</th> : null}
                <th className="sticky-col sticky-col-name">Product Name</th>
                <th>Match</th>
                {visibleColumns.barcode ? <th>Barcode</th> : null}
                {visibleColumns.batchNo ? <th>Batch No.</th> : null}
                {visibleColumns.expDate ? <th className="col-center">Exp. Date</th> : null}
                <th className="col-num">MRP (per unit)</th>
                <th className="col-num">Purchase Rate</th>
                <th className="col-num">Quantity</th>
                <th className="col-num">Sale Rate (excl. GST)</th>
                {visibleColumns.salesTotal ? <th className="col-num">Sales total (incl. GST)</th> : null}
                {visibleColumns.free ? <th className="col-num">Free</th> : null}
                {visibleColumns.scheme ? <th>Scheme</th> : null}
                {visibleColumns.schPercent ? <th className="col-num">Sch %</th> : null}
                {visibleColumns.discPercent ? <th className="col-num">Disc %</th> : null}
                <th className="col-num">Tablets / strip</th>
                {visibleColumns.purchaseUnit ? <th>Purchase Unit</th> : null}
                {visibleColumns.baseUnit ? <th>Base Unit</th> : null}
                {visibleColumns.amount ? <th className="col-num">Amount</th> : null}
                {visibleColumns.taxableAmount ? <th className="col-num">Taxable Amount</th> : null}
                {visibleColumns.gstPercent ? <th className="col-num">GST %</th> : null}
                {visibleColumns.gstAmount ? <th className="col-num">GST Amt</th> : null}
                {visibleColumns.cgstPercent ? <th className="col-num">CGST %</th> : null}
                {visibleColumns.sgstPercent ? <th className="col-num">SGST %</th> : null}
                {visibleColumns.cgstAmount ? <th className="col-num">CGST Amt</th> : null}
                {visibleColumns.sgstAmount ? <th className="col-num">SGST Amt</th> : null}
                {visibleColumns.taxType ? <th>Tax Type</th> : null}
                {visibleColumns.igstPercent ? <th className="col-num">IGST %</th> : null}
                {visibleColumns.igstAmount ? <th className="col-num">IGST Amt</th> : null}
                {visibleColumns.purchaseTotal ? <th className="col-num">Purchase total (incl. GST)</th> : null}
                {visibleColumns.tabletPrice ? <th className="col-num">Tablet Price (excl. GST)</th> : null}
                {visibleColumns.profit ? <th className="col-num">Profit</th> : null}
                {visibleColumns.margin ? <th className="col-num">Margin</th> : null}
                {visibleColumns.sku ? <th>SKU</th> : null}
                {visibleColumns.catalogPack ? <th>Pack</th> : null}
                {visibleColumns.catalogGstPercent ? <th className="col-num">GST %</th> : null}
                {visibleColumns.pharmacy ? <th>Pharmacy</th> : null}
                <th className="sticky-col sticky-col-actions col-center">Actions</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map((item) => (
                <ReviewRow
                  key={item.id}
                  item={item}
                  disabled={saving || confirmed}
                  editing={editingId === item.id}
                  saleRateUnit={saleRateUnits[item.id] ?? DEFAULT_SALE_RATE_UNIT}
                  batchConflict={batchConflicts.get(item.id) ?? null}
                  onToggleEdit={() => toggleRowEdit(item.id)}
                  onAcceptParse={() => acceptParse(item.id)}
                  onEditField={(patch) => editReviewField(item.id, patch)}
                  onSetMatch={(productId) => setItemMatch(item.id, productId)}
                  onSetSaleRateUnit={(unit) => setSaleRateUnit(item.id, unit)}
                  rateBasis={rateBasisById[item.id] ?? DEFAULT_RATE_BASIS}
                  onSetRateBasis={(basis) => setRateBasis(item.id, basis)}
                  taxType={rowTaxType(item, taxTypeOverrides)}
                  onSetTaxType={(type) => setRowTaxType(item.id, type)}
                  visibleColumns={visibleColumns}
                />
              ))}
            </tbody>
            <tfoot>
              <tr className="totals-row">
                <td
                  className="sticky-col sticky-col-foot-left"
                  colSpan={
                    3 +
                    (visibleColumns.barcode ? 1 : 0) +
                    (visibleColumns.hsnCode ? 1 : 0) +
                    (visibleColumns.batchNo ? 1 : 0) +
                    (visibleColumns.expDate ? 1 : 0)
                  }
                >
                  Total — all {items.length} rows ({totals.ok} OK, {totals.review} review
                  {blockers.unresolvedMatch > 0 ? `, ${blockers.unresolvedMatch} unresolved match` : ''})
                  <div className="muted">
                    Purchase (incl. GST) {rupees(totals.totalPaise)} · Sales (incl. GST){' '}
                    {rupees(totals.salesPaise)} · Profit {rupees(totals.profitPaise)}
                  </div>
                </td>
                {/* MRP */}
                <td />
                {/* Purchase Rate */}
                <td />
                <td className="col-num">{totals.quantity}</td>
                {/* Sale Rate */}
                <td />
                {visibleColumns.salesTotal ? <td className="col-num">{rupees(totals.salesPaise)}</td> : null}
                {visibleColumns.free ? <td /> : null}
                {visibleColumns.scheme ? <td /> : null}
                {visibleColumns.schPercent ? <td /> : null}
                {visibleColumns.discPercent ? <td /> : null}
                {/* Tablets / strip */}
                <td />
                {visibleColumns.purchaseUnit ? <td /> : null}
                {visibleColumns.baseUnit ? <td /> : null}
                {visibleColumns.amount ? <td className="col-num">{rupees(totals.amountPaise)}</td> : null}
                {visibleColumns.taxableAmount ? <td className="col-num">{rupees(totals.taxablePaise)}</td> : null}
                {visibleColumns.gstPercent ? <td /> : null}
                {visibleColumns.gstAmount ? (
                  <td className="col-num">{rupees(totals.cgstPaise + totals.sgstPaise + totals.igstPaise)}</td>
                ) : null}
                {visibleColumns.cgstPercent ? <td /> : null}
                {visibleColumns.sgstPercent ? <td /> : null}
                {visibleColumns.cgstAmount ? <td className="col-num">{rupees(totals.cgstPaise)}</td> : null}
                {visibleColumns.sgstAmount ? <td className="col-num">{rupees(totals.sgstPaise)}</td> : null}
                {visibleColumns.taxType ? <td /> : null}
                {visibleColumns.igstPercent ? <td /> : null}
                {visibleColumns.igstAmount ? <td className="col-num">{rupees(totals.igstPaise)}</td> : null}
                {visibleColumns.purchaseTotal ? <td className="col-num">{rupees(totals.totalPaise)}</td> : null}
                {visibleColumns.tabletPrice ? <td /> : null}
                {visibleColumns.profit ? <td className="col-num">{rupees(totals.profitPaise)}</td> : null}
                {visibleColumns.margin ? <td /> : null}
                {visibleColumns.sku ? <td /> : null}
                {visibleColumns.catalogPack ? <td /> : null}
                {visibleColumns.catalogGstPercent ? <td /> : null}
                {visibleColumns.pharmacy ? <td /> : null}
                <td className="sticky-col sticky-col-actions" />
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="pagination">
          <span className="muted pagination-summary">
            Showing {items.length === 0 ? 0 : pageStart + 1}–{Math.min(pageStart + PAGE_SIZE, items.length)} of{' '}
            {items.length}
          </span>
          <div className="pagination-controls">
            <button
              type="button"
              className="ghost"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              disabled={currentPage === 0}
            >
              ← Previous
            </button>
            <span className="pagination-page">
              Page {currentPage + 1} of {pageCount}
            </span>
            <button
              type="button"
              className="ghost"
              onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
              disabled={currentPage >= pageCount - 1}
            >
              Next →
            </button>
          </div>
        </div>
      </section>

      {!confirmed ? (
        <section className="panel purchase-bill-footer">
          <div className="purchase-bill-footer-item">
            <span className="invoice-detail-label">Goods</span>
            {rupees(totals.amountPaise)}
          </div>
          <div className="purchase-bill-footer-item">
            <span className="invoice-detail-label">Bill Discount</span>
            <MoneyInput
              paise={billDiscountPaise}
              disabled={saving}
              ariaLabel="Bill discount"
              minZero
              onPaise={(paise) => {
                setBillDiscountPaise(paise);
                if (!netAmountTouched) {
                  setNetAmountPaise(Math.max(0, Math.round((view.invoice.grandTotalPaise - paise) / 100) * 100));
                }
              }}
            />
          </div>
          <div className="purchase-bill-footer-item">
            <span className="invoice-detail-label">Taxable</span>
            {rupees(totals.taxablePaise)}
          </div>
          <div className="purchase-bill-footer-item">
            <span className="invoice-detail-label">GST</span>
            {rupees(totals.cgstPaise + totals.sgstPaise + totals.igstPaise)}
          </div>
          <div className="purchase-bill-footer-item">
            <span className="invoice-detail-label">Round off</span>
            {rupees(netAmountPaise - (view.invoice.grandTotalPaise - billDiscountPaise))}
          </div>
          <div className="purchase-bill-footer-item purchase-bill-footer-net">
            <span className="invoice-detail-label">Total printed on the bill</span>
            <MoneyInput
              paise={netAmountPaise}
              disabled={saving}
              ariaLabel="Total printed on the bill"
              minZero
              onPaise={(paise) => {
                setNetAmountPaise(paise);
                setNetAmountTouched(true);
              }}
            />
          </div>
        </section>
      ) : null}
    </div>
  );
}

function rupeesToPaise(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0;
}

/** Rupee box. A focused 0.00 clears so the next keystroke replaces it. An empty blur stores 0. */
function MoneyInput({
  paise,
  disabled,
  ariaLabel,
  minZero,
  onPaise,
}: {
  paise: number;
  disabled: boolean;
  ariaLabel: string;
  minZero?: boolean;
  onPaise: (paise: number) => void;
}) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState('');

  function commit(raw: string) {
    const trimmed = raw.trim();
    const next = trimmed === '' || trimmed === '.' || trimmed === '-' ? 0 : rupeesToPaise(trimmed);
    onPaise(minZero ? Math.max(0, next) : next);
  }

  return (
    <input
      type="number"
      step="0.01"
      min={minZero ? 0 : undefined}
      value={focused ? draft : rupees(paise)}
      disabled={disabled}
      aria-label={ariaLabel}
      onFocus={(event) => {
        setFocused(true);
        setDraft(paise === 0 ? '' : rupees(paise));
        // Select the whole number so typing replaces it instead of appending.
        const input = event.currentTarget;
        window.setTimeout(() => input.select(), 0);
      }}
      onChange={(event) => {
        setDraft(event.target.value);
        commit(event.target.value);
      }}
      onBlur={() => {
        commit(draft);
        setFocused(false);
      }}
    />
  );
}

const MEDICINE_SEARCH_DEBOUNCE_MS = 250;

/** "Type the medicine" typeahead for a manually-added row — reuses the same debounced
 *  searchProducts()/keyboard-nav pattern PosPage.tsx already uses for barcode/product search,
 *  rather than a second search implementation. Selecting a suggestion resolves the row to an
 *  existing product (MATCHED); leaving free-typed text with no selection keeps it NEW, same as
 *  an unmatched PDF row. */
function MedicineAutocomplete({
  value,
  disabled,
  onTyped,
  onSelect,
}: {
  value: string;
  disabled: boolean;
  onTyped: (name: string) => void;
  onSelect: (product: ProductSearchResult) => void;
}) {
  const token = getAccessToken();
  const [suggestions, setSuggestions] = useState<ProductSearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const requestId = useRef(0);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!token || value.trim().length < 2) {
      setSuggestions([]);
      return;
    }
    const id = ++requestId.current;
    const timer = setTimeout(() => {
      searchProducts(token, { q: value.trim(), limit: 10 })
        .then(({ products }) => {
          if (requestId.current !== id) return;
          setSuggestions(products);
          setActiveIndex(-1);
        })
        .catch(() => {
          if (requestId.current === id) setSuggestions([]);
        });
    }, MEDICINE_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [token, value]);

  function choose(product: ProductSearchResult) {
    onSelect(product);
    setSuggestions([]);
    setOpen(false);
  }

  return (
    <div className="medicine-autocomplete">
      <input
        value={value}
        disabled={disabled}
        aria-label="Type the medicine"
        placeholder="Type the medicine"
        autoComplete="off"
        onChange={(e) => {
          onTyped(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          blurTimer.current = setTimeout(() => setOpen(false), 150);
        }}
        onKeyDown={(e) => {
          if (!open || suggestions.length === 0) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIndex((i) => Math.min(i + 1, suggestions.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIndex((i) => Math.max(i - 1, 0));
          } else if (e.key === 'Enter' && activeIndex >= 0) {
            e.preventDefault();
            const picked = suggestions[activeIndex];
            if (picked) choose(picked);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
      />
      {open && suggestions.length > 0 ? (
        <ul className="medicine-autocomplete-list" role="listbox">
          {suggestions.map((product, index) => (
            <li key={product.id}>
              <button
                type="button"
                className={index === activeIndex ? 'active' : undefined}
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (blurTimer.current) clearTimeout(blurTimer.current);
                  choose(product);
                }}
              >
                {product.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function ReviewRow({
  item,
  disabled,
  editing,
  saleRateUnit,
  batchConflict,
  onToggleEdit,
  onAcceptParse,
  onEditField,
  onSetMatch,
  onSetSaleRateUnit,
  rateBasis,
  onSetRateBasis,
  taxType,
  onSetTaxType,
  visibleColumns,
}: {
  item: PurchaseInvoiceItemView;
  disabled: boolean;
  /** True only for the single row currently being edited. */
  editing: boolean;
  saleRateUnit: SaleRateUnit;
  /** Set when this row's batch already exists with another expiry (or repeats in this invoice). */
  batchConflict: string | null;
  onToggleEdit: () => void;
  onAcceptParse: () => void;
  onSetMatch: (productId: string | null) => void;
  onSetSaleRateUnit: (unit: SaleRateUnit) => void;
  onEditField: (
    patch: Partial<
      Pick<
        PurchaseInvoiceItemView,
        | 'productName'
        | 'hsnCode'
        | 'batchNo'
        | 'expDate'
        | 'mrpPaise'
        | 'saleRatePaise'
        | 'unitSellingPricePaise'
        | 'quantity'
        | 'cgstPercent'
        | 'sgstPercent'
        | 'igstPercent'
        | 'purchaseUnit'
        | 'baseUnit'
        | 'packSize'
        | 'purchaseCostPaise'
        | 'freeQty'
        | 'scheme'
        | 'schemePercent'
        | 'discountPercent'
        | 'barcodeValue'
        | 'productId'
        | 'matchStatus'
        | 'matchedProduct'
      >
    >,
  ) => void;
  rateBasis: RateBasis;
  onSetRateBasis: (basis: RateBasis) => void;
  taxType: TaxType;
  onSetTaxType: (type: TaxType) => void;
  visibleColumns: Record<OptionalColumn, boolean>;
}) {
  const reviewRequired = item.parseStatus === 'REVIEW_REQUIRED';
  const editBatchExp = editing || reviewRequired;
  const stripRow = isStripTabletRow(item);
  const tabletQty = stripRow && item.packSize != null && item.packSize > 0 ? item.quantity * item.packSize : null;
  const perTabletCostPaise = tabletQty != null && tabletQty > 0 ? Math.round(item.amountPaise / tabletQty) : null;
  const salesPaise = lineSalesPaise(item);
  const profitPaise = lineProfitPaise(item);
  const marginPct = marginPercent(item);
  const rowClass = reviewRequired ? 'row-amber' : undefined;
  const rowRef = useRef<HTMLTableRowElement>(null);
  const issues = rowFieldIssues(item, saleRateUnit);
  if (batchConflict) {
    issues.batchNo = { level: 'error', message: batchConflict };
    issues.expDate = { level: 'error', message: 'Expiry differs from this batch' };
  }

  // Opening a row puts the cursor in its first useful field so the reviewer can type straight away.
  useEffect(() => {
    if (!editing) return;
    const row = rowRef.current;
    if (!row) return;
    const target =
      (!item.isManual ? row.querySelector<HTMLInputElement>('input[aria-label="Corrected batch number"]') : null) ??
      row.querySelector<HTMLInputElement>('input:not([type="checkbox"]):not([disabled])');
    target?.focus();
    target?.select?.();
    // Only when the row opens — not on every keystroke that re-renders it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  /** Enter moves to the next box in this row (the last one closes it); Esc closes it. Tab stays
   *  native. Selects, buttons and an open medicine suggestion list keep their own keys. */
  function handleRowKeyDown(event: KeyboardEvent<HTMLTableRowElement>) {
    if (!editing || event.defaultPrevented) return;
    if (event.currentTarget.querySelector('[role="listbox"]')) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onToggleEdit();
      return;
    }
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    const fields = Array.from(
      event.currentTarget.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
        'input:not([type="checkbox"]):not([disabled]), select:not([disabled])',
      ),
    );
    const next = fields[fields.indexOf(event.target) + 1];
    if (next) {
      next.focus();
      if (next instanceof HTMLInputElement) next.select();
    } else {
      onToggleEdit();
    }
  }

  /** The hint under a field. Errors always show (they are what blocks Confirm); warnings only
   *  while the row is open, so a finished table stays quiet. */
  function fieldHint(field: IssueField) {
    const issue: FieldIssue | undefined = issues[field];
    if (!issue || (issue.level === 'warn' && !editing)) return null;
    return <div className={issue.level === 'error' ? 'field-issue' : 'field-warn'}>{issue.message}</div>;
  }
  const invalid = (field: IssueField) => (issues[field]?.level === 'error' ? true : undefined);
  return (
    <tr className={rowClass} ref={rowRef} onKeyDown={handleRowKeyDown}>
      <td className="sticky-col sticky-col-sno col-center" data-label="S No">
        {item.sNo}
      </td>
      {visibleColumns.hsnCode ? (
        <td data-label="HSN Code">
          {editing ? (
            <input
              value={item.hsnCode ?? ''}
              disabled={disabled}
              aria-label="HSN code"
              aria-invalid={invalid('hsnCode')}
              onChange={(e) => onEditField({ hsnCode: e.target.value })}
            />
          ) : (
            (item.hsnCode || '—')
          )}
          {fieldHint('hsnCode')}
        </td>
      ) : null}
      <td
        className={`review-name sticky-col sticky-col-name${editing ? '' : ' sticky-col-name-truncate'}`}
        data-label="Product Name"
        title={editing ? undefined : item.productName}
      >
        {editing && item.isManual ? (
          <MedicineAutocomplete
            value={item.productName}
            disabled={disabled}
            onTyped={(name) => onEditField({ productName: name, productId: null, matchStatus: 'NEW', matchedProduct: null })}
            onSelect={(product) =>
              onEditField({
                productName: product.name,
                productId: product.id,
                matchStatus: 'MATCHED',
                matchedProduct: { id: product.id, name: product.name, sku: null, barcode: product.barcodes[0] ?? null },
                mrpPaise: product.mrpPaise ?? item.mrpPaise,
                cgstPercent: item.cgstPercent === 0 ? product.gstRatePercent / 2 : item.cgstPercent,
                sgstPercent: item.sgstPercent === 0 ? product.gstRatePercent / 2 : item.sgstPercent,
                packSize: product.unitsPerPack ?? item.packSize,
              })
            }
          />
        ) : editing ? (
          <input
            value={item.productName}
            disabled={disabled}
            aria-label="Product name"
            onChange={(e) => onEditField({ productName: e.target.value })}
          />
        ) : (
          item.productName
        )}
      </td>
      <td data-label="Match">
        {item.matchStatus === 'UNMATCHED' ? (
          <select
            value=""
            disabled={disabled}
            aria-label="Resolve product match"
            className="match-picker match-picker-unresolved"
            onChange={(e) => onSetMatch(e.target.value === '__new__' ? null : e.target.value)}
          >
            <option value="" disabled>
              {item.matchCandidates.length} existing products — choose one
            </option>
            {item.matchCandidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
            <option value="__new__">Add as new product</option>
          </select>
        ) : item.matchStatus === 'MATCHED' ? (
          <span className="muted">Matched: {item.matchedProduct?.name ?? 'existing product'}</span>
        ) : (
          <span className="muted">New product</span>
        )}
      </td>
      {visibleColumns.barcode ? (
        <td data-label="Barcode">
          {item.matchStatus === 'NEW' && editing ? (
            <input
              value={item.barcodeValue ?? ''}
              disabled={disabled}
              aria-label="Barcode override"
              placeholder="Auto-generated"
              onChange={(e) => onEditField({ barcodeValue: e.target.value.trim() || null })}
            />
          ) : (
            item.barcodeValue ?? (item.matchStatus === 'NEW' ? <span className="muted">Auto</span> : '—')
          )}
        </td>
      ) : null}
      {visibleColumns.batchNo ? (
        <td data-label="Batch No.">
          {editBatchExp ? (
            <input
              value={item.batchNo}
              disabled={disabled}
              aria-label="Corrected batch number"
              aria-invalid={invalid('batchNo')}
              onChange={(e) => onEditField({ batchNo: e.target.value })}
            />
          ) : (
            item.batchNo
          )}
          {fieldHint('batchNo')}
        </td>
      ) : null}
      {visibleColumns.expDate ? (
        <td className="col-center" data-label="Exp. Date">
          {editBatchExp ? (
            <input
              type="date"
              value={isUsableExpiry(item.expDate) ? item.expDate : ''}
              disabled={disabled}
              aria-label="Corrected expiry date"
              aria-invalid={invalid('expDate')}
              onChange={(e) => onEditField({ expDate: e.target.value })}
            />
          ) : (
            item.expDate
          )}
          {fieldHint('expDate')}
        </td>
      ) : null}
      <td className="col-num" data-label="MRP">
        {editing ? (
          <MoneyInput
            paise={item.mrpPaise}
            disabled={disabled}
            ariaLabel="MRP"
            onPaise={(paise) => onEditField({ mrpPaise: paise })}
          />
        ) : (
          rupees(item.mrpPaise)
        )}
      </td>
      <td className="col-num" data-label="Purchase Rate">
        {editing ? (
          <MoneyInput
            paise={item.purchaseCostPaise ?? 0}
            disabled={disabled}
            ariaLabel="Purchase Rate"
            minZero
            onPaise={(paise) => onEditField({ purchaseCostPaise: paise })}
          />
        ) : (
          rupees(item.purchaseCostPaise)
        )}
        {perTabletCostPaise != null ? <div className="muted">{rupees(perTabletCostPaise)} / tablet</div> : null}
        {fieldHint('purchaseCost')}
        {editing ? (
          <div className="unit-toggle" role="group" aria-label="Rate on bill">
            <button
              type="button"
              className={rateBasis === 'FLAT' ? 'active' : undefined}
              disabled={disabled}
              onClick={() => onSetRateBasis('FLAT')}
            >
              Flat rate + GST
            </button>
            <button
              type="button"
              className={rateBasis === 'NET' ? 'active' : undefined}
              disabled={disabled}
              onClick={() => onSetRateBasis('NET')}
            >
              Net rate (incl. GST)
            </button>
          </div>
        ) : null}
      </td>
      <td className="col-num" data-label="Quantity">
        {editing ? (
          <input
            type="number"
            step="1"
            min="1"
            value={item.quantity}
            disabled={disabled}
            aria-label="Quantity"
            onChange={(e) => onEditField({ quantity: Math.max(1, Math.round(Number(e.target.value) || 1)) })}
          />
        ) : (
          item.quantity
        )}
      </td>
      <td className="col-num" data-label="Sale Rate (excl. GST)">
        {/* One shared editor with Inventory → Edit product (components/SaleRateEditor.tsx), so
         *  setting a strip or tablet price works the same on both screens. Sale Rate is stored in
         *  the toggle's unit; the existing editReviewField() path re-derives strip/tablet prices. */}
        <SaleRateEditor
          idPrefix={`sale-rate-${item.id}`}
          stripPricePaise={stripRow ? (item.sellingPricePaise ?? item.saleRatePaise) : item.saleRatePaise}
          unitsPerPack={stripRow ? item.packSize : null}
          unit={saleRateUnit}
          onUnitChange={onSetSaleRateUnit}
          onChange={(rate) =>
            onEditField({
              saleRatePaise: stripRow && saleRateUnit === 'TABLET' ? rate.unitExGstPaise : rate.packExGstPaise,
            })
          }
          gstRatePercent={totalGstRatePercent(item)}
          mrpStripPaise={item.mrpPaise}
          editing={editing}
          disabled={disabled}
        />
        {fieldHint('saleRate')}
      </td>
      {visibleColumns.salesTotal ? (
        <td className="col-num" data-label="Sales total (incl. GST)">{salesPaise == null ? '—' : rupees(salesPaise)}</td>
      ) : null}
      {visibleColumns.free ? (
        <td className="col-num" data-label="Free">
          {editing ? (
            <input
              type="number"
              step="1"
              min="0"
              value={item.freeQty ?? ''}
              disabled={disabled}
              aria-label="Free quantity"
              onChange={(e) => {
                const parsed = Math.round(Number(e.target.value));
                onEditField({ freeQty: Number.isFinite(parsed) && parsed >= 0 ? parsed : null });
              }}
            />
          ) : (
            (item.freeQty ?? '—')
          )}
        </td>
      ) : null}
      {visibleColumns.scheme ? (
        <td data-label="Scheme">
          {editing ? (
            <input
              value={item.scheme ?? ''}
              disabled={disabled}
              aria-label="Scheme"
              onChange={(e) => onEditField({ scheme: e.target.value.trim() || null })}
            />
          ) : (
            (item.scheme ?? '—')
          )}
        </td>
      ) : null}
      {visibleColumns.schPercent ? (
        <td className="col-num" data-label="Sch %">
          {editing ? (
            <input
              type="number"
              step="0.01"
              min="0"
              max="100"
              value={item.schemePercent ?? ''}
              disabled={disabled}
              aria-label="Scheme %"
              onChange={(e) => {
                const v = Number(e.target.value);
                onEditField({ schemePercent: e.target.value === '' ? null : Number.isFinite(v) ? v : null });
              }}
            />
          ) : (
            (item.schemePercent ?? '—')
          )}
        </td>
      ) : null}
      {visibleColumns.discPercent ? (
        <td className="col-num" data-label="Disc %">
          {editing ? (
            <input
              type="number"
              step="0.01"
              min="0"
              max="100"
              value={item.discountPercent ?? ''}
              disabled={disabled}
              aria-label="Discount %"
              onChange={(e) => {
                const v = Number(e.target.value);
                onEditField({ discountPercent: e.target.value === '' ? null : Number.isFinite(v) ? v : null });
              }}
            />
          ) : (
            (item.discountPercent ?? '—')
          )}
        </td>
      ) : null}
      <td className="col-num" data-label="Tablets / strip">
        {stripRow ? (
          <>
            {editing ? (
              <input
                type="number"
                step="1"
                min="1"
                value={item.packSize ?? ''}
                disabled={disabled}
                aria-label="Tablets per strip"
                aria-invalid={invalid('packSize')}
                onChange={(e) => {
                  const parsed = Math.round(Number(e.target.value));
                  onEditField({ packSize: Number.isFinite(parsed) && parsed > 0 ? parsed : null });
                }}
              />
            ) : (
              (item.packSize ?? '—')
            )}
            {tabletQty != null ? (
              <div className="muted">
                {item.quantity} × {item.packSize} = {tabletQty} tablets
              </div>
            ) : (
              <div className="muted">tablets in 1 strip</div>
            )}
            {fieldHint('packSize')}
          </>
        ) : editing ? (
          <input
            type="number"
            step="1"
            min="1"
            value={item.packSize ?? ''}
            disabled={disabled}
            aria-label="Pack size"
            onChange={(e) => onEditField({ packSize: Math.max(1, Math.round(Number(e.target.value) || 1)) })}
          />
        ) : (
          (item.packSize ?? '—')
        )}
      </td>
      {visibleColumns.purchaseUnit ? (
        <td data-label="Purchase Unit">
          {editing ? (
            <select
              value={item.purchaseUnit ?? ''}
              disabled={disabled}
              aria-label="Purchase unit"
              onChange={(e) => onEditField({ purchaseUnit: e.target.value as PurchaseUnit })}
            >
              {PURCHASE_UNITS.map((unit) => (
                <option key={unit} value={unit}>
                  {unit}
                </option>
              ))}
            </select>
          ) : (
            (item.purchaseUnit ?? '—')
          )}
        </td>
      ) : null}
      {visibleColumns.baseUnit ? (
        <td data-label="Base Unit">
          {editing ? (
            <select
              value={item.baseUnit ?? ''}
              disabled={disabled}
              aria-label="Base unit"
              onChange={(e) => onEditField({ baseUnit: e.target.value as PurchaseBaseUnit })}
            >
              {PURCHASE_BASE_UNITS.map((unit) => (
                <option key={unit} value={unit}>
                  {unit}
                </option>
              ))}
            </select>
          ) : (
            (item.baseUnit ?? '—')
          )}
        </td>
      ) : null}
      {visibleColumns.amount ? <td className="col-num" data-label="Amount">{rupees(item.amountPaise)}</td> : null}
      {visibleColumns.taxableAmount ? <td className="col-num" data-label="Taxable Amount">{rupees(item.taxablePaise)}</td> : null}
      {visibleColumns.gstPercent ? (
        <td className="col-num" data-label="GST %">
          {editing ? (
            <input
              type="number"
              step="0.01"
              min="0"
              value={item.cgstPercent + item.sgstPercent + item.igstPercent}
              disabled={disabled}
              aria-label="GST %"
              onChange={(e) => {
                const total = Number(e.target.value) || 0;
                onEditField(
                  taxType === 'IGST'
                    ? { igstPercent: total }
                    : { cgstPercent: total / 2, sgstPercent: total / 2 },
                );
              }}
            />
          ) : (
            item.cgstPercent + item.sgstPercent + item.igstPercent
          )}
        </td>
      ) : null}
      {visibleColumns.gstAmount ? (
        <td className="col-num" data-label="GST Amt">{rupees(item.cgstPaise + item.sgstPaise + item.igstPaise)}</td>
      ) : null}
      {visibleColumns.cgstPercent ? (
        <td className="col-num" data-label="CGST %">
          {taxType === 'IGST' ? (
            '—'
          ) : editing ? (
            <input
              type="number"
              step="0.01"
              min="0"
              value={item.cgstPercent}
              disabled={disabled}
              aria-label="CGST %"
              onChange={(e) => onEditField({ cgstPercent: Number(e.target.value) || 0 })}
            />
          ) : (
            item.cgstPercent
          )}
        </td>
      ) : null}
      {visibleColumns.sgstPercent ? (
        <td className="col-num" data-label="SGST %">
          {taxType === 'IGST' ? (
            '—'
          ) : editing ? (
            <input
              type="number"
              step="0.01"
              min="0"
              value={item.sgstPercent}
              disabled={disabled}
              aria-label="SGST %"
              onChange={(e) => onEditField({ sgstPercent: Number(e.target.value) || 0 })}
            />
          ) : (
            item.sgstPercent
          )}
        </td>
      ) : null}
      {visibleColumns.cgstAmount ? (
        <td className="col-num" data-label="CGST Amt">{taxType === 'IGST' ? '—' : rupees(item.cgstPaise)}</td>
      ) : null}
      {visibleColumns.sgstAmount ? (
        <td className="col-num" data-label="SGST Amt">{taxType === 'IGST' ? '—' : rupees(item.sgstPaise)}</td>
      ) : null}
      {visibleColumns.taxType ? (
        <td data-label="Tax Type">
          {editing ? (
            <select
              value={taxType}
              disabled={disabled}
              aria-label="Tax type"
              onChange={(e) => onSetTaxType(e.target.value as TaxType)}
            >
              <option value="CGST_SGST">CGST+SGST</option>
              <option value="IGST">IGST</option>
            </select>
          ) : taxType === 'IGST' ? (
            'IGST'
          ) : (
            'CGST+SGST'
          )}
        </td>
      ) : null}
      {visibleColumns.igstPercent ? (
        <td className="col-num" data-label="IGST %">
          {taxType !== 'IGST' ? (
            '—'
          ) : editing ? (
            <input
              type="number"
              step="0.01"
              min="0"
              value={item.igstPercent}
              disabled={disabled}
              aria-label="IGST %"
              onChange={(e) => onEditField({ igstPercent: Number(e.target.value) || 0 })}
            />
          ) : (
            item.igstPercent
          )}
        </td>
      ) : null}
      {visibleColumns.igstAmount ? (
        <td className="col-num" data-label="IGST Amt">{taxType !== 'IGST' ? '—' : rupees(item.igstPaise)}</td>
      ) : null}
      {visibleColumns.purchaseTotal ? (
        <td className="col-num" data-label="Purchase total (incl. GST)">{rupees(item.totalPaise)}</td>
      ) : null}
      {visibleColumns.tabletPrice ? (
        <td data-label="Tablet Price (excl. GST)" className={stripRow || item.unitSellingPricePaise != null ? 'col-num' : 'col-num muted'}>
          {editing ? (
            <MoneyInput
              paise={
                item.unitSellingPricePaise != null
                  ? item.unitSellingPricePaise
                  : item.packSize
                    ? Math.round(item.saleRatePaise / item.packSize)
                    : item.saleRatePaise
              }
              disabled={disabled}
              ariaLabel="Tablet price"
              onPaise={(paise) => onEditField({ unitSellingPricePaise: paise })}
            />
          ) : item.unitSellingPricePaise != null ? (
            rupees(item.unitSellingPricePaise)
          ) : item.packSize ? (
            rupees(Math.round(item.saleRatePaise / item.packSize))
          ) : (
            '—'
          )}
        </td>
      ) : null}
      {visibleColumns.profit ? <td className="col-num" data-label="Profit">{profitPaise == null ? '—' : rupees(profitPaise)}</td> : null}
      {visibleColumns.margin ? (
        <td className="col-num" data-label="Margin">{marginPct == null ? '—' : `${marginPct.toFixed(1)}%`}</td>
      ) : null}
      {visibleColumns.sku ? <td data-label="SKU">{item.productSku ?? '—'}</td> : null}
      {visibleColumns.catalogPack ? <td data-label="Pack">{item.productPackLabel ?? '—'}</td> : null}
      {visibleColumns.catalogGstPercent ? (
        <td className="col-num" data-label="GST %">{item.productGstRatePercent == null ? '—' : item.productGstRatePercent}</td>
      ) : null}
      {visibleColumns.pharmacy ? (
        <td data-label="Pharmacy">{item.productIsPharmacy == null ? '—' : item.productIsPharmacy ? 'Yes' : 'No'}</td>
      ) : null}
      <td className="review-actions sticky-col sticky-col-actions col-center" data-label="Actions">
        <div className="row-actions">
          {item.parseStatus === 'REVIEW_REQUIRED' ? (
            <label className="accept-parse">
              <input
                type="checkbox"
                disabled={disabled || !hasHsn(item) || !isUsableBatch(item.batchNo) || !isUsableExpiry(item.expDate)}
                checked={false}
                onChange={onAcceptParse}
              />
              Accept
            </label>
          ) : null}
          <TooltipButton
            type="button"
            className={editing ? 'ghost icon-btn done' : 'ghost icon-btn edit'}
            tooltip={editing ? 'Done' : 'Edit'}
            disabled={disabled}
            onClick={onToggleEdit}
          >
            {editing ? <IconCheck /> : <IconPencil />}
          </TooltipButton>
        </div>
      </td>
    </tr>
  );
}
