import { useState } from 'react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatPaise } from '@retail-pos/shared-utils';
import type {
  DashboardPaymentMethod,
  DashboardTopProduct,
  DashboardTrendPoint,
} from '../api/pos-api.js';

const PAYMENT_COLORS: Record<string, string> = {
  CASH: '#d97706',
  UPI: '#0f766e',
  CARD: '#2563eb',
};

/**
 * Every tender the system supports (`PaymentMethod` in `@retail-pos/shared-types`),
 * in a fixed display order. Methods with no revenue still get a row — "UPI ₹0" tells
 * the owner something real. There is no CREDIT tender in this product.
 */
const PAYMENT_ORDER = ['CASH', 'UPI', 'CARD'] as const;

type Metric = 'revenue' | 'bills' | 'items';

/** Keyed by metric so the lookup below needs no fallback. */
const METRICS: Record<Metric, { label: string; dataKey: keyof DashboardTrendPoint }> = {
  revenue: { label: 'Revenue', dataKey: 'revenuePaise' },
  bills: { label: 'Bills', dataKey: 'saleCount' },
  items: { label: 'Items Sold', dataKey: 'itemCount' },
};

const METRIC_ORDER: Metric[] = ['revenue', 'bills', 'items'];

interface SalesChartsProps {
  trend: DashboardTrendPoint[];
  topProducts: DashboardTopProduct[];
  paymentMethods: DashboardPaymentMethod[];
  periodRevenuePaise: number;
  periodSaleCount: number;
  averageSalePaise: number;
  /** "today" / "last 7 days" — for panel headings. */
  rangeLabel: string;
}

export function SalesCharts({
  trend,
  topProducts,
  paymentMethods,
  periodRevenuePaise,
  periodSaleCount,
  averageSalePaise,
  rangeLabel,
}: SalesChartsProps) {
  const [metric, setMetric] = useState<Metric>('revenue');
  const active = METRICS[metric];
  const isMoney = metric === 'revenue';

  const hasTrend = trend.some((d) => d.revenuePaise > 0 || d.saleCount > 0);
  const hasProducts = topProducts.length > 0;

  const byMethod = new Map(paymentMethods.map((m) => [m.method, m]));
  // Denominator is total tender *value*, not bill count — the panel shows money.
  const paymentTotal = paymentMethods.reduce((sum, method) => sum + method.revenuePaise, 0);
  const paymentRows = PAYMENT_ORDER.map((method) => {
    const row = byMethod.get(method);
    const revenuePaise = row?.revenuePaise ?? 0;
    return {
      method,
      revenuePaise,
      transactionCount: row?.transactionCount ?? 0,
      pct: paymentTotal > 0 ? (revenuePaise / paymentTotal) * 100 : 0,
    };
  });

  const formatMetric = (value: number) => (isMoney ? formatPaise(value) : `${value}`);

  return (
    <div className="dashboard-charts">
      <section className="panel chart-panel chart-wide">
        <div className="panel-head tableheadcolor">
          <h2><i className="fa-solid fa-chart-column"></i> Revenue &amp; Sales — {rangeLabel}</h2>
          <div className="metric-toggle" role="group" aria-label="Chart metric">
            {METRIC_ORDER.map((key) => (
              <button
                key={key}
                type="button"
                className={key === metric ? 'metric-active' : ''}
                aria-pressed={key === metric}
                onClick={() => setMetric(key)}
              >
                {METRICS[key].label}
              </button>
            ))}
          </div>
        </div>
        {!hasTrend ? (
          <p className="muted chart-empty">Not enough sales yet to chart a trend.</p>
        ) : (
          <ResponsiveContainer width="100%" height={260}>
            <AreaChart data={trend} margin={{ left: -12, right: 8, top: 8 }}>
              <defs>
                <linearGradient id="revenueFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#0f766e" stopOpacity={0.32} />
                  <stop offset="100%" stopColor="#0f766e" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="#d9e2ec" />
              <XAxis
                dataKey="date"
                tickFormatter={(date: string) =>
                  new Date(date).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
                }
                tick={{ fontSize: 11, fill: '#627d98' }}
                axisLine={{ stroke: '#d9e2ec' }}
                tickLine={false}
              />
              <YAxis
                tick={{ fontSize: 11, fill: '#627d98' }}
                axisLine={false}
                tickLine={false}
                width={48}
                allowDecimals={false}
                tickFormatter={formatMetric}
              />
              <Tooltip
                cursor={{ stroke: '#bcccdc', strokeDasharray: '3 3' }}
                formatter={(value) => [formatMetric(Number(value)), active.label]}
                labelFormatter={(label) =>
                  new Date(String(label)).toLocaleDateString(undefined, {
                    weekday: 'short',
                    day: 'numeric',
                    month: 'short',
                  })
                }
              />
              <Area
                type="monotone"
                dataKey={active.dataKey}
                stroke="#0f766e"
                strokeWidth={2}
                fill="url(#revenueFill)"
                dot={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </section>

      <section className="panel chart-panel">
        <h2 className='tableheadcolor'><i className="fa-solid fa-credit-card"></i> Payment methods</h2>
        <dl className="sales-summary">
          <div>
            <dt>Revenue</dt>
            <dd>{formatPaise(periodRevenuePaise)}</dd>
          </div>
          <div>
            <dt>Bills</dt>
            <dd>{periodSaleCount}</dd>
          </div>
          <div>
            <dt>Average bill</dt>
            <dd>{formatPaise(averageSalePaise)}</dd>
          </div>
        </dl>
        <div className="payment-bars">
          {paymentRows.map((row) => (
            <div key={row.method} className="payment-bar-row">
              <span className="payment-bar-label">{row.method}</span>
              <span className="payment-bar-track">
                <span
                  className="payment-bar-fill"
                  style={{ width: `${row.pct}%`, background: PAYMENT_COLORS[row.method] }}
                />
              </span>
              <span className="payment-bar-amount">{formatPaise(row.revenuePaise)}</span>
              <span className="payment-bar-count">{row.transactionCount}×</span>
              <span className="payment-bar-pct">{row.pct.toFixed(0)}%</span>
            </div>
          ))}
        </div>
      </section>

      <section className="panel chart-panel chart-full">
        <h2><i className="fa-solid fa-trophy"></i> Top selling products — {rangeLabel}</h2>
        {!hasProducts ? (
          <p className="muted chart-empty">No sales recorded yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="dashboard-table table-numeric tableheadcolor">
              <thead>
                <tr>
                  <th className="col-rank">#</th>
                  <th>Product</th>
                  <th className="col-num">Qty</th>
                  <th className="col-num">Revenue</th>
                </tr>
              </thead>
              <tbody>
                {topProducts.map((product, index) => (
                  <tr key={product.name}>
                    <td className="col-rank">{index + 1}</td>
                    <td>{product.name}</td>
                    <td className="col-num">{product.quantity}</td>
                    <td className="col-num">{formatPaise(product.revenuePaise)}</td>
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
