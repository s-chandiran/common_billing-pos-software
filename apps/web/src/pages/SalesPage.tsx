import { useCallback, useEffect, useRef, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  fetchInvoicePdfBlob,
  fetchInvoiceHtml,
  listSales,
  type SaleListItem,
  type SaleStatus,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { downloadBlob, printReceiptHtml } from '../lib/print.js';
import { getAccessToken } from '../lib/session.js';

const PAGE_SIZE = 25;
const SEARCH_DEBOUNCE_MS = 250;

const STATUS_LABELS: Record<SaleStatus, string> = {
  COMPLETED: 'Completed',
  CANCELLED: 'Returned',
  VOID: 'Void',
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

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Which row's Print/PDF button is mid-flight, so only that row disables.
  const [busy, setBusy] = useState<{ id: string; kind: 'print' | 'pdf' } | null>(null);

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
  }, [token, search, from, to, status, page]);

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

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = Boolean(search.trim() || from || to || status);

  return (
    <div className="dashboard-page">
      <div className="dashboard-header">
        <div>
          <h2>Sales</h2>
          <p className="muted">Every bill raised at this pharmacy — search, filter and reprint.</p>
        </div>
      </div>

      <section className="panel">
        <div className="filter-row">
          <label>
            Search
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                resetToFirstPage();
              }}
              placeholder="Invoice number or patient name"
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
        <h3>Bills ({total})</h3>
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
                    <th>Billed on</th>
                    <th>Patient</th>
                    <th>Doctor</th>
                    <th>Items</th>
                    <th>Payment</th>
                    <th>Total</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sales.map((sale) => (
                    <tr key={sale.id}>
                      <td>{sale.invoiceNumber}</td>
                      <td>{formatBilledAt(sale.createdAt)}</td>
                      <td>{sale.patientName ?? '—'}</td>
                      <td>{sale.doctorName ?? '—'}</td>
                      <td>{sale.itemCount}</td>
                      <td>{sale.paymentMethods.length ? sale.paymentMethods.join(', ') : '—'}</td>
                      <td>{formatPaise(sale.totalPaise)}</td>
                      <td>{STATUS_LABELS[sale.status] ?? sale.status}</td>
                      <td>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => void handlePrint(sale)}
                            disabled={busy !== null}
                            title={`Print ${sale.invoiceNumber}`}
                          >
                            {busy?.id === sale.id && busy.kind === 'print' ? 'Printing…' : 'Print'}
                          </button>
                          <button
                            type="button"
                            className="ghost"
                            onClick={() => void handleDownloadPdf(sale)}
                            disabled={busy !== null}
                            title={`Download ${sale.invoiceNumber} as PDF`}
                          >
                            {busy?.id === sale.id && busy.kind === 'pdf' ? 'Preparing…' : 'PDF'}
                          </button>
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
    </div>
  );
}
