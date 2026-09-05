import { useCallback, useEffect, useState } from 'react';
import { listPurchaseInvoices, uploadPurchaseInvoice, type PurchaseInvoiceSummary } from '../../api/pos-api.js';
import { ApiError } from '../../api/client.js';
import { getAccessToken } from '../../lib/session.js';

const HISTORY_PAGE_SIZE = 10;

interface PurchaseImportPageProps {
  onImported: (importId: string) => void;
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

export function PurchaseImportPage({ onImported }: PurchaseImportPageProps) {
  const token = getAccessToken();
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [history, setHistory] = useState<PurchaseInvoiceSummary[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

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
        onImported(result.importId);
      } catch (err) {
        setError(err instanceof ApiError || err instanceof Error ? err.message : 'Upload failed');
      } finally {
        setUploading(false);
        void loadHistory(1);
      }
    },
    [token, onImported, loadHistory],
  );

  function onFile(file: File | undefined) {
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setError('Choose a PDF invoice');
      return;
    }
    void upload(file);
  }

  return (
    <div className="dashboard-page">
      <div className="dashboard-header">
        <div>
          <h2>Import invoice</h2>
          <p className="muted">Upload a Credence Pharma PDF. Stock is not changed until you review and confirm.</p>
        </div>
      </div>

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
        ) : (
          <>
            <div className="table-wrap">
              <table className="dashboard-table">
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
                  {history.map((invoice) => (
                    <tr
                      key={invoice.id}
                      className="row-clickable"
                      onClick={() => onImported(invoice.id)}
                      title={invoice.status === 'FAILED' ? (invoice.failedReason ?? undefined) : undefined}
                    >
                      <td>{invoice.billNo}</td>
                      <td>{invoice.billDate}</td>
                      <td>{invoice.supplierName}</td>
                      <td>{invoice.fileName}</td>
                      <td>{invoice.totalItems}</td>
                      <td>₹{rupees(invoice.grandTotalPaise)}</td>
                      <td>{statusLabel(invoice.status)}</td>
                      <td>{invoice.createdAt.slice(0, 10)}</td>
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
