import { useEffect, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  listCustomerCreditLedger,
  listCustomerLoyaltyLedger,
  listSales,
  type Customer,
  type CreditLedgerResult,
  type LoyaltyEntryType,
  type LoyaltyLedgerResult,
  type SaleListResult,
  type SaleStatus,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken } from '../lib/session.js';
import { SaleDetailModal } from './SaleDetailModal.js';
import { IconEye } from './ActionIcons.js';
import { TooltipButton } from './TooltipButton.js';

const PAGE_SIZE = 20;

const CREDIT_DIRECTION_LABELS: Record<'EARNED' | 'SPENT', string> = {
  EARNED: 'Earned (return)',
  SPENT: 'Spent (sale)',
};

/** Balance + ledger for one customer's running store-credit balance
 *  (docs/domain/customer-store-credit.md). Loads its own small page lazily — this
 *  section is usually empty, so it shouldn't slow down the sales-history load above it. */
function StoreCreditSection({ customer }: { customer: Customer }) {
  const token = getAccessToken();
  const [ledger, setLedger] = useState<CreditLedgerResult | null>(null);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!token || !expanded) return;
    let cancelled = false;
    setLedgerError(null);
    listCustomerCreditLedger(token, customer.id, { page: ledgerPage, pageSize: PAGE_SIZE })
      .then((data) => {
        if (!cancelled) setLedger(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLedgerError(
            err instanceof ApiError || err instanceof Error ? err.message : 'Could not load store credit history',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, customer.id, ledgerPage, expanded]);

  const totalPages = ledger ? Math.max(1, Math.ceil(ledger.total / PAGE_SIZE)) : 1;

  return (
    <div className="store-credit-section" style={{ marginTop: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <p style={{ margin: 0 }}>
          Store credit balance: <strong>{formatPaise(customer.creditBalancePaise)}</strong>
        </p>
        <button type="button" className="link-button" onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Hide history' : 'Show history'}
        </button>
      </div>

      {expanded ? (
        <>
          {ledgerError ? <p className="error">{ledgerError}</p> : null}
          {!ledger && !ledgerError ? <p className="muted">Loading…</p> : null}
          {ledger && ledger.items.length === 0 ? (
            <p className="muted list-empty">No store-credit activity yet.</p>
          ) : null}
          {ledger && ledger.items.length > 0 ? (
            <>
              <div className="table-wrap">
                <table className="dashboard-table table-card-mobile">
                  <thead>
                    <tr>
                      <th className="col-center">Date</th>
                      <th>Type</th>
                      <th className="col-num">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ledger.items.map((entry) => (
                      <tr key={entry.id}>
                        <td className="col-center" data-label="Date">{new Date(entry.createdAt).toLocaleString()}</td>
                        <td data-label="Type">{CREDIT_DIRECTION_LABELS[entry.direction]}</td>
                        <td className="col-num" data-label="Amount">
                          {entry.direction === 'EARNED' ? '+' : '-'}
                          {formatPaise(entry.amountPaise)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 ? (
                <div className="row-actions">
                  <button
                    type="button"
                    className="ghost"
                    disabled={ledgerPage <= 1}
                    onClick={() => setLedgerPage((p) => p - 1)}
                  >
                    Previous
                  </button>
                  <span className="muted">
                    Page {ledgerPage} of {totalPages}
                  </span>
                  <button
                    type="button"
                    className="ghost"
                    disabled={ledgerPage >= totalPages}
                    onClick={() => setLedgerPage((p) => p + 1)}
                  >
                    Next
                  </button>
                </div>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

const LOYALTY_ENTRY_LABELS: Record<LoyaltyEntryType, string> = {
  EARN: 'Earned (bill)',
  REDEEM: 'Redeemed (bill)',
  EARN_REVERSAL: 'Taken back (return / void)',
  REDEEM_RESTORE: 'Given back (return / void)',
};

/** Points balance + ledger for one customer (docs/domain/customer-loyalty.md). Lazy like the
 *  store-credit section above, so the sales-history load is not slowed by it. */
function LoyaltySection({ customer }: { customer: Customer }) {
  const token = getAccessToken();
  const [ledger, setLedger] = useState<LoyaltyLedgerResult | null>(null);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    if (!token || !expanded) return;
    let cancelled = false;
    setLedgerError(null);
    listCustomerLoyaltyLedger(token, customer.id, { page: ledgerPage, pageSize: PAGE_SIZE })
      .then((data) => {
        if (!cancelled) setLedger(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLedgerError(
            err instanceof ApiError || err instanceof Error ? err.message : 'Could not load loyalty history',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, customer.id, ledgerPage, expanded]);

  const totalPages = ledger ? Math.max(1, Math.ceil(ledger.total / PAGE_SIZE)) : 1;

  return (
    <div className="loyalty-section" style={{ marginTop: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <p style={{ margin: 0 }}>
          Loyalty points: <strong>{customer.loyaltyPoints}</strong>
        </p>
        <button type="button" className="link-button" onClick={() => setExpanded((v) => !v)}>
          {expanded ? 'Hide history' : 'Show history'}
        </button>
      </div>

      {expanded ? (
        <>
          {ledgerError ? <p className="error">{ledgerError}</p> : null}
          {!ledger && !ledgerError ? <p className="muted">Loading…</p> : null}
          {ledger && ledger.items.length === 0 ? (
            <p className="muted list-empty">No loyalty activity yet.</p>
          ) : null}
          {ledger && ledger.items.length > 0 ? (
            <>
              <div className="table-wrap">
                <table className="dashboard-table table-card-mobile">
                  <thead>
                    <tr>
                      <th className="col-center">Date</th>
                      <th>Type</th>
                      <th>Bill No.</th>
                      <th className="col-num">Points</th>
                      <th className="col-num">Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ledger.items.map((entry) => (
                      <tr key={entry.id}>
                        <td className="col-center" data-label="Date">{new Date(entry.createdAt).toLocaleString()}</td>
                        <td data-label="Type">{LOYALTY_ENTRY_LABELS[entry.entryType]}</td>
                        <td data-label="Bill No.">{entry.invoiceNumber ?? '—'}</td>
                        <td className="col-num" data-label="Points">
                          {entry.pointsChange > 0 ? '+' : ''}
                          {entry.pointsChange}
                        </td>
                        <td className="col-num" data-label="Balance">{entry.balanceAfter}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 ? (
                <div className="row-actions">
                  <button
                    type="button"
                    className="ghost"
                    disabled={ledgerPage <= 1}
                    onClick={() => setLedgerPage((p) => p - 1)}
                  >
                    Previous
                  </button>
                  <span className="muted">
                    Page {ledgerPage} of {totalPages}
                  </span>
                  <button
                    type="button"
                    className="ghost"
                    disabled={ledgerPage >= totalPages}
                    onClick={() => setLedgerPage((p) => p + 1)}
                  >
                    Next
                  </button>
                </div>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

const STATUS_LABELS: Record<SaleStatus, string> = {
  COMPLETED: 'Completed',
  CANCELLED: 'Returned',
  VOID: 'Void',
};

/** "On since 25 Nov 2026" / "Turned off on 26 Nov 2026", from the server-stamped consent dates. */
export function refillSinceText(customer: Pick<Customer, 'refillOptIn' | 'refillOptInAt' | 'refillOptOutAt'>): string {
  const iso = customer.refillOptIn ? customer.refillOptInAt : customer.refillOptOutAt;
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const day = date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
  return customer.refillOptIn ? `On since ${day}` : `Turned off on ${day}`;
}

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
          className="modal modal-wide customer-history-modal"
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

          {/* Everything below the header scrolls on its own — the bills table, its pagination,
              and the loyalty/store-credit sections below it can together run taller than the
              viewport, and without this the modal just clipped at the window edge with no way
              to reach the loyalty ledger (reported by the user). */}
          <div className="customer-history-scroll">
          <p className="muted" style={{ margin: 0 }}>
            {customer.phone ?? 'No phone'}
            {result ? ` · ${result.total} bill${result.total === 1 ? '' : 's'}` : ''}
          </p>
          <p className="muted customer-refill-status" style={{ margin: 0 }}>
            Monthly WhatsApp refill reminder:{' '}
            <strong className={customer.refillOptIn ? 'refill-on' : 'refill-off'}>
              {customer.refillOptIn ? 'On' : 'Off'}
            </strong>
            {refillSinceText(customer) ? ` · ${refillSinceText(customer)}` : ''}
            {' '}— change it with Edit or the Refill reminder column.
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
                      <th className="col-center">Date</th>
                      <th className="col-num">Items</th>
                      <th>Payment</th>
                      <th className="col-num">Total</th>
                      <th className="col-center">Status</th>
                      <th className="col-center">Actions</th>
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
                        <td className="col-center" data-label="Date">{new Date(sale.createdAt).toLocaleString()}</td>
                        <td className="col-num" data-label="Items">{sale.itemCount}</td>
                        <td data-label="Payment">{sale.paymentMethods.join(', ') || '—'}</td>
                        <td className="col-num" data-label="Total">{formatPaise(sale.totalPaise)}</td>
                        <td className="col-center" data-label="Status">{STATUS_LABELS[sale.status] ?? sale.status}</td>
                        <td className="col-center" data-label="Actions">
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

          <LoyaltySection customer={customer} />
          <StoreCreditSection customer={customer} />
          </div>
        </div>
      </div>
      {openSaleId ? <SaleDetailModal saleId={openSaleId} onClose={() => setOpenSaleId(null)} /> : null}
    </>
  );
}
