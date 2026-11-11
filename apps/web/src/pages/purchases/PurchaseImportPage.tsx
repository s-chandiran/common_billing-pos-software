import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  listPurchaseInvoices,
  fetchPurchaseSampleBlob,
  uploadPurchaseInvoice,
  type PurchaseInvoiceSummary,
  type PurchaseInvoiceView,
  type PurchaseSampleFormat,
} from '../../api/pos-api.js';
import { ApiError } from '../../api/client.js';
import { readInvoiceQr } from '../../lib/invoice-qr.js';
import { downloadBlob } from '../../lib/print.js';
import { getAccessToken } from '../../lib/session.js';
import { IconEye } from '../../components/ActionIcons.js';
import { TooltipButton } from '../../components/TooltipButton.js';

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
  const fileInputRef = useRef<HTMLInputElement>(null);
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
        // Best effort and never blocks the import: no QR / unreadable QR simply uploads the file alone.
        const qrText = await readInvoiceQr(file);
        const result = await uploadPurchaseInvoice(token, file, qrText);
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
    if (!/\.(pdf|csv|xlsx)$/i.test(file.name)) {
      setError('Choose a PDF, CSV or Excel (.xlsx) invoice');
      return;
    }
    void upload(file);
  }

  async function downloadSample(format: PurchaseSampleFormat) {
    if (!token) return;
    setError(null);
    try {
      downloadBlob(await fetchPurchaseSampleBlob(token, format), `sample-purchase-invoice.${format}`);
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : 'Could not download the sample');
    }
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
    <div
      className="dashboard-page"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        onFile(event.dataTransfer.files[0]);
      }}
    >
      <div className="dashboard-header">
        <div>
          <h2>Purchase</h2>
          <p className="muted">
            Import a supplier invoice (PDF, CSV or Excel), review it, then confirm. Nothing is saved until you confirm.
          </p>
          <div className="sample-files">
            <span className="sample-files-label">Sample files:</span>
            {(['pdf', 'csv', 'xlsx'] as const).map((format) => (
              <button
                key={format}
                type="button"
                className="sample-file-btn"
                title={`Download a sample ${format === 'xlsx' ? 'Excel' : format.toUpperCase()} invoice`}
                onClick={() => void downloadSample(format)}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 4v12" />
                  <path d="m7 11 5 5 5-5" />
                  <path d="M5 20h14" />
                </svg>
                {format === 'xlsx' ? 'Excel' : format.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
        <div className="header-actions">
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,.csv,.xlsx,application/pdf,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            hidden
            disabled={uploading}
            onChange={(event) => {
              onFile(event.target.files?.[0]);
              event.target.value = '';
            }}
          />
          <button
            type="button"
            disabled={uploading}
            title="PDF, CSV or Excel (.xlsx), up to 10 MB. Scanned photos can't be read."
            onClick={() => fileInputRef.current?.click()}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ marginRight: 6, verticalAlign: '-3px' }}
            >
              <path d="M12 16V4" />
              <path d="m7 9 5-5 5 5" />
              <path d="M5 20h14" />
            </svg>
            {uploading ? 'Reading invoice…' : 'Import purchase invoice (PDF / CSV / Excel)'}
          </button>
        </div>
      </div>
      {error ? <p className="error">{error}</p> : null}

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
                    <th className="col-center">Bill date</th>
                    <th>Supplier</th>
                    <th>File</th>
                    <th className="col-num">Items</th>
                    <th className="col-num">Total</th>
                    <th className="col-center">Status</th>
                    <th className="col-center">Imported on</th>
                    <th className="col-center">Actions</th>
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
                      <td className="col-center" data-label="Bill date">{invoice.billDate}</td>
                      <td data-label="Supplier">{invoice.supplierName}</td>
                      <td data-label="File">{invoice.fileName}</td>
                      <td className="col-num" data-label="Items">{invoice.totalItems}</td>
                      <td className="col-num" data-label="Total">₹{rupees(invoice.grandTotalPaise)}</td>
                      <td className="col-center" data-label="Status">
                        <span className={`badge ${STATUS_BADGE_CLASS[invoice.status] ?? ''}`}>
                          {statusLabel(invoice.status)}
                        </span>
                      </td>
                      <td className="col-center" data-label="Imported on">{invoice.createdAt.slice(0, 10)}</td>
                      <td className="col-center" data-label="Actions">
                        <div className="row-actions">
                          <TooltipButton
                            type="button"
                            className="ghost icon-btn view"
                            tooltip={`View ${invoice.billNo}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              onOpenSaved(invoice.id);
                            }}
                          >
                            <IconEye />
                          </TooltipButton>
                        </div>
                      </td>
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
