import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  listPurchaseInvoices,
  uploadPurchaseInvoice,
  type PurchaseInvoiceSummary,
  type PurchaseInvoiceView,
} from '../../api/pos-api.js';
import { ApiError } from '../../api/client.js';
import { getAccessToken } from '../../lib/session.js';

const HISTORY_PAGE_SIZE = 10;

interface PurchaseImportPageProps {
  onReviewPending: (file: File, view: PurchaseInvoiceView) => void;
  onOpenSaved: (importId: string) => void;
}

function rupees(paise: number): string {
  return (paise / 100).toFixed(2);
}

function statusLabel(status: string): string {
  if (status === 'REVIEW') return 'In review';
  if (status === 'CONFIRMED') return 'Confirmed';
  if (status === 'FAILED') return 'Failed';
  return status;
}

const STATUS_BADGE_CLASS: Record<string, string> = {
  CONFIRMED: 'badge-success',
  REVIEW: 'badge-warning',
  FAILED: 'badge-danger',
};

export function PurchaseImportPage({ onReviewPending, onOpenSaved }: PurchaseImportPageProps) {
  const token = getAccessToken();
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [history, setHistory] = useState<PurchaseInvoiceSummary[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const loadHistory = useCallback(
    async (page: number) => {
      if (!token) return;
      setHistoryLoading(true);
      setHistoryError(null);
      try {
        const result = await listPurchaseInvoices(token, page, HISTORY_PAGE_SIZE);
        setHistory(result.items);
        setHistoryPage(result.page);
        setHistoryTotal(result.total);
      } catch (err) {
        setHistoryError(err instanceof ApiError || err instanceof Error ? err.message : 'Could not load import history');
      } finally {
        setHistoryLoading(false);
      }
    },
    [token],
  );

  useEffect(() => {
    void loadHistory(1);
  }, [loadHistory]);

  const upload = useCallback(
    async (file: File) => {
      if (!token) return;
      setError(null);
      setUploading(true);
      try {
        const result = await uploadPurchaseInvoice(token, file);
        onReviewPending(file, result);
      } catch (err) {
        setError(err instanceof ApiError || err instanceof Error ? err.message : 'Upload failed');
      } finally {
        setUploading(false);
        void loadHistory(1);
      }
    },
    [token, onReviewPending, loadHistory],
  );

  function onFile(file: File | undefined) {
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setError('Choose a PDF invoice');
      return;
    }
    void upload(file);
  }

  const hasFilters = Boolean(search.trim() || from || to || statusFilter);

  // Filters run over the currently loaded page only — there is no server-side
  // filter param on this endpoint, and adding one is out of scope here.
  const filteredHistory = useMemo(() => {
    const term = search.trim().toLowerCase();
    return history.filter((invoice) => {
      if (term && !invoice.billNo.toLowerCase().includes(term) && !invoice.supplierName.toLowerCase().includes(term)) {
        return false;
      }
      if (from && invoice.billDate < from) return false;
      if (to && invoice.billDate > to) return false;
      if (statusFilter && invoice.status !== statusFilter) return false;
      return true;
    });
  }, [history, search, from, to, statusFilter]);

  const filteredTotalPaise = useMemo(
    () => filteredHistory.reduce((sum, invoice) => sum + invoice.grandTotalPaise, 0),
    [filteredHistory],
  );

  return (
    <div className="dashboard-page">
      <div className="dashboard-header">
        <div>
          <h2>Purchase</h2>
          <p className="muted">
            Upload a Credence Pharma PDF. Nothing is stored until you click Confirm import.
          </p>
        </div>
      </div>

      <div className="stat-grid">
        <article className="stat-card">
          <p className="stat-label">Purchases</p>
          <p className="stat-value">{filteredHistory.length}</p>
          {hasFilters ? <p className="stat-note">Matching current filters</p> : null}
        </article>
        <article className="stat-card">
          <p className="stat-label">Total Purchases</p>
          <p className="stat-value">{formatPaise(filteredTotalPaise)}</p>
          {hasFilters ? <p className="stat-note">Matching current filters</p> : null}
        </article>
      </div>

      <section className="panel purchases-toolbar">
        <div className="filter-row">
          <label>
            Search
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Bill no or supplier"
              autoComplete="off"
            />
          </label>
          <label>
            From
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>
            To
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <label>
            Status
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">All</option>
              <option value="REVIEW">In review</option>
              <option value="CONFIRMED">Confirmed</option>
              <option value="FAILED">Failed</option>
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
                setStatusFilter('');
              }}
            >
              Clear filters
            </button>
          ) : null}
        </div>
      </section>

      <section className="panel">
        <label
          className={`dropzone${dragging ? ' dropzone-active' : ''}${uploading ? ' dropzone-busy' : ''}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            onFile(event.dataTransfer.files[0]);
          }}
        >
          <input
            type="file"
            accept="application/pdf,.pdf"
            disabled={uploading}
            onChange={(event) => {
              onFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          {uploading ? (
            <p>Reading invoice…</p>
          ) : (
            <>
              <p>Drop a PDF here, or click to choose a file</p>
              <p className="muted">Maximum 10MB. Text PDFs only — scanned images cannot be parsed.</p>
            </>
          )}
        </label>
        {error ? <p className="error">{error}</p> : null}
      </section>

      <section className="panel">
        <h3>Recent imports</h3>
        {historyError ? <p className="error">{historyError}</p> : null}
        {historyLoading ? (
          <p className="muted">Loading…</p>
        ) : history.length === 0 ? (
          <p className="muted">No invoices imported yet.</p>
        ) : filteredHistory.length === 0 ? (
          <p className="muted list-empty">No invoices match these filters.</p>
        ) : (
          <>
            <div className="table-wrap">
              <table className="dashboard-table table-card-mobile">
                <thead>
                  <tr>
                    <th>Bill no</th>
                    <th>Bill date</th>
                    <th>Supplier</th>
                    <th>File</th>
                    <th>Items</th>
                    <th>Total</th>
                    <th>Status</th>
                    <th>Imported on</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredHistory.map((invoice) => (
                    <tr
                      key={invoice.id}
                      className="row-clickable"
                      onClick={() => onOpenSaved(invoice.id)}
                      title={invoice.status === 'FAILED' ? (invoice.failedReason ?? undefined) : undefined}
                    >
                      <td data-label="Bill no">{invoice.billNo}</td>
                      <td data-label="Bill date">{invoice.billDate}</td>
                      <td data-label="Supplier">{invoice.supplierName}</td>
                      <td data-label="File">{invoice.fileName}</td>
                      <td data-label="Items">{invoice.totalItems}</td>
                      <td data-label="Total">₹{rupees(invoice.grandTotalPaise)}</td>
                      <td data-label="Status">
                        <span className={`badge ${STATUS_BADGE_CLASS[invoice.status] ?? ''}`}>
                          {statusLabel(invoice.status)}
                        </span>
                      </td>
                      <td data-label="Imported on">{invoice.createdAt.slice(0, 10)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="pagination">
              <span className="muted pagination-summary">{historyTotal} invoice{historyTotal === 1 ? '' : 's'} total</span>
              <div className="pagination-controls">
                <button
                  type="button"
                  className="ghost"
                  disabled={historyPage <= 1}
                  onClick={() => void loadHistory(historyPage - 1)}
                >
                  ← Previous
                </button>
                <span className="pagination-page">
                  Page {historyPage} of {Math.max(1, Math.ceil(historyTotal / HISTORY_PAGE_SIZE))}
                </span>
                <button
                  type="button"
                  className="ghost"
                  disabled={historyPage * HISTORY_PAGE_SIZE >= historyTotal}
                  onClick={() => void loadHistory(historyPage + 1)}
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
