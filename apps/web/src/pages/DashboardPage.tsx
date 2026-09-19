import { useEffect, useState, type ReactNode } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import {
  getDashboardAnalytics,
  type DashboardAnalytics,
  type DashboardExpiryItem,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken, getStoredUser, userHasPermission } from '../lib/session.js';
import { SalesCharts } from '../components/SalesCharts.js';
import type { AppView } from '../components/AppShell.js';

function pctDelta(current?: number, previous?: number): number | null {
  if (current == null || previous == null || previous === 0) return null;
  return ((current - previous) / previous) * 100;
}

/**
 * The analytics window. `days` is what the API takes; the operational half of the
 * page (stock, expiry, attention, recent sales) is point-in-time and ignores it.
 */
const RANGES = [
  { days: 1, label: 'Today' },
  { days: 7, label: '7 days' },
  { days: 14, label: '14 days' },
  { days: 30, label: '30 days' },
] as const;

const DEFAULT_DAYS = 14;

/** "Today" / "last 7 days" — for headings and KPI labels. */
function rangeSuffix(days: number): string {
  return days === 1 ? 'today' : `last ${days} days`;
}

function greeting(hour = new Date().getHours()): string {
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/** "Expired 3 days ago" / "Expires today" / "12 days left". */
function expiryLabel(daysLeft: number): string {
  if (daysLeft < 0) {
    const days = Math.abs(daysLeft);
    return `Expired ${days} day${days === 1 ? '' : 's'} ago`;
  }
  if (daysLeft === 0) return 'Expires today';
  return `${daysLeft} day${daysLeft === 1 ? '' : 's'} left`;
}

function expiryTone(item: DashboardExpiryItem): 'danger' | 'warning' {
  return item.daysLeft < 0 ? 'danger' : 'warning';
}

interface StatCardProps {
  label: string;
  value: string;
  delta?: number | null;
  note?: string | null;
  accent?: 'warning' | 'danger' | undefined;
}

function StatCard({ label, value, delta, note, accent }: StatCardProps) {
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
      {note ? <p className="stat-note">{note}</p> : null}
    </article>
  );
}

interface DashboardPageProps {
  onNavigate: (view: AppView) => void;
}

