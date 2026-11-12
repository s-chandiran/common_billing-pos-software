import { useEffect, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import { getSale, type SaleDetail } from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken, userHasPermission } from '../lib/session.js';
import { requestAddOn } from '../lib/add-on-bill.js';
import { TooltipButton } from './TooltipButton.js';
import { ReorderModal } from './ReorderModal.js';

const STATUS_LABELS: Record<string, string> = {
  COMPLETED: 'Completed',
  CANCELLED: 'Returned',
  VOID: 'Void',
};

interface SaleDetailModalProps {
  saleId: string;
  onClose: () => void;
}

/** Bill detail: line items, tax split and tenders. Fetches on open. Its one action is
 *  "+ Add items" — an add-on bill (docs/domain/sale-add-on-bill.md), never an edit. */
export function SaleDetailModal({ saleId, onClose }: SaleDetailModalProps) {
  const token = getAccessToken();
  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setError('Your session has expired. Reload the page and sign in again.');
      return;
    }
    let cancelled = false;
    setSale(null);
    setError(null);
    getSale(token, saleId)
      .then((data) => {
        if (!cancelled) setSale(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof ApiError || err instanceof Error ? err.message : 'Could not load bill');
      });
    return () => {
      cancelled = true;
    };
  }, [token, saleId]);

  const [reorderOpen, setReorderOpen] = useState(false);

  useEffect(() => {
    // While the reorder modal is open on top, Escape belongs to it alone.
    if (reorderOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, reorderOpen]);

  // Server-computed eligibility (COMPLETED + today's shop-local day); POST /v1/sales re-checks.
  const canAddItems = Boolean(sale?.addOnEligible) && userHasPermission('sales.create');
  // Reorder works from any bill (RO-3) — the source is only a reference.
  const canReorder = Boolean(sale && sale.items.length > 0) && userHasPermission('sales.create');

  function handleAddItems() {
    if (!sale) return;
    // Link to the root bill: the server would resolve it anyway, and the banner/print
    // should name the bill the customer was first given.
    const root = sale.parentSale ?? { id: sale.id, invoiceNumber: sale.invoiceNumber };
    requestAddOn({
      saleId: root.id,
      invoiceNumber: root.invoiceNumber,
      customerName: sale.patientName ?? '',
      customerPhone: sale.patientPhone ?? '',
      customerAge: sale.patientAge != null ? String(sale.patientAge) : '',
      customerAddress: sale.patientAddress ?? '',
      doctorName: sale.doctorName ?? '',
    });
    onClose();
  }

  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label="Bill detail"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header-row">
          <h3>{sale ? `Bill ${sale.invoiceNumber}` : 'Bill detail'}</h3>
          <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={onClose}>
            ✕
          </TooltipButton>
        </div>

        {error ? <p className="error">{error}</p> : null}
        {!sale && !error ? <p className="muted">Loading…</p> : null}

        {sale ? (
          <>
            <p className="muted" style={{ margin: 0 }}>
              {new Date(sale.createdAt).toLocaleString()} · {STATUS_LABELS[sale.status] ?? sale.status}
              {sale.hasReturns && sale.status === 'COMPLETED' ? ' · Partially returned' : ''}
              {sale.patientName ? ` · ${sale.patientName}` : ''}
              {sale.doctorName ? ` · Dr. ${sale.doctorName}` : ''}
            </p>
            {sale.parentSale ? (
              <p className="muted" style={{ margin: 0 }}>
                Add-on to bill <strong>{sale.parentSale.invoiceNumber}</strong>
              </p>
            ) : null}
            {sale.addOns.length > 0 ? (
              <p className="muted" style={{ margin: 0 }}>
                Add-on bills:{' '}
                {sale.addOns
                  .map((a) => `${a.invoiceNumber} (${formatPaise(a.totalPaise)}${a.status === 'COMPLETED' ? '' : `, ${STATUS_LABELS[a.status] ?? a.status}`})`)
                  .join(', ')}
              </p>
            ) : null}
            <div className="table-wrap">
              <table className="dashboard-table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="col-num">Qty</th>
                    <th className="col-num">Returned</th>
                    <th className="col-num">Rate</th>
                    <th className="col-num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {sale.items.map((item, index) => (
                    <tr key={`${item.productName}-${index}`}>
                      <td>
                        {item.productName}
                        {item.batchNumber ? (
                          <div className="muted" style={{ fontSize: '0.75rem' }}>
                            Batch {item.batchNumber}
                            {item.expiryDate ? ` · Exp ${item.expiryDate}` : ''}
                          </div>
                        ) : null}
                      </td>
                      <td className="col-num">{item.quantity}</td>
                      <td className="col-num">{item.returnedQuantity > 0 ? item.returnedQuantity : '—'}</td>
                      <td className="col-num">{formatPaise(item.unitPricePaise)}</td>
                      <td className="col-num">{formatPaise(item.lineTotalPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ display: 'grid', gap: 4, justifyItems: 'end' }}>
              {sale.discountPaise > 0 ? <span>Discount: −{formatPaise(sale.discountPaise)}</span> : null}
              <span className="muted">Includes GST: {formatPaise(sale.taxPaise)}</span>
              <strong>Total: {formatPaise(sale.totalPaise)}</strong>
              <span className="muted">
                Paid by{' '}
                {sale.payments.length
                  ? sale.payments.map((p) => `${p.method} ${formatPaise(p.amountPaise)}`).join(' + ')
                  : '—'}
              </span>
            </div>
            {canAddItems || canReorder ? (
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                {canReorder ? (
                  <TooltipButton
                    type="button"
                    className={canAddItems ? 'ghost' : undefined}
                    tooltip="Repeat purchase: start a NEW bill with these medicines at today's price and stock. This bill is not changed."
                    onClick={() => setReorderOpen(true)}
                  >
                    ↻ Reorder
                  </TooltipButton>
                ) : null}
                {canAddItems ? (
                  <TooltipButton
                    type="button"
                    tooltip="Customer wants more items: start a new bill linked to this one. This bill is not changed."
                    onClick={handleAddItems}
                  >
                    + Add items
                  </TooltipButton>
                ) : null}
              </div>
            ) : null}
            {reorderOpen ? (
              <ReorderModal
                saleId={sale.id}
                onClose={() => setReorderOpen(false)}
                onLoaded={onClose}
              />
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
