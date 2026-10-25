import { useEffect, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import { getSale, type SaleDetail } from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken } from '../lib/session.js';
import { TooltipButton } from './TooltipButton.js';

const STATUS_LABELS: Record<string, string> = {
  COMPLETED: 'Completed',
  CANCELLED: 'Returned',
  VOID: 'Void',
};

interface SaleDetailModalProps {
  saleId: string;
  onClose: () => void;
}

/** Read-only bill detail: line items, tax split and tenders. Fetches on open. */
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

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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
            <div className="table-wrap">
              <table className="dashboard-table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th style={{ textAlign: 'right' }}>Qty</th>
                    <th style={{ textAlign: 'right' }}>Returned</th>
                    <th style={{ textAlign: 'right' }}>Rate</th>
                    <th style={{ textAlign: 'right' }}>Amount</th>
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
                      <td style={{ textAlign: 'right' }}>{item.quantity}</td>
                      <td style={{ textAlign: 'right' }}>{item.returnedQuantity > 0 ? item.returnedQuantity : '—'}</td>
                      <td style={{ textAlign: 'right' }}>{formatPaise(item.unitPricePaise)}</td>
                      <td style={{ textAlign: 'right' }}>{formatPaise(item.lineTotalPaise)}</td>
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
          </>
        ) : null}
      </div>
    </div>
  );
}
