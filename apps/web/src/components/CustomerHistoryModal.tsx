import { useEffect, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import { listSales, type Customer, type SaleListResult, type SaleStatus } from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken } from '../lib/session.js';
import { SaleDetailModal } from './SaleDetailModal.js';
import { IconEye } from './ActionIcons.js';
import { TooltipButton } from './TooltipButton.js';

const PAGE_SIZE = 20;

const STATUS_LABELS: Record<SaleStatus, string> = {
  COMPLETED: 'Completed',
  CANCELLED: 'Returned',
  VOID: 'Void',
};

interface CustomerHistoryModalProps {
  customer: Customer;
  onClose: () => void;
}

/** Bills linked to one customer through sales.customer_id, newest first. */
export function CustomerHistoryModal({ customer, onClose }: CustomerHistoryModalProps) {
  const token = getAccessToken();
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<SaleListResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openSaleId, setOpenSaleId] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setError('Your session has expired. Reload the page and sign in again.');
      return;
    }
    let cancelled = false;
    setError(null);
    listSales(token, { customerId: customer.id, page, pageSize: PAGE_SIZE })
      .then((data) => {
        if (!cancelled) setResult(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof ApiError || err instanceof Error ? err.message : 'Could not load history');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, customer.id, page]);

  const totalPages = result ? Math.max(1, Math.ceil(result.total / PAGE_SIZE)) : 1;

  return (
    <>
      <div className="modal-overlay" role="presentation" onClick={onClose}>
        <div
          className="modal modal-wide"
          role="dialog"
          aria-modal="true"
          aria-label={`Purchase history for ${customer.name}`}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="modal-header-row">
            <h3>Purchase history — {customer.name}</h3>
            <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={onClose}>
              ✕
            </TooltipButton>
          </div>
          <p className="muted" style={{ margin: 0 }}>
            {customer.phone ?? 'No phone'}
            {result ? ` · ${result.total} bill${result.total === 1 ? '' : 's'}` : ''}
          </p>

          {error ? <p className="error">{error}</p> : null}
          {!result && !error ? <p className="muted">Loading…</p> : null}

          {result && result.items.length === 0 ? (
            <p className="muted list-empty">
              No bills linked to this customer yet. Bills are linked when the customer&apos;s name and
              phone are entered at POS checkout.
            </p>
          ) : null}

          {result && result.items.length > 0 ? (
            <>
              <div className="table-wrap">
                <table className="dashboard-table table-card-mobile">
                  <thead>
                    <tr>
                      <th>Bill No.</th>
                      <th>Date</th>
                      <th>Items</th>
                      <th>Payment</th>
                      <th>Total</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.items.map((sale) => (
                      <tr key={sale.id}>
                        <td data-label="Bill No.">
                          <button type="button" className="link-button" onClick={() => setOpenSaleId(sale.id)}>
                            {sale.invoiceNumber}
                          </button>
                        </td>
                        <td data-label="Date">{new Date(sale.createdAt).toLocaleString()}</td>
                        <td data-label="Items">{sale.itemCount}</td>
                        <td data-label="Payment">{sale.paymentMethods.join(', ') || '—'}</td>
                        <td data-label="Total">{formatPaise(sale.totalPaise)}</td>
                        <td data-label="Status">{STATUS_LABELS[sale.status] ?? sale.status}</td>
                        <td data-label="Actions">
                          <TooltipButton
                            type="button"
                            className="ghost icon-btn view"
                            tooltip={`View ${sale.invoiceNumber}`}
                            onClick={() => setOpenSaleId(sale.id)}
                          >
                            <IconEye />
                          </TooltipButton>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 ? (
                <div className="row-actions">
                  <button type="button" className="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                    Previous
                  </button>
                  <span className="muted">
                    Page {page} of {totalPages}
                  </span>
                  <button
                    type="button"
                    className="ghost"
                    disabled={page >= totalPages}
                    onClick={() => setPage(page + 1)}
                  >
                    Next
                  </button>
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
      {openSaleId ? <SaleDetailModal saleId={openSaleId} onClose={() => setOpenSaleId(null)} /> : null}
    </>
  );
}
