import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatPaise } from '@retail-pos/shared-utils';
import "@fortawesome/fontawesome-free/css/all.css";

import {
  getDashboardAnalytics,
  type DashboardAnalytics,
  type DashboardExpiryItem,
} from '../api/pos-api.js';
import { ApiError } from '../api/client.js';
import { getAccessToken, getStoredUser, userHasPermission } from '../lib/session.js';
import { SalesCharts } from '../components/SalesCharts.js';
import { SaleDetailModal } from '../components/SaleDetailModal.js';
import { IconEye } from '../components/ActionIcons.js';
import { TooltipButton } from '../components/TooltipButton.js';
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

/** Shop-local (India) calendar day, `offsetDays` from today — matches server bucketing. */
function shopDay(offsetDays = 0): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toLocaleDateString('en-CA', {
    timeZone: 'Asia/Kolkata',
  });
}

const MAX_CUSTOM_DAYS = 90;
/** Re-fetch when the tab is revisited after being away this long. */
const STALE_AFTER_MS = 60_000;

function customRangeError(from: string, to: string): string | null {
  if (!from || !to) return 'Pick both dates.';
  if (from > to) return 'The start date must be on or before the end date.';
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  if (span > MAX_CUSTOM_DAYS) return `Choose at most ${MAX_CUSTOM_DAYS} days.`;
  return null;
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
  // A custom range replaces `days` while set; null = one of the preset ranges.
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(null);
  const [customDraft, setCustomDraft] = useState(() => ({ from: shopDay(-6), to: shopDay() }));
  const [detailId, setDetailId] = useState<string | null>(null);
  // Bumped when the tab comes back after a while, to refetch without a range change.
  const [reloadTick, setReloadTick] = useState(0);
  const loadedAt = useRef(Date.now());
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
    getDashboardAnalytics(token, custom ?? (days === 1 ? 2 : days))
      .then((data) => {
        // A range change keeps the previous data on screen until the new data
        // lands, so the page dims instead of blanking on every click.
        if (!cancelled) {
          setAnalytics(data);
          loadedAt.current = Date.now();
        }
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
  }, [token, days, custom, reloadTick]);

  // Another terminal may have sold while this tab sat open. POS and Dashboard are never
  // mounted together (no router), so there is no in-app event to react to; instead refetch
  // when the tab is revisited after being away for a while.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - loadedAt.current > STALE_AFTER_MS) {
        setReloadTick((tick) => tick + 1);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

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
  const trend = custom ? analytics.trend : analytics.trend.slice(-days);

  // Period totals are sums over `trend` — the API returns no parallel aggregate, so
  // there is exactly one definition of "revenue over this period".
  const periodSaleCount = trend.reduce((sum, point) => sum + point.saleCount, 0);
  const periodRevenuePaise = trend.reduce((sum, point) => sum + point.revenuePaise, 0);
  const periodItemCount = trend.reduce((sum, point) => sum + point.itemCount, 0);
  const averageSalePaise =
    periodSaleCount > 0 ? Math.floor(periodRevenuePaise / periodSaleCount) : 0;

  // The vs-yesterday comparison only means anything for a single-day range —
  // comparing a whole week against its last day would be nonsense.
  const isToday = !custom && days === 1;
  const periodLabel = custom ? `${custom.from} to ${custom.to}` : rangeSuffix(days);
  const last = analytics.trend.at(-1);
  const previous = analytics.trend.at(-2);
  const revenueDelta = isToday ? pctDelta(last?.revenuePaise, previous?.revenuePaise) : null;
  const salesDelta = isToday ? pctDelta(last?.saleCount, previous?.saleCount) : null;

  // Each action is hidden when the user lacks the permission its screen needs,
  // matching the sidebar gates in AppShell.
  const actions: { key: string; label: string; view: AppView; primary?: boolean }[] = [
    ...(userHasPermission('sales.create')
      ? [{ key: 'sale', label: '+ New Sale', view: 'pos' as AppView, primary: true }]
      : []),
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
              className={!custom && range.days === days ? 'range-active' : ''}
              aria-pressed={!custom && range.days === days}
              onClick={() => {
                setCustom(null);
                setDays(range.days);
              }}
            >
              {range.label}
            </button>
          ))}
          <button
            type="button"
            className={custom ? 'range-active' : ''}
            aria-pressed={Boolean(custom)}
            onClick={() => {
              if (!customRangeError(customDraft.from, customDraft.to)) setCustom({ ...customDraft });
            }}
          >
            Custom
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', margin: '4px 0 8px' }}>
        <label className="muted">
          From{' '}
          <input
            type="date"
            value={customDraft.from}
            max={customDraft.to || undefined}
            onChange={(e) => {
              const next = { ...customDraft, from: e.target.value };
              setCustomDraft(next);
              if (custom && !customRangeError(next.from, next.to)) setCustom(next);
            }}
          />
        </label>
        <label className="muted">
          To{' '}
          <input
            type="date"
            value={customDraft.to}
            min={customDraft.from || undefined}
            onChange={(e) => {
              const next = { ...customDraft, to: e.target.value };
              setCustomDraft(next);
              if (custom && !customRangeError(next.from, next.to)) setCustom(next);
            }}
          />
        </label>
        {customRangeError(customDraft.from, customDraft.to) && custom ? (
          <span className="error">{customRangeError(customDraft.from, customDraft.to)}</span>
        ) : null}
      </div>

      {error ? <p className="error">{error}</p> : null}

      <div className="stat-grid" aria-busy={refreshing}>
        <StatCard
          label={isToday ? "Today's Sales" : `Sales — ${periodLabel}`}
          value={`${periodSaleCount}`}
          delta={salesDelta}
          note={periodItemCount > 0 ? `${periodItemCount} items sold` : null}
        />
        <StatCard
          label={isToday ? "Today's Revenue" : `Revenue — ${periodLabel}`}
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
        <h3 className='tableheadcolor'><i className="fa-solid fa-bolt"></i> Quick Actions</h3>
        <div className="quick-actions-grid">
          {actions.map((action) => (
            <button
              key={action.key}
              type="button"
              className={action.primary ? 'primary' : 'secondary'}
              onClick={() => onNavigate(action.view)}
            >
              <span className="quick-action-label">{action.label}</span>
              <span className="quick-action-arrow" aria-hidden="true">→</span>
            </button>
          ))}
        </div>
      </section>

      <section className="panel attention-panel">
        <div className="panel-head-stacked tableheadcolor">
          <h3><i className="fa-solid fa-circle-exclamation"></i> Attention Required</h3>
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
          rangeLabel={periodLabel}
        />
      </div>

      <div className="dashboard-columns">
        <section className="panel">
          <div className="panel-head tableheadcolor">
            <h3><i className="fa-solid fa-cubes"></i> Low Stock</h3>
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
              <table className="dashboard-table tableheadcolor">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th className="col-num">Stock</th>
                    <th className="col-center">Status</th>
                    {userHasPermission('purchases.create') ? <th className="col-center" /> : null}
                  </tr>
                </thead>
                <tbody>
                  {analytics.lowStockItems.map((item) => (
                    <tr key={item.productId}>
                      <td>{item.name}</td>
                      <td className="col-num">{item.quantity}</td>
                      <td className="col-center">
                        <span
                          className={`badge ${item.status === 'CRITICAL' ? 'badge-danger' : 'badge-warning'}`}
                        >
                          {item.status === 'CRITICAL' ? 'Critical' : 'Low'}
                        </span>
                      </td>
                      {userHasPermission('purchases.create') ? (
                        <td className="col-center">
                          {/* Navigation only — this does not create a purchase order. */}
                          <button
                            type="button"
                            className="link-button"
                            title="Open Purchase to record a purchase"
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
          <div className="panel-head tableheadcolor">
            <h3><i className="fa-solid fa-calendar-days"></i> Expiring Soon</h3>
            {viewAll(
              'inventory',
              userHasPermission('inventory.view') || userHasPermission('products.view'),
            )}
          </div>
          {expiry.items.length === 0 ? (
            <p className="muted list-empty">No stock expiring in the next 30 days.</p>
          ) : (
            <div className="table-wrap">
              <table className="dashboard-table tableheadcolor">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Batch</th>
                    <th className="col-center">Expiry</th>
                    <th className="col-num">Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {expiry.items.map((item) => (
                    <tr key={`${item.productId}-${item.batchNumber}-${item.expiryDate}`}>
                      <td>{item.name}</td>
                      <td>{item.batchNumber}</td>
                      <td className="col-center">
                        <span className={`badge badge-${expiryTone(item)}`}>
                          {expiryLabel(item.daysLeft)}
                        </span>
                      </td>
                      <td className="col-num">{item.quantity}</td>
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
          <h3><i className="fa-solid fa-file"></i> Recent Sales</h3>
          {viewAll('sales', userHasPermission('sales.view'))}
        </div>
        {analytics.recentSales.length === 0 ? (
          <p className="muted list-empty">No sales recorded yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="dashboard-table tableheadcolor">
              <thead>
                <tr>
                  <th>Invoice #</th>
                  <th>Customer</th>
                  <th>Phone</th>
                  <th className="col-center">Date</th>
                  <th>Payment</th>
                  <th className="col-num">Total</th>
                  <th className="col-center">Actions</th>
                </tr>
              </thead>
              <tbody>
                {analytics.recentSales.map((sale) => (
                  <tr key={sale.id}>
                    <td>
                      {userHasPermission('sales.view') ? (
                        <button type="button" className="link-button" onClick={() => setDetailId(sale.id)}>
                          {sale.invoiceNumber}
                        </button>
                      ) : (
                        sale.invoiceNumber
                      )}
                    </td>
                    <td>{sale.customerName ?? <span className="muted">Walk-in</span>}</td>
                    <td>{sale.customerPhone ?? '—'}</td>
                    <td className="col-center">{new Date(sale.createdAt).toLocaleString()}</td>
                    <td>{sale.paymentMethod ?? '—'}</td>
                    <td className="col-num">{formatPaise(sale.totalPaise)}</td>
                    <td className="col-center" data-label="Actions">
                      {userHasPermission('sales.view') ? (
                        <TooltipButton
                          type="button"
                          className="ghost icon-btn view"
                          tooltip={`View ${sale.invoiceNumber}`}
                          onClick={() => setDetailId(sale.id)}
                        >
                          <IconEye />
                        </TooltipButton>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {detailId ? <SaleDetailModal saleId={detailId} onClose={() => setDetailId(null)} /> : null}
    </div>
  );
}
