import { useEffect, useMemo, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  confirmPurchaseInvoice,
  getPurchaseInvoice,
  updatePurchaseInvoiceItems,
  type PurchaseBaseUnit,
  type PurchaseInvoiceItemView,
  type PurchaseInvoiceView,
  type PurchaseItemPatch,
  type PurchaseUnit,
} from '../../api/pos-api.js';
import { ApiError } from '../../api/client.js';
import { getAccessToken } from '../../lib/session.js';
import { ProductQrLabel } from '../../components/ProductQrLabel.js';

const PAGE_SIZE = 10;

// Phase 1 of import: every row is inserted as a new product with these
// defaults so Confirm can run without manual matching decisions. Purchase
// unit/base unit/pack size/purchase cost are editable per row (see
// ReviewRow) — these are just the starting values before a reviewer corrects
// them against the real invoice/product.
const DEFAULT_PURCHASE_UNIT: PurchaseUnit = 'UNIT';
const DEFAULT_BASE_UNIT: PurchaseBaseUnit = 'UNIT';
const DEFAULT_PACK_SIZE = 1;

const PURCHASE_UNITS: PurchaseUnit[] = ['STRIP', 'BOTTLE', 'BOX', 'TUBE', 'SACHET', 'UNIT'];
const PURCHASE_BASE_UNITS: PurchaseBaseUnit[] = ['TABLET', 'ML', 'G', 'CAPSULE', 'UNIT'];

interface PurchaseImportReviewPageProps {
  importId: string;
  onBack: () => void;
}

function rupees(paise: number | null | undefined): string {
  if (paise == null) return '';
  return (paise / 100).toFixed(2);
}

function isUsableBatch(batchNo: string): boolean {
  const value = batchNo.trim();
  return value.length > 0 && value.toUpperCase() !== 'UNKNOWN';
}

function isUsableExpiry(expDate: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(expDate) && expDate !== '1970-01-01' && expDate !== '0000-00-00';
}

function withImportDefaults(item: PurchaseInvoiceItemView): PurchaseInvoiceItemView {
  const packSize = item.packSize ?? DEFAULT_PACK_SIZE;
  return {
    ...item,
    matchStatus: 'NEW',
    productId: null,
    matchedProduct: null,
    purchaseUnit: item.purchaseUnit ?? DEFAULT_PURCHASE_UNIT,
    baseUnit: item.baseUnit ?? DEFAULT_BASE_UNIT,
    packSize,
    sellingPricePaise: item.sellingPricePaise ?? item.mrpPaise,
    baseQuantity: item.quantity * packSize,
  };
}

function rowReady(item: PurchaseInvoiceItemView): boolean {
  return (
    item.parseStatus === 'OK' &&
    Boolean(item.purchaseUnit) &&
    Boolean(item.baseUnit) &&
    (item.packSize ?? 0) > 0 &&
    item.purchaseCostPaise != null &&
    item.sellingPricePaise != null &&
    isUsableBatch(item.batchNo) &&
    isUsableExpiry(item.expDate)
  );
}

