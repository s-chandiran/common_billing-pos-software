import { useCallback, useEffect, useRef, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  fetchInvoicePdfBlob,
  fetchInvoiceHtml,
  listSales,
  voidSale,
  type SaleListItem,
  type SaleStatus,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { downloadBlob, printReceiptHtml } from '../lib/print.js';
import { getAccessToken, userHasPermission } from '../lib/session.js';
import { SaleDetailModal } from '../components/SaleDetailModal.js';
import { ReorderModal } from '../components/ReorderModal.js';
import { ReturnModal } from '../components/ReturnModal.js';
import { IconEye } from '../components/ActionIcons.js';
import { TooltipButton } from '../components/TooltipButton.js';

const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 250;

const STATUS_LABELS: Record<SaleStatus, string> = {
  COMPLETED: 'Completed',
  CANCELLED: 'Returned',
  VOID: 'Void',
};

const STATUS_BADGE_CLASS: Record<SaleStatus, string> = {
  COMPLETED: 'badge-success',
  CANCELLED: 'badge-warning',
  VOID: 'badge-danger',
};

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError || err instanceof Error ? err.message : fallback;
}

/** `created_at` is stored as an ISO string; show it in the browser's locale
 *  rather than raw, but fall back to the raw value if it won't parse. */
function formatBilledAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toLocaleDateString()} ${date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

export function SalesPage() {
  const token = getAccessToken();

  const [sales, setSales] = useState<SaleListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [status, setStatus] = useState<SaleStatus | ''>('');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [returnTargetId, setReturnTargetId] = useState<string | null>(null);
  // Bumped after a successful return/void to re-run the list fetch below without duplicating it.
  const [refreshTick, setRefreshTick] = useState(0);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Which row's Print/PDF/Void button is mid-flight, so only that row disables.
  const [busy, setBusy] = useState<{ id: string; kind: 'print' | 'pdf' | 'void' } | null>(null);

  const canReturn = userHasPermission('sales.return');
  const canVoid = userHasPermission('sales.void');
  // Reorder creates a new sale, so it needs the till permission (docs/domain/sale-reorder.md).
  const canReorder = userHasPermission('sales.create');
  const [reorderOpen, setReorderOpen] = useState(false);

  // Reuse the same clientTransactionId when retrying an identical void after a failure (same
  // convention as PosPage's checkout / ReturnModal) — any change of target sale produces a new id.
  const pendingVoid = useRef<{ key: string; id: string } | null>(null);

  // Guards against a slow earlier filter combination overwriting a newer one.
  const requestSeq = useRef(0);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      setError('Your session has expired. Reload the page and sign in again.');
      return;
    }

    const requestId = ++requestSeq.current;
    setLoading(true);
    const timer = setTimeout(() => {
      const term = search.trim();
      listSales(token, {
        ...(term ? { q: term } : {}),
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
        ...(status ? { status } : {}),
        page,
        pageSize: PAGE_SIZE,
      })
        .then((result) => {
          if (requestSeq.current !== requestId) return;
          setSales(result.items);
          setTotal(result.total);
          setError(null);
        })
        .catch((err) => {
          if (requestSeq.current !== requestId) return;
          setError(errorMessage(err, 'Failed to load sales'));
        })
        .finally(() => {
          if (requestSeq.current === requestId) setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [token, search, from, to, status, page, refreshTick]);

  // Any filter change invalidates the current page number — page 4 of the old
  // result set is rarely a page at all in the new one.
  const resetToFirstPage = useCallback(() => setPage(1), []);

  async function handlePrint(sale: SaleListItem) {
    if (!token) return;
    setBusy({ id: sale.id, kind: 'print' });
    setError(null);
    try {
      const html = await fetchInvoiceHtml(token, sale.id);
      printReceiptHtml(html);
    } catch (err) {
      setError(errorMessage(err, 'Could not load the receipt for printing'));
    } finally {
      setBusy(null);
    }
  }

  async function handleDownloadPdf(sale: SaleListItem) {
    if (!token) return;
    setBusy({ id: sale.id, kind: 'pdf' });
    setError(null);
    try {
      const blob = await fetchInvoicePdfBlob(token, sale.id);
      downloadBlob(blob, `${sale.invoiceNumber}.pdf`);
    } catch (err) {
      setError(errorMessage(err, 'Could not download the invoice PDF'));
    } finally {
      setBusy(null);
    }
  }

  async function handleVoid(sale: SaleListItem) {
    if (!token) return;
    const confirmed = window.confirm(
      `Void bill ${sale.invoiceNumber} (${formatPaise(sale.totalPaise)})? This fully reverses the sale ` +
        'and restocks every item. This cannot be undone from here.',
    );
    if (!confirmed) return;

    const reason = window.prompt('Reason for void (optional):', '') ?? '';
    const key = JSON.stringify({ saleId: sale.id, reason });
    if (pendingVoid.current?.key !== key) {
      pendingVoid.current = { key, id: crypto.randomUUID() };
    }

    setBusy({ id: sale.id, kind: 'void' });
    setError(null);
    try {
      await voidSale(token, sale.id, {
        clientTransactionId: pendingVoid.current.id,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      setRefreshTick((t) => t + 1);
    } catch (err) {
      // Surfaced verbatim — e.g. the backend's "Sale already has a return and cannot be voided"
      // when a partial return happened after the list last loaded.
      setError(errorMessage(err, 'Could not void this sale'));
    } finally {
      setBusy(null);
    }
  }

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = Boolean(search.trim() || from || to || status);

  return (
    <div className="dashboard-page">
      <div className="dashboard-header">
        <div>
          <h2>Sales</h2>
          <p className="muted">Every bill raised at this pharmacy — search, filter and reprint.</p>
        </div>
        {canReorder ? (
          <button type="button" onClick={() => setReorderOpen(true)}>
            ↻ Reorder
          </button>
        ) : null}
      </div>

      <div className="stat-grid">
        <article className="stat-card">
          <p className="stat-label">Bills</p>
          <p className="stat-value">{total}</p>
          {hasFilters ? <p className="stat-note">Matching current filters</p> : null}
        </article>
      </div>

      <section className="panel sales-toolbar">
        <div className="filter-row">
          <label>
            Search
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                resetToFirstPage();
              }}
              placeholder="Invoice number, patient name or phone"
              autoComplete="off"
            />
          </label>
          <label>
            From
            <input
              type="date"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                resetToFirstPage();
              }}
            />
          </label>
          <label>
            To
            <input
              type="date"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                resetToFirstPage();
              }}
            />
          </label>
          <label>
            Status
            <select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as SaleStatus | '');
                resetToFirstPage();
              }}
            >
              <option value="">All</option>
              <option value="COMPLETED">Completed</option>
              <option value="CANCELLED">Returned</option>
              <option value="VOID">Void</option>
            </select>
          </label>
          {hasFilters ? (
            <button
              type="button"
              className="ghost"
              onClick={() => {
                setSearch('');
                setFrom('');
                setTo('');
                setStatus('');
                resetToFirstPage();
              }}
            >
              Clear filters
            </button>
          ) : null}
        </div>
      </section>

      {error ? <p className="error import-feedback">{error}</p> : null}

      <section className="panel">
        <div className="panel-header-row">
          <h3>Bill history</h3>
        </div>
        {loading ? (
          <p className="muted">Loading sales…</p>
        ) : sales.length === 0 ? (
          <p className="muted list-empty">
            {hasFilters ? 'No bills match these filters.' : 'No bills raised yet.'}
          </p>
        ) : (
          <>
            <div className="table-wrap">
              <table className="dashboard-table sales-table">
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th className="col-center">Billed on</th>
                    <th>Patient</th>
                    <th>Doctor</th>
                    <th className="col-num">Items</th>
                    <th>Payment</th>
                    <th className="col-num">Total</th>
                    <th className="col-center">Status</th>
                    <th className="col-center">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sales.map((sale) => (
                    <tr key={sale.id}>
                      <td data-label="Invoice">
                        <button type="button" className="link-button" onClick={() => setDetailId(sale.id)}>
                          {sale.invoiceNumber}
                        </button>
                        {sale.parentInvoiceNumber ? (
                          <div className="muted" style={{ fontSize: '0.75rem' }}>
                            Add-on to {sale.parentInvoiceNumber}
                          </div>
                        ) : null}
                      </td>
                      <td data-label="Billed on" className="col-center">{formatBilledAt(sale.createdAt)}</td>
                      <td data-label="Patient">{sale.patientName ?? '—'}</td>
                      <td data-label="Doctor">{sale.doctorName ?? '—'}</td>
                      <td data-label="Items" className="col-num">{sale.itemCount}</td>
                      <td data-label="Payment">{sale.paymentMethods.length ? sale.paymentMethods.join(', ') : '—'}</td>
                      <td data-label="Total" className="sales-table-amount col-num">
                        {formatPaise(sale.totalPaise)}
                      </td>
                      <td data-label="Status" className="col-center">
                        <span className={`badge ${STATUS_BADGE_CLASS[sale.status] ?? ''}`}>
                          {STATUS_LABELS[sale.status] ?? sale.status}
                        </span>
                      </td>
                      <td data-label="Actions" className="col-center">
                        <div className="row-actions">
                          <TooltipButton
                            type="button"
                            className="ghost icon-btn view"
                            tooltip={`View ${sale.invoiceNumber}`}
                            onClick={() => setDetailId(sale.id)}
                          >
                            <IconEye />
                          </TooltipButton>
                          <TooltipButton
                            type="button"
                            className="ghost icon-btn"
                            tooltip={`Print ${sale.invoiceNumber}`}
                            onClick={() => void handlePrint(sale)}
                            disabled={busy !== null}
                          >
                            {busy?.id === sale.id && busy.kind === 'print' ? '…' : '🖨'}
                          </TooltipButton>
                          <TooltipButton
                            type="button"
                            className="ghost icon-btn"
                            tooltip={`Download ${sale.invoiceNumber} as PDF`}
                            onClick={() => void handleDownloadPdf(sale)}
                            disabled={busy !== null}
                          >
                            {busy?.id === sale.id && busy.kind === 'pdf' ? '…' : '⬇'}
                          </TooltipButton>
                          {sale.status === 'COMPLETED' && canReturn ? (
                            <TooltipButton
                              type="button"
                              className="ghost icon-btn"
                              tooltip={`Return items from ${sale.invoiceNumber}`}
                              onClick={() => setReturnTargetId(sale.id)}
                              disabled={busy !== null}
                            >
                              ↩
                            </TooltipButton>
                          ) : null}
                          {sale.status === 'COMPLETED' && canVoid ? (
                            <TooltipButton
                              type="button"
                              className="ghost icon-btn danger"
                              tooltip={`Void ${sale.invoiceNumber}`}
                              onClick={() => void handleVoid(sale)}
                              disabled={busy !== null}
                            >
                              {busy?.id === sale.id && busy.kind === 'void' ? '…' : '⊘'}
                            </TooltipButton>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="pagination">
              <span className="muted pagination-summary">
                {total} bill{total === 1 ? '' : 's'} total
              </span>
              <div className="pagination-controls">
                <button
                  type="button"
                  className="ghost"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  ← Previous
                </button>
                <span className="pagination-page">
                  Page {page} of {pageCount}
                </span>
                <button
                  type="button"
                  className="ghost"
                  disabled={page * PAGE_SIZE >= total}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next →
                </button>
              </div>
            </div>
          </>
        )}
      </section>
      {detailId ? <SaleDetailModal saleId={detailId} onClose={() => setDetailId(null)} /> : null}
      {reorderOpen ? <ReorderModal onClose={() => setReorderOpen(false)} /> : null}
      {returnTargetId ? (
        <ReturnModal
          saleId={returnTargetId}
          onClose={() => setReturnTargetId(null)}
          onDone={() => setRefreshTick((t) => t + 1)}
        />
      ) : null}
    </div>
  );
}
