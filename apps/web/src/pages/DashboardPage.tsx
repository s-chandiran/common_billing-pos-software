import { useEffect, useState } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import { getDashboardAnalytics, type DashboardAnalytics } from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken } from '../lib/session.js';
import { SalesCharts } from '../components/SalesCharts.js';

function pctDelta(current?: number, previous?: number): number | null {
  if (current == null || previous == null || previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

interface StatCardProps {
  label: string;
  value: string;
  delta?: number | null;
  accent?: 'warning' | 'danger' | undefined;
}

function StatCard({ label, value, delta, accent }: StatCardProps) {
  const hasTrend = delta != null && !Number.isNaN(delta);
  const positive = hasTrend && delta >= 0;

  return (
    <article className={`stat-card${accent ? ` stat-card-${accent}` : ''}`}>
      <p className="stat-label">{label}</p>
      <p className="stat-value">{value}</p>
      {hasTrend ? (
        <p className={`stat-delta ${positive ? 'positive' : 'negative'}`}>
          {positive ? '↑' : '↓'} {Math.abs(delta).toFixed(1)}% vs yesterday
        </p>
      ) : null}
    </article>
  );
}

export function DashboardPage() {
  const token = getAccessToken();
  const [analytics, setAnalytics] = useState<DashboardAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    getDashboardAnalytics(token)
      .then(setAnalytics)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Failed to load dashboard'))
      .finally(() => setLoading(false));
  }, [token]);

  if (loading) {
    return <p className="muted dashboard-loading">Loading dashboard…</p>;
  }

  if (error || !analytics) {
    return <p className="error">{error ?? 'Dashboard unavailable'}</p>;
  }

  const trend = analytics.trend;
  const today = trend.at(-1);
  const yesterday = trend.at(-2);
  const revenueDelta = pctDelta(today?.revenuePaise, yesterday?.revenuePaise);
  const salesDelta = pctDelta(today?.saleCount, yesterday?.saleCount);
  const bestSeller = analytics.topProducts[0];

  return (
    <div className="dashboard-page">
      <div className="dashboard-header">
        <div>
          <h2>Dashboard</h2>
          <p className="muted">Overview of your shop.</p>
        </div>
      </div>

      <div className="stat-grid">
        <StatCard label="Today's Sales" value={`${analytics.todaysSaleCount}`} delta={salesDelta} />
        <StatCard
          label="Today's Revenue"
          value={formatPaise(analytics.todaysRevenuePaise)}
          delta={revenueDelta}
        />
        <StatCard label="Total Products" value={`${analytics.totalProducts}`} />
        {analytics.lowStockCount > 0 ? (
          <StatCard
            label="Low Stock Items"
            value={`${analytics.lowStockCount}`}
            accent="warning"
          />
        ) : (
          <StatCard label="Low Stock Items" value={`${analytics.lowStockCount}`} />
        )}
        <StatCard
          label="Inventory Value"
          value={formatPaise(analytics.inventoryValuePaise)}
        />
      </div>

      {bestSeller && bestSeller.quantity > 0 ? (
        <section className="panel best-seller">
          <p className="best-seller-label">Best seller (last 14 days)</p>
          <p className="best-seller-value">
            {bestSeller.name} · {bestSeller.quantity} sold · {formatPaise(bestSeller.revenuePaise)}
          </p>
        </section>
      ) : null}

      <SalesCharts analytics={analytics} />

      <div className="dashboard-columns">
        <section className="panel">
          <h3>Low Inventory Alerts</h3>
          {analytics.lowStockItems.length === 0 ? (
            <p className="muted list-empty">
              All products are above the low-stock threshold ({analytics.lowStockThreshold}).
            </p>
          ) : (
            <ul className="dashboard-list">
              {analytics.lowStockItems.map((item) => (
                <li key={item.productId}>
                  <div>
                    <strong>{item.name}</strong>
                  </div>
                  <span className="badge badge-warning">{item.quantity} left</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel panel-wide">
          <h3>Recent Invoices</h3>
          {analytics.recentSales.length === 0 ? (
            <p className="muted list-empty">No sales recorded yet.</p>
          ) : (
            <div className="table-wrap">
              <table className="dashboard-table">
                <thead>
                  <tr>
                    <th>Invoice #</th>
                    <th>Date</th>
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {analytics.recentSales.map((sale) => (
                    <tr key={sale.id}>
                      <td>{sale.invoiceNumber}</td>
                      <td>{new Date(sale.createdAt).toLocaleString()}</td>
                      <td>{formatPaise(sale.totalPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
