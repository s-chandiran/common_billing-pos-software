import { useEffect, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  downloadReport,
  getProductSales,
  getPurchaseLines,
  getStockReport,
  type ProductSalesReport,
  type PurchaseLinesReport,
  type StockReport,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken } from '../lib/session.js';

type ReportTab = 'sales' | 'purchases' | 'stock';

/** Today as a shop-local (India) calendar day, matching how the server buckets reports. */
function shopDay(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function monthStart(): string {
  return `${shopDay().slice(0, 7)}-01`;
}

const money = (paise: number) => formatPaise(paise, '');

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function errorMessage(err: unknown): string {
  return err instanceof ApiError || err instanceof Error ? err.message : 'Could not load the report';
}

export function ReportsPage() {
  const token = getAccessToken();
  const [tab, setTab] = useState<ReportTab>('sales');
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(shopDay);
  const [find, setFind] = useState('');
  const [applied, setApplied] = useState<{ tab: ReportTab; from: string; to: string; q: string } | null>(null);
  const [sales, setSales] = useState<ProductSalesReport | null>(null);
  const [purchases, setPurchases] = useState<PurchaseLinesReport | null>(null);
  const [stock, setStock] = useState<StockReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState<'pdf' | 'csv' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dated = tab !== 'stock';
  const invalidRange = dated && (from === '' || to === '' || from > to);

  useEffect(() => {
    if (!applied || !token) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    const run = async () => {
      if (applied.tab === 'sales') return getProductSales(token, applied.from, applied.to, applied.q);
      if (applied.tab === 'purchases') return getPurchaseLines(token, applied.from, applied.to, applied.q);
      return getStockReport(token, applied.q);
    };
    run()
      .then((data) => {
        if (cancelled) return;
        setSales(applied.tab === 'sales' ? (data as ProductSalesReport) : null);
        setPurchases(applied.tab === 'purchases' ? (data as PurchaseLinesReport) : null);
        setStock(applied.tab === 'stock' ? (data as StockReport) : null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSales(null);
        setPurchases(null);
        setStock(null);
        setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [applied, token]);

  function apply() {
    if (!token) {
      setError('Your session has expired. Reload the page and sign in again.');
      return;
    }
    if (invalidRange) return;
    setApplied({ tab, from, to, q: find.trim() });
  }

  const active = applied?.tab === 'sales' ? sales : applied?.tab === 'purchases' ? purchases : applied?.tab === 'stock' ? stock : null;
  const rowCount = sales?.rows.length ?? purchases?.rows.length ?? stock?.rows.length ?? 0;
  const truncated = sales?.truncated || purchases?.truncated || stock?.truncated || false;

  async function download(format: 'pdf' | 'csv') {
    if (!token || !applied) return;
    setDownloading(format);
    setError(null);
    const path =
      applied.tab === 'sales'
        ? '/v1/reports/product-sales'
        : applied.tab === 'purchases'
          ? '/v1/reports/purchase-lines'
          : '/v1/reports/stock';
    const filename =
      applied.tab === 'sales' ? 'product-sales' : applied.tab === 'purchases' ? 'purchase-lines' : 'stock';
    try {
      const blob = await downloadReport(token, path, {
        from: applied.tab === 'stock' ? undefined : applied.from,
        to: applied.tab === 'stock' ? undefined : applied.to,
        q: applied.q || undefined,
        format,
      });
      saveBlob(blob, `${filename}.${format}`);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setDownloading(null);
    }
  }

  return (
    <div className="dashboard-page">
      <div className="dashboard-header">
        <div>
          <h2>Reports</h2>
          <p className="muted">
            {tab === 'stock'
              ? 'Current stock. Dates do not apply.'
              : 'Choose a date range, optionally one medicine, then Apply.'}
          </p>
        </div>
      </div>

      <div className="range-picker" role="tablist" aria-label="Report">
        {(
          [
            ['sales', 'Sales Reports'],
            ['purchases', 'Purchase Reports'],
            ['stock', 'Stock Reports'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? 'range-active' : ''}
            onClick={() => {
              setTab(key);
              setApplied(null);
              setSales(null);
              setPurchases(null);
              setStock(null);
              setError(null);
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', margin: '12px 0' }}>
        {dated ? (
          <>
            <label>
              From <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
            </label>
            <label>
              To <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
            </label>
          </>
        ) : null}
        <label>
          Find{' '}
          <input
            type="search"
            value={find}
            placeholder="one medicine, or part"
            onChange={(e) => setFind(e.target.value)}
          />
        </label>
        <button type="button" className="primary" disabled={invalidRange || loading} onClick={apply}>
          Apply
        </button>
        <button type="button" disabled={!active || downloading !== null} onClick={() => void download('pdf')}>
          {downloading === 'pdf' ? 'Preparing PDF…' : 'Download PDF'}
        </button>
        <button type="button" disabled={!active || downloading !== null} onClick={() => void download('csv')}>
          {downloading === 'csv' ? 'Preparing CSV…' : 'Download CSV'}
        </button>
      </div>

      {invalidRange ? <p className="error">Pick a valid range: the start date must be on or before the end date.</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {truncated ? (
        <p className="muted">Showing the first 2,000 rows. Narrow the dates or the medicine name to see the rest.</p>
      ) : null}
      {!applied && !loading ? <p className="muted">Click Apply to load this report.</p> : null}
      {loading ? <p className="muted dashboard-loading">Loading…</p> : null}

      {applied && !loading && !error && rowCount === 0 ? (
        <p className="muted">No records found for this date range.</p>
      ) : null}

      {sales && applied?.tab === 'sales' && sales.rows.length > 0 ? (
        <div className="table-wrap">
          <table className="dashboard-table table-card-mobile">
            <thead>
              <tr>
                <th>Product</th>
                <th style={{ textAlign: 'right' }}>Quantity</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {sales.rows.map((row, index) => (
                <tr key={`${row.productName}-${index}`}>
                  <td data-label="Product">{row.productName}</td>
                  <td data-label="Quantity" style={{ textAlign: 'right' }}>{row.quantity}</td>
                  <td data-label="Amount" style={{ textAlign: 'right' }}>{money(row.amountPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {purchases && applied?.tab === 'purchases' && purchases.rows.length > 0 ? (
        <div className="table-wrap">
          <table className="dashboard-table table-card-mobile">
            <thead>
              <tr>
                <th>Bill date</th>
                <th>Bill no</th>
                <th>Supplier</th>
                <th>Product</th>
                <th>Batch</th>
                <th style={{ textAlign: 'right' }}>Quantity</th>
                <th style={{ textAlign: 'right' }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {purchases.rows.map((row, index) => (
                <tr key={`${row.billNo}-${row.batchNo}-${index}`}>
                  <td data-label="Bill date">{row.billDate}</td>
                  <td data-label="Bill no">{row.billNo}</td>
                  <td data-label="Supplier">{row.supplierName}</td>
                  <td data-label="Product">{row.productName}</td>
                  <td data-label="Batch">{row.batchNo}</td>
                  <td data-label="Quantity" style={{ textAlign: 'right' }}>{row.quantity}</td>
                  <td data-label="Amount" style={{ textAlign: 'right' }}>{money(row.amountPaise)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {stock && applied?.tab === 'stock' && stock.rows.length > 0 ? (
        <div className="table-wrap">
          <table className="dashboard-table table-card-mobile">
            <thead>
              <tr>
                <th>Product</th>
                <th>Batch</th>
                <th>Expiry</th>
                <th style={{ textAlign: 'right' }}>Quantity</th>
              </tr>
            </thead>
            <tbody>
              {stock.rows.map((row, index) => (
                <tr key={`${row.productName}-${row.batchNumber}-${index}`}>
                  <td data-label="Product">{row.productName}</td>
                  <td data-label="Batch">{row.batchNumber}</td>
                  <td data-label="Expiry">{row.expiryDate}</td>
                  <td data-label="Quantity" style={{ textAlign: 'right' }}>{row.quantity}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