export function DashboardPage({ onNavigate }: DashboardPageProps) {
  const token = getAccessToken();
  const user = getStoredUser();
  const [days, setDays] = useState<number>(DEFAULT_DAYS);
  const [analytics, setAnalytics] = useState<DashboardAnalytics | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setRefreshing(true);
    setError(null);
    // One extra leading day at the "Today" range, purely so the vs-yesterday delta
    // has a yesterday to compare against; it is sliced off before display.
    getDashboardAnalytics(token, days === 1 ? 2 : days)
      .then((data) => {
        // A range change keeps the previous data on screen until the new data
        // lands, so the page dims instead of blanking on every click.
        if (!cancelled) setAnalytics(data);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : 'Failed to load dashboard');
        }
      })
      .finally(() => {
        if (!cancelled) setRefreshing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, days]);

  if (!analytics && refreshing) {
    return <p className="muted dashboard-loading">Loading dashboard…</p>;
  }

  // A failed *refetch* keeps the last good numbers on screen with the error above
  // them; only a first load with nothing to show replaces the page.
  if (!analytics) {
    return <p className="error">{error ?? 'Dashboard unavailable'}</p>;
  }

  const { expiry } = analytics;
  // The displayed period is the last `days` points; anything before them was fetched
  // only to support the delta below.
  const trend = analytics.trend.slice(-days);

  // Period totals are sums over `trend` — the API returns no parallel aggregate, so
  // there is exactly one definition of "revenue over this period".
  const periodSaleCount = trend.reduce((sum, point) => sum + point.saleCount, 0);
  const periodRevenuePaise = trend.reduce((sum, point) => sum + point.revenuePaise, 0);
  const periodItemCount = trend.reduce((sum, point) => sum + point.itemCount, 0);
  const averageSalePaise =
    periodSaleCount > 0 ? Math.floor(periodRevenuePaise / periodSaleCount) : 0;

  // The vs-yesterday comparison only means anything for a single-day range —
  // comparing a whole week against its last day would be nonsense.
  const isToday = days === 1;
  const last = analytics.trend.at(-1);
  const previous = analytics.trend.at(-2);
  const revenueDelta = isToday ? pctDelta(last?.revenuePaise, previous?.revenuePaise) : null;
  const salesDelta = isToday ? pctDelta(last?.saleCount, previous?.saleCount) : null;

  // Each action is hidden when the user lacks the permission its screen needs,
  // matching the sidebar gates in AppShell.
  const actions: { key: string; label: string; view: AppView; primary?: boolean }[] = [
    { key: 'sale', label: '+ New Sale', view: 'pos', primary: true },
    ...(userHasPermission('purchases.create')
      ? [{ key: 'import', label: 'Import Invoice', view: 'purchases' as AppView }]
      : []),
    ...(userHasPermission('products.create')
      ? [{ key: 'product', label: 'Add Product', view: 'inventory' as AppView }]
      : []),
    ...(userHasPermission('customers.create')
      ? [{ key: 'customer', label: 'New Customer', view: 'customers' as AppView }]
      : []),
    ...(userHasPermission('inventory.view') || userHasPermission('products.view')
      ? [{ key: 'low-stock', label: 'View Low Stock', view: 'inventory' as AppView }]
      : []),
  ];

  const alerts: { key: string; tone: 'danger' | 'warning'; text: string; view: AppView }[] = [
    ...(analytics.criticalStockCount > 0
      ? [
          {
            key: 'critical',
            tone: 'danger' as const,
            text: `${analytics.criticalStockCount} product${analytics.criticalStockCount === 1 ? '' : 's'} critically low`,
            view: 'inventory' as AppView,
          },
        ]
      : []),
    ...(expiry.expiredCount > 0
      ? [
          {
            key: 'expired',
            tone: 'danger' as const,
            text: `${expiry.expiredCount} product${expiry.expiredCount === 1 ? '' : 's'} expired and still in stock`,
            view: 'inventory' as AppView,
          },
        ]
      : []),
    ...(expiry.within30Count > 0
      ? [
          {
            key: 'expiring',
            tone: 'warning' as const,
            text: `${expiry.within30Count} product${expiry.within30Count === 1 ? '' : 's'} expiring within 30 days`,
            view: 'inventory' as AppView,
          },
        ]
      : []),
    ...(analytics.lowStockCount > analytics.criticalStockCount
      ? [
          {
            key: 'low',
            tone: 'warning' as const,
            text: `${analytics.lowStockCount - analytics.criticalStockCount} product${analytics.lowStockCount - analytics.criticalStockCount === 1 ? '' : 's'} below the low-stock threshold`,
            view: 'inventory' as AppView,
          },
        ]
      : []),
  ];

  function viewAll(view: AppView, permitted: boolean): ReactNode {
    if (!permitted) return null;
    return (
      <button type="button" className="link-button" onClick={() => onNavigate(view)}>
        View all →
      </button>
    );
  }

  return (
    <div className="dashboard-page">
      <div className="dashboard-header">
        <div>
          <h2>Dashboard</h2>
          <p className="muted">
            {greeting()}
            {user?.displayName ? `, ${user.displayName}` : ''}.
          </p>
        </div>
        <div className="range-picker" role="group" aria-label="Analytics period">
          {RANGES.map((range) => (
            <button
              key={range.days}
              type="button"
              className={range.days === days ? 'range-active' : ''}
              aria-pressed={range.days === days}
              onClick={() => setDays(range.days)}
            >
              {range.label}
            </button>
          ))}
        </div>
      </div>

      {error ? <p className="error">{error}</p> : null}

      <div className="stat-grid" aria-busy={refreshing}>
        <StatCard
          label={isToday ? "Today's Sales" : `Sales — ${rangeSuffix(days)}`}
          value={`${periodSaleCount}`}
          delta={salesDelta}
          note={periodItemCount > 0 ? `${periodItemCount} items sold` : null}
        />
        <StatCard
          label={isToday ? "Today's Revenue" : `Revenue — ${rangeSuffix(days)}`}
          value={formatPaise(periodRevenuePaise)}
          delta={revenueDelta}
          note={periodSaleCount > 0 ? `${formatPaise(averageSalePaise)} average bill` : null}
        />
        <StatCard
          label="Low Stock"
          value={`${analytics.lowStockCount}`}
          note={analytics.criticalStockCount > 0 ? `${analytics.criticalStockCount} critical` : null}
          accent={analytics.lowStockCount > 0 ? 'warning' : undefined}
        />
        <StatCard
          label="Expiring Soon"
          value={`${expiry.within30Count}`}
          note={
            expiry.expiredCount > 0
              ? `${expiry.expiredCount} already expired`
              : 'within 30 days'
          }
          accent={expiry.expiredCount > 0 ? 'danger' : expiry.within30Count > 0 ? 'warning' : undefined}
        />
        <StatCard label="Inventory Value" value={formatPaise(analytics.inventoryValuePaise)} />
      </div>

      <section className="panel quick-actions">
        <h3>Quick Actions</h3>
        <div className="quick-actions-grid">
          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              className={action.primary ? 'primary' : 'secondary'}
              onClick={() => onNavigate(action.view)}
            >
              {action.label}
            </button>
          ))}
        </div>
      </section>

      <section className="panel attention-panel">
        <div className="panel-head-stacked">
          <h3>Attention Required</h3>
          {/* Deliberately labelled: these are live inventory figures and do not
              change when the period selector above does. */}
          <p className="muted panel-subtitle">Current inventory status</p>
        </div>
        {alerts.length === 0 ? (
          <p className="muted list-empty">
            All clear — nothing is low on stock or nearing expiry.
          </p>
        ) : (
          <ul className="attention-list">
            {alerts.map((alert) => (
              <li key={alert.key}>
                <span className={`attention-dot attention-dot-${alert.tone}`} aria-hidden="true" />
                <span className="attention-text">{alert.text}</span>
                <button type="button" className="link-button" onClick={() => onNavigate(alert.view)}>
                  View
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className={refreshing ? 'analytics-refreshing' : undefined} aria-busy={refreshing}>
        <SalesCharts
          trend={trend}
          topProducts={analytics.topProducts}
          paymentMethods={analytics.paymentMethods}
          periodRevenuePaise={periodRevenuePaise}
          periodSaleCount={periodSaleCount}
          averageSalePaise={averageSalePaise}
          rangeLabel={rangeSuffix(days)}
        />
      </div>

      <div className="dashboard-columns">
        <section className="panel">
          <div className="panel-head">
            <h3>Low Stock</h3>
            {viewAll(
              'inventory',
              userHasPermission('inventory.view') || userHasPermission('products.view'),
            )}
          </div>
          {analytics.lowStockItems.length === 0 ? (
            <p className="muted list-empty">
              All products are above the low-stock threshold ({analytics.lowStockThreshold}).
            </p>
          ) : (
            <div className="table-wrap">
              <table className="dashboard-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Stock</th>
                    <th>Status</th>
                    {userHasPermission('purchases.create') ? <th /> : null}
                  </tr>
                </thead>
                <tbody>
                  {analytics.lowStockItems.map((item) => (
                    <tr key={item.productId}>
                      <td>{item.name}</td>
                      <td>{item.quantity}</td>
                      <td>
                        <span
                          className={`badge ${item.status === 'CRITICAL' ? 'badge-danger' : 'badge-warning'}`}
                        >
                          {item.status === 'CRITICAL' ? 'Critical' : 'Low'}
                        </span>
                      </td>
                      {userHasPermission('purchases.create') ? (
                        <td>
                          {/* Navigation only — this does not create a purchase order. */}
                          <button
                            type="button"
                            className="link-button"
                            title="Open Import invoice to record a purchase"
                            onClick={() => onNavigate('purchases')}
                          >
                            Purchase
                          </button>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h3>Expiring Soon</h3>
            {viewAll(
              'inventory',
              userHasPermission('inventory.view') || userHasPermission('products.view'),
            )}
          </div>
          {expiry.items.length === 0 ? (
            <p className="muted list-empty">No stock expiring in the next 30 days.</p>
          ) : (
            <div className="table-wrap">
              <table className="dashboard-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Batch</th>
                    <th>Expiry</th>
                    <th>Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {expiry.items.map((item) => (
                    <tr key={`${item.productId}-${item.batchNumber}-${item.expiryDate}`}>
                      <td>{item.name}</td>
                      <td>{item.batchNumber}</td>
                      <td>
                        <span className={`badge badge-${expiryTone(item)}`}>
                          {expiryLabel(item.daysLeft)}
                        </span>
                      </td>
                      <td>{item.quantity}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <section className="panel panel-wide">
        <div className="panel-head">
          <h3>Recent Sales</h3>
          {viewAll('sales', userHasPermission('sales.view'))}
        </div>
        {analytics.recentSales.length === 0 ? (
          <p className="muted list-empty">No sales recorded yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="dashboard-table">
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Date</th>
                  <th>Payment</th>
                  <th>Total</th>
                </tr>
              </thead>
              <tbody>
                {analytics.recentSales.map((sale) => (
                  <tr key={sale.id}>
                    <td>{sale.invoiceNumber}</td>
                    <td>{new Date(sale.createdAt).toLocaleString()}</td>
                    <td>{sale.paymentMethod ?? '—'}</td>
                    <td>{formatPaise(sale.totalPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
