import { useEffect, useRef, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import { getGstSummary, type GstSummaryReport } from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken } from '../lib/session.js';

/** Today as a shop-local (India) calendar day, matching how the server buckets reports. */
function shopDay(offsetDays = 0): string {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

/** First of the current shop-local month. */
function monthStart(): string {
  return `${shopDay().slice(0, 7)}-01`;
}

const PRESETS = [
  { key: 'today', label: 'Today', range: () => [shopDay(), shopDay()] as const },
  { key: '7', label: 'Last 7 days', range: () => [shopDay(-6), shopDay()] as const },
  { key: 'month', label: 'This month', range: () => [monthStart(), shopDay()] as const },
] as const;

const money = (paise: number) => formatPaise(paise, '');

export function GstSummaryPage() {
  const token = getAccessToken();
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(() => shopDay());
  const [report, setReport] = useState<GstSummaryReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // A slow earlier range must not overwrite a newer one.
  const requestSeq = useRef(0);

  const invalidRange = from === '' || to === '' || from > to;

  useEffect(() => {
    if (!token) {
      setLoading(false);
      setError('Your session has expired. Reload the page and sign in again.');
      return;
    }
    if (invalidRange) {
      setLoading(false);
      return;
    }
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    getGstSummary(token, from, to)
      .then((data) => {
        if (seq === requestSeq.current) setReport(data);
      })
      .catch((err: unknown) => {
        if (seq !== requestSeq.current) return;
        setError(err instanceof ApiError || err instanceof Error ? err.message : 'Could not load GST summary');
      })
      .finally(() => {
        if (seq === requestSeq.current) setLoading(false);
      });
  }, [token, from, to, invalidRange]);

  return (
    <div className="dashboard-page">
      <div className="dashboard-header">
        <div>
          <h2>GST Summary</h2>
          <p className="muted">
            Output tax on completed bills, by rate slab. Sale prices are tax-inclusive.
          </p>
        </div>
        <div className="range-picker" role="group" aria-label="Quick range">
          {PRESETS.map((preset) => (
            <button
              key={preset.key}
              type="button"
              onClick={() => {
                const [a, b] = preset.range();
                setFrom(a);
                setTo(b);
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', margin: '12px 0' }}>
        <label>
          From <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          To <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>

      {invalidRange ? <p className="error">Pick a valid range: the start date must be on or before the end date.</p> : null}
      {error ? <p className="error">{error}</p> : null}
      {loading && !report ? <p className="muted dashboard-loading">Loading…</p> : null}

      {report && !invalidRange ? (
        <div className={loading ? 'analytics-refreshing' : undefined} aria-busy={loading}>
          {report.slabs.length === 0 ? (
            <p className="muted">No completed bills in this period.</p>
          ) : (
            <div className="table-wrap">
            <table className="dashboard-table table-card-mobile">
              <thead>
                <tr>
                  <th>GST rate</th>
                  <th style={{ textAlign: 'right' }}>Taxable value</th>
                  <th style={{ textAlign: 'right' }}>CGST</th>
                  <th style={{ textAlign: 'right' }}>SGST</th>
                  <th style={{ textAlign: 'right' }}>Total tax</th>
                  <th style={{ textAlign: 'right' }}>Invoice value</th>
                </tr>
              </thead>
              <tbody>
                {report.slabs.map((slab) => (
                  <tr key={slab.ratePercent}>
                    <td data-label="GST rate">{slab.ratePercent}%</td>
                    <td style={{ textAlign: 'right' }} data-label="Taxable value">{money(slab.taxableValuePaise)}</td>
                    <td style={{ textAlign: 'right' }} data-label="CGST">{money(slab.cgstPaise)}</td>
                    <td style={{ textAlign: 'right' }} data-label="SGST">{money(slab.sgstPaise)}</td>
                    <td style={{ textAlign: 'right' }} data-label="Total tax">{money(slab.totalTaxPaise)}</td>
                    <td style={{ textAlign: 'right' }} data-label="Invoice value">{money(slab.grossPaise)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th data-label="Total">Total ({report.totals.billCount} bills)</th>
                  <th style={{ textAlign: 'right' }} data-label="Taxable value">{money(report.totals.taxableValuePaise)}</th>
                  <th style={{ textAlign: 'right' }} data-label="CGST">{money(report.totals.cgstPaise)}</th>
                  <th style={{ textAlign: 'right' }} data-label="SGST">{money(report.totals.sgstPaise)}</th>
                  <th style={{ textAlign: 'right' }} data-label="Total tax">{money(report.totals.totalTaxPaise)}</th>
                  <th style={{ textAlign: 'right' }} data-label="Invoice value">{money(report.totals.grossPaise)}</th>
                </tr>
              </tfoot>
            </table>
            </div>
          )}
          <p className="muted" style={{ marginTop: 12, fontSize: '0.8rem' }}>
            Partial returns are not netted off: a bill stays in this report until it is fully returned or voided.
          </p>
        </div>
      ) : null}
    </div>
  );
}
