import { useEffect, useRef, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  getSale,
  returnSale,
  type RefundMethod,
  type ReturnSaleResult,
  type SaleDetail,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken } from '../lib/session.js';
import { TooltipButton } from './TooltipButton.js';

const REFUND_METHOD_LABELS: Record<RefundMethod, string> = {
  CASH: 'Cash',
  CARD: 'Card',
  UPI: 'UPI',
  STORE_CREDIT: 'Store credit',
};

interface ReturnModalProps {
  saleId: string;
  onClose: () => void;
  /** Called after a successful return so the caller (SalesPage) can refresh its list/detail. */
  onDone: () => void;
}

/** Quantity to return per line, keyed by saleItemId. Only lines with `remaining > 0` get a row. */
type Quantities = Record<string, number>;

function remainingOf(item: SaleDetail['items'][number]): number {
  return item.quantity - item.returnedQuantity;
}

/** Counter screen for a partial or full return of a COMPLETED bill. Fetches the bill's current
 *  line state (sold/returned/remaining), lets the cashier type a quantity to return per line
 *  (capped at `remaining`, tablets — not strips, see cart.ts's strip/tablet convention), and
 *  submits to POST /v1/sales/:id/returns. The server always re-validates `remaining` and the
 *  refund amount from a fresh, row-locked read — the quantities shown here are a UX convenience
 *  only, never trusted as the source of truth. */