export function PurchaseImportReviewPage({ importId, onBack }: PurchaseImportReviewPageProps) {
  const token = getAccessToken();
  const [view, setView] = useState<PurchaseInvoiceView | null>(null);
  const [items, setItems] = useState<PurchaseInvoiceItemView[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [editingIds, setEditingIds] = useState<Set<string>>(new Set());
  const [showLabels, setShowLabels] = useState(false);

  useEffect(() => {
    if (!token) return;
    getPurchaseInvoice(token, importId)
      .then((invoice) => {
        setView(invoice);
        setItems(invoice.items.map(withImportDefaults));
        setPage(0);
        setShowLabels(false);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load invoice'))
      .finally(() => setLoading(false));
  }, [token, importId]);

  function acceptParse(id: string) {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, parseStatus: 'OK' } : item)));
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
    | 'quantity'
    | 'cgstPercent'
    | 'sgstPercent'
    | 'purchaseUnit'
    | 'baseUnit'
    | 'packSize'
    | 'purchaseCostPaise';

  function editReviewField(id: string, patch: Partial<Pick<PurchaseInvoiceItemView, EditableField>>) {
    setItems((current) =>
      current.map((item) => {
        if (item.id !== id) return item;
        const next = { ...item, ...patch };
        // quantity/packSize both drive baseQuantity — keep it in sync with
        // whichever one just changed, same as withImportDefaults on load.
        if ('quantity' in patch || 'packSize' in patch) {
          next.baseQuantity = next.quantity * (next.packSize ?? 0);
        }
        return next;
      }),
    );
    setStatus(null);
  }

  function toggleRowEdit(id: string) {
    setEditingIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const blockers = useMemo(() => {
    const review = items.filter((item) => item.parseStatus === 'REVIEW_REQUIRED').length;
    const missing = items.filter((item) => !rowReady(item)).length;
    return { review, missing };
  }, [items]);

  const totals = useMemo(
    () => ({
      ok: items.filter((item) => item.parseStatus === 'OK').length,
      review: items.filter((item) => item.parseStatus === 'REVIEW_REQUIRED').length,
      quantity: items.reduce((sum, item) => sum + item.quantity, 0),
      amountPaise: items.reduce((sum, item) => sum + item.amountPaise, 0),
      taxablePaise: items.reduce((sum, item) => sum + item.taxablePaise, 0),
      cgstPaise: items.reduce((sum, item) => sum + item.cgstPaise, 0),
      sgstPaise: items.reduce((sum, item) => sum + item.sgstPaise, 0),
      totalPaise: items.reduce((sum, item) => sum + item.totalPaise, 0),
    }),
    [items],
  );

  // Review-required rows first (so they surface on page 1 instead of being
  // buried among 100+ clean rows), S.No order preserved within each group.
  const sortedItems = useMemo(
    () =>
      items.slice().sort((a, b) => {
        if (a.parseStatus !== b.parseStatus) return a.parseStatus === 'REVIEW_REQUIRED' ? -1 : 1;
        return a.sNo - b.sNo;
      }),
    [items],
  );

  const canConfirm = view?.invoice.status === 'REVIEW' && blockers.review === 0 && items.every(rowReady);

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
      purchaseCostPaise: item.purchaseCostPaise,
      quantity: item.quantity,
      purchaseUnit: item.purchaseUnit ? (item.purchaseUnit as PurchaseUnit) : null,
      packSize: item.packSize,
      baseUnit: item.baseUnit ? (item.baseUnit as PurchaseBaseUnit) : null,
      sellingPricePaise: item.sellingPricePaise,
      parseStatus: item.parseStatus,
    }));
    return updatePurchaseInvoiceItems(token, importId, payload);
  }

  async function handleSave() {
    setError(null);
    setSaving(true);
    try {
      const updated = await persist();
      if (updated) {
        setView(updated);
        setItems(updated.items.map(withImportDefaults));
        setEditingIds(new Set());
        setStatus('Draft saved');
      }
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirm() {
    if (!token || !canConfirm) return;
    setError(null);
    setSaving(true);
    try {
      await persist();
      const summary = await confirmPurchaseInvoice(token, importId);
      setStatus(
        `Confirmed: ${summary.productsCreated} new products, ${summary.batchesCreated} new batches, ${summary.batchesUpdated} updated batches. Stock was not added — record stock separately.`,
      );
      const refreshed = await getPurchaseInvoice(token, importId);
      setView(refreshed);
      setItems(refreshed.items.map(withImportDefaults));
      setEditingIds(new Set());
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
          <p className="muted">
            {view.invoice.supplierName} · {view.invoice.billNo} · {view.invoice.billDate} ·{' '}
            {formatPaise(view.invoice.grandTotalPaise)}
          </p>
        </div>
        <div className="header-actions">
          <button type="button" className="ghost" onClick={onBack} disabled={saving}>
            Back
          </button>
          {!confirmed ? (
            <>
              <button type="button" className="ghost" onClick={() => void handleSave()} disabled={saving}>
                Save draft
              </button>
              <button type="button" onClick={() => void handleConfirm()} disabled={!canConfirm || saving}>
                {saving ? 'Working…' : 'Confirm import'}
              </button>
            </>
          ) : null}
          {confirmed && printLabelItems.length > 0 ? (
            <button type="button" className="ghost" onClick={() => setShowLabels((current) => !current)}>
              {showLabels ? 'Hide QR labels' : 'Print QR labels'}
            </button>
          ) : null}
        </div>
      </div>

      {view.invoice.validationWarnings.length > 0 ? (
        <div className="banner-warning" role="status">
          {view.invoice.validationWarnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}

      <p className="muted">
        Values below are exactly as read from the PDF. Click Edit on a row to correct any of its imported values
        before saving or confirming — editing locks again once you Save draft or Confirm import. Every row will be
        inserted as a new product on confirm; matching to existing products comes in a later update. Review{' '}
        {blockers.review}.
      </p>

      {!canConfirm && !confirmed ? (
        <p className="muted">
          Confirm stays disabled until every review row below has a usable batch and expiry, then is accepted.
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
        <div className="table-wrap">
          <table className="review-table">
            <thead>
              <tr>
                <th>S No</th>
                <th>HSN Code</th>
                <th>Product Name</th>
                <th>SKU</th>
                <th>Pack</th>
                <th>GST %</th>
                <th>Pharmacy</th>
                <th>Batch No.</th>
                <th>Exp. Date</th>
                <th>MRP (Pack)</th>
                <th>Sale Rate</th>
                <th>Quantity</th>
                <th>Purchase Unit</th>
                <th>Base Unit</th>
                <th>Pack Size</th>
                <th>Purchase Cost</th>
                <th>Amount</th>
                <th>Taxable Amount</th>
                <th>CGST %</th>
                <th>CGST Amount</th>
                <th>SGST %</th>
                <th>SGST Amount</th>
                <th>Total</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {pageItems.map((item) => (
                <ReviewRow
                  key={item.id}
                  item={item}
                  disabled={saving || confirmed}
                  editing={editingIds.has(item.id)}
                  onToggleEdit={() => toggleRowEdit(item.id)}
                  onAcceptParse={() => acceptParse(item.id)}
                  onEditField={(patch) => editReviewField(item.id, patch)}
                />
              ))}
            </tbody>
            <tfoot>
              <tr className="totals-row">
                {/* Spans S No .. Sale Rate, including the 4 catalog-snapshot columns. */}
                <td colSpan={11}>Total — all {items.length} rows ({totals.ok} OK, {totals.review} review)</td>
                <td>{totals.quantity}</td>
                <td />
                <td />
                <td />
                <td />
                <td>{rupees(totals.amountPaise)}</td>
                <td>{rupees(totals.taxablePaise)}</td>
                <td />
                <td>{rupees(totals.cgstPaise)}</td>
                <td />
                <td>{rupees(totals.sgstPaise)}</td>
                <td>{rupees(totals.totalPaise)}</td>
                <td />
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
    </div>
  );
}

function rupeesToPaise(value: string): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0;
}

function ReviewRow({
  item,
  disabled,
  editing,
  onToggleEdit,
  onAcceptParse,
  onEditField,
}: {
  item: PurchaseInvoiceItemView;
  disabled: boolean;
  editing: boolean;
  onToggleEdit: () => void;
  onAcceptParse: () => void;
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
        | 'quantity'
        | 'cgstPercent'
        | 'sgstPercent'
        | 'purchaseUnit'
        | 'baseUnit'
        | 'packSize'
        | 'purchaseCostPaise'
      >
    >,
  ) => void;
}) {
  const reviewRequired = item.parseStatus === 'REVIEW_REQUIRED';
  const editBatchExp = editing || reviewRequired;
  return (
    <tr className={reviewRequired ? 'row-amber' : undefined}>
      <td>{item.sNo}</td>
      <td>
        {editing ? (
          <input
            value={item.hsnCode ?? ''}
            disabled={disabled}
            aria-label="HSN code"
            onChange={(e) => onEditField({ hsnCode: e.target.value })}
          />
        ) : (
          item.hsnCode ?? ''
        )}
      </td>
      <td className="review-name">
        {editing ? (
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
      {/* Catalog snapshot — read-only, filled server-side when the row is linked to a
          product. Blank until Confirm creates/links one. */}
      <td className="muted">{item.productSku ?? '—'}</td>
      <td className="muted">{item.productPackLabel ?? '—'}</td>
      <td className="muted">
        {item.productGstRatePercent == null ? '—' : item.productGstRatePercent}
      </td>
      <td className="muted">
        {item.productIsPharmacy == null ? '—' : item.productIsPharmacy ? 'Yes' : 'No'}
      </td>
      <td>
        {editBatchExp ? (
          <input
            value={item.batchNo}
            disabled={disabled}
            aria-label="Corrected batch number"
            onChange={(e) => onEditField({ batchNo: e.target.value })}
          />
        ) : (
          item.batchNo
        )}
      </td>
      <td>
        {editBatchExp ? (
          <input
            type="date"
            value={isUsableExpiry(item.expDate) ? item.expDate : ''}
            disabled={disabled}
            aria-label="Corrected expiry date"
            onChange={(e) => onEditField({ expDate: e.target.value })}
          />
        ) : (
          item.expDate
        )}
      </td>
      <td>
        {editing ? (
          <input
            type="number"
            step="0.01"
            value={rupees(item.mrpPaise)}
            disabled={disabled}
            aria-label="MRP"
            onChange={(e) => onEditField({ mrpPaise: rupeesToPaise(e.target.value) })}
          />
        ) : (
          rupees(item.mrpPaise)
        )}
      </td>
      <td>
        {editing ? (
          <input
            type="number"
            step="0.01"
            value={rupees(item.saleRatePaise)}
            disabled={disabled}
            aria-label="Sale rate"
            onChange={(e) => onEditField({ saleRatePaise: rupeesToPaise(e.target.value) })}
          />
        ) : (
          rupees(item.saleRatePaise)
        )}
      </td>
      <td>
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
      <td>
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
      <td>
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
      <td>
        {editing ? (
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
      <td>
        {editing ? (
          <input
            type="number"
            step="0.01"
            min="0"
            value={rupees(item.purchaseCostPaise)}
            disabled={disabled}
            aria-label="Purchase cost"
            onChange={(e) => onEditField({ purchaseCostPaise: Math.max(0, rupeesToPaise(e.target.value)) })}
          />
        ) : (
          rupees(item.purchaseCostPaise)
        )}
      </td>
      <td>{rupees(item.amountPaise)}</td>
      <td>{rupees(item.taxablePaise)}</td>
      <td>
        {editing ? (
          <input
            type="number"
            step="0.01"
            value={item.cgstPercent}
            disabled={disabled}
            aria-label="CGST %"
            onChange={(e) => onEditField({ cgstPercent: Number(e.target.value) || 0 })}
          />
        ) : (
          item.cgstPercent
        )}
      </td>
      <td>{rupees(item.cgstPaise)}</td>
      <td>
        {editing ? (
          <input
            type="number"
            step="0.01"
            value={item.sgstPercent}
            disabled={disabled}
            aria-label="SGST %"
            onChange={(e) => onEditField({ sgstPercent: Number(e.target.value) || 0 })}
          />
        ) : (
          item.sgstPercent
        )}
      </td>
      <td>{rupees(item.sgstPaise)}</td>
      <td>{rupees(item.totalPaise)}</td>
      <td>
        {item.parseStatus === 'REVIEW_REQUIRED' ? (
          <label className="accept-parse">
            <input
              type="checkbox"
              disabled={disabled || !isUsableBatch(item.batchNo) || !isUsableExpiry(item.expDate)}
              checked={false}
              onChange={onAcceptParse}
            />
            Accept
          </label>
        ) : (
          item.parseStatus
        )}
      </td>
      <td>
        <button type="button" className="ghost" disabled={disabled} onClick={onToggleEdit}>
          {editing ? 'Done' : 'Edit'}
        </button>
      </td>
    </tr>
  );
}