export function ReturnModal({ saleId, onClose, onDone }: ReturnModalProps) {
  const token = getAccessToken();
  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [quantities, setQuantities] = useState<Quantities>({});
  const [reason, setReason] = useState('');
  const [refundMethod, setRefundMethod] = useState<RefundMethod>('CASH');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<ReturnSaleResult | null>(null);

  // Reuse the same clientTransactionId when retrying an identical return after a failure (same
  // convention as PosPage's checkout) — any change to quantities/reason produces a new key and
  // therefore a new id, since the server rejects reusing an id with a different payload.
  const pendingReturn = useRef<{ key: string; id: string } | null>(null);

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

  function setQuantity(saleItemId: string, value: number, max: number) {
    const clamped = Math.max(0, Math.min(Math.trunc(value) || 0, max));
    setQuantities((prev) => ({ ...prev, [saleItemId]: clamped }));
  }

  const linesToReturn = Object.entries(quantities).filter(([, qty]) => qty > 0);
  const canSubmit = sale?.status === 'COMPLETED' && linesToReturn.length > 0 && !submitting;

  async function handleSubmit() {
    if (!token || !sale) return;
    const items = linesToReturn.map(([saleItemId, quantity]) => ({ saleItemId, quantity }));
    const trimmedReason = reason.trim();
    const key = JSON.stringify({ items, reason: trimmedReason, refundMethod });
    if (pendingReturn.current?.key !== key) {
      pendingReturn.current = { key, id: crypto.randomUUID() };
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await returnSale(token, saleId, {
        clientTransactionId: pendingReturn.current.id,
        items,
        ...(trimmedReason ? { reason: trimmedReason } : {}),
        refundMethod,
      });
      setResult(res);
      onDone();
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Could not process the return');
    } finally {
      setSubmitting(false);
    }
  }

  const returnableItems = sale?.items.filter((item) => remainingOf(item) > 0) ?? [];

  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label="Return items"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header-row">
          <h3>{sale ? `Return — Bill ${sale.invoiceNumber}` : 'Return items'}</h3>
          <TooltipButton type="button" className="ghost icon-btn" tooltip="Close" onClick={onClose}>
            ✕
          </TooltipButton>
        </div>

        {error ? <p className="error">{error}</p> : null}
        {!sale && !error ? <p className="muted">Loading…</p> : null}

        {sale && sale.status !== 'COMPLETED' ? (
          <p className="error">This bill is {sale.status === 'CANCELLED' ? 'already fully returned' : sale.status.toLowerCase()} — nothing left to return.</p>
        ) : null}

        {result ? (
          <div style={{ display: 'grid', gap: 8 }}>
            <p style={{ margin: 0 }}>
              <strong>Return {result.returnNumber} recorded.</strong>
            </p>
            <p className="muted" style={{ margin: 0 }}>
              {result.refundMethod === 'STORE_CREDIT' ? (
                <>
                  Refund of <strong>{formatPaise(result.totalRefundPaise)}</strong> added to the
                  customer&apos;s store credit — nothing paid out at the counter.
                </>
              ) : (
                <>
                  Refund due: <strong>{formatPaise(result.totalRefundPaise)}</strong> as{' '}
                  {REFUND_METHOD_LABELS[result.refundMethod]} — settle this with the customer. No payment
                  has been processed automatically.
                </>
              )}
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <TooltipButton type="button" className="primary" tooltip="Close" onClick={onClose}>
                Done
              </TooltipButton>
            </div>
          </div>
        ) : sale && sale.status === 'COMPLETED' ? (
          returnableItems.length === 0 ? (
            <p className="muted list-empty">Every line on this bill has already been fully returned.</p>
          ) : (
            <>
              <div className="table-wrap">
                <table className="dashboard-table table-card-mobile label-stack">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th style={{ textAlign: 'right' }}>Sold</th>
                      <th style={{ textAlign: 'right' }}>Returned</th>
                      <th style={{ textAlign: 'right' }}>Remaining</th>
                      <th style={{ textAlign: 'right' }}>Return qty</th>
                    </tr>
                  </thead>
                  <tbody>
                    {returnableItems.map((item) => {
                      const remaining = remainingOf(item);
                      const qty = quantities[item.saleItemId] ?? 0;
                      const strips = item.unitsPerPack ? qty / item.unitsPerPack : null;
                      return (
                        <tr key={item.saleItemId}>
                          <td data-label="Item">
                            {item.productName}
                            {item.batchNumber ? (
                              <div className="muted" style={{ fontSize: '0.75rem' }}>
                                Batch {item.batchNumber}
                                {item.expiryDate ? ` · Exp ${item.expiryDate}` : ''}
                              </div>
                            ) : null}
                          </td>
                          <td data-label="Sold" style={{ textAlign: 'right' }}>
                            {item.quantity}
                          </td>
                          <td data-label="Returned" style={{ textAlign: 'right' }}>
                            {item.returnedQuantity}
                          </td>
                          <td data-label="Remaining" style={{ textAlign: 'right' }}>
                            {remaining}
                          </td>
                          <td data-label="Return qty" style={{ textAlign: 'right' }}>
                            <input
                              type="number"
                              min={0}
                              max={remaining}
                              step={1}
                              value={qty || ''}
                              placeholder="0"
                              style={{ width: '5rem', textAlign: 'right' }}
                              onChange={(e) => setQuantity(item.saleItemId, Number(e.target.value), remaining)}
                            />
                            {strips != null ? (
                              <div className="muted" style={{ fontSize: '0.75rem' }}>
                                = {strips % 1 === 0 ? strips : strips.toFixed(1)} strip
                                {strips === 1 ? '' : 's'}
                              </div>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <label>
                Refund method
                <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value as RefundMethod)}>
                  <option value="CASH">Cash</option>
                  <option value="UPI">UPI</option>
                  <option value="CARD">Card</option>
                  {sale.customerId ? <option value="STORE_CREDIT">Store credit</option> : null}
                </select>
              </label>
              {!sale.customerId ? (
                <p className="muted" style={{ fontSize: '0.85rem', margin: 0 }}>
                  No customer is attached to this bill, so a store-credit refund isn&apos;t available.
                </p>
              ) : null}

              <label>
                Reason (optional)
                <input
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. customer changed their mind"
                  maxLength={500}
                  autoComplete="off"
                />
              </label>

              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
                <TooltipButton type="button" className="ghost" tooltip="Cancel" onClick={onClose}>
                  Cancel
                </TooltipButton>
                <TooltipButton
                  type="button"
                  className="primary"
                  tooltip="Process return"
                  disabled={!canSubmit}
                  onClick={() => void handleSubmit()}
                >
                  {submitting ? 'Processing…' : 'Process return'}
                </TooltipButton>
              </div>
            </>
          )
        ) : null}
      </div>
    </div>
  );
}
