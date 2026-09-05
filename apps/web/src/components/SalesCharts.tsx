import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatPaise } from '@retail-pos/shared-utils';
import type { DashboardAnalytics } from '../api/pos-api.js';

const PAYMENT_COLORS: Record<string, string> = {
  CASH: '#d97706',
  UPI: '#0f766e',
  CARD: '#2563eb',
};
const FALLBACK_COLORS = ['#0f766e', '#2563eb', '#d97706'];

interface SalesChartsProps {
  analytics: DashboardAnalytics;
}

export function SalesCharts({ analytics }: SalesChartsProps) {
  const hasTrend = analytics.trend.some((d) => d.revenuePaise > 0 || d.saleCount > 0);
  const hasProducts = analytics.topProducts.length > 0;
  const hasPayments = analytics.paymentMethods.length > 0;
  const paymentTotal = analytics.paymentMethods.reduce((sum, method) => sum + method.revenuePaise, 0);
  const maxQuantity = Math.max(...analytics.topProducts.map((product) => product.quantity), 1);

  return (
    <div className="dashboard-charts">
      <section className="panel chart-panel chart-wide">
        <h2>Revenue — last 14 days</h2>
        {!hasTrend ? (
          <p className="muted chart-empty">Not enough sales yet to chart a trend.</p>
        ) : (
          <ResponsiveContainer width="100%" height={260}>
            <AreaChart data={analytics.trend} margin={{ left: -12, right: 8, top: 8 }}>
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
                tickFormatter={(value: number) => formatPaise(value)}
              />
              <Tooltip
                cursor={{ stroke: '#bcccdc', strokeDasharray: '3 3' }}
                formatter={(value, name) => {
                  if (name === 'revenuePaise') return [formatPaise(Number(value)), 'Revenue'];
                  return [value, 'Sales'];
                }}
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
                dataKey="revenuePaise"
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
        <h2>Payment methods</h2>
        {!hasPayments ? (
          <p className="muted chart-empty">No sales recorded yet.</p>
        ) : (
          <div className="payment-chart">
            <div className="payment-donut">
              <ResponsiveContainer width="100%" height={180}>
                <PieChart>
                  <Pie
                    data={analytics.paymentMethods}
                    dataKey="revenuePaise"
                    nameKey="method"
                    innerRadius={62}
                    outerRadius={88}
                    paddingAngle={3}
                    stroke="none"
                  >
                    {analytics.paymentMethods.map((entry, index) => (
                      <Cell
                        key={entry.method}
                        fill={PAYMENT_COLORS[entry.method] ?? FALLBACK_COLORS[index % FALLBACK_COLORS.length]}
                      />
                    ))}
                  </Pie>
                  <Tooltip formatter={(value) => formatPaise(Number(value))} />
                </PieChart>
              </ResponsiveContainer>
              <div className="payment-donut-center">
                <p>Total</p>
                <strong>{formatPaise(paymentTotal)}</strong>
              </div>
            </div>
            <div className="payment-legend">
              {analytics.paymentMethods.map((method, index) => {
                const pct = paymentTotal > 0 ? (method.revenuePaise / paymentTotal) * 100 : 0;
                return (
                  <div key={method.method} className="payment-legend-row">
                    <span
                      className="payment-dot"
                      style={{
                        background:
                          PAYMENT_COLORS[method.method] ?? FALLBACK_COLORS[index % FALLBACK_COLORS.length],
                      }}
                    />
                    <span className="payment-label">{method.method.toLowerCase()}</span>
                    <span className="payment-count">{method.transactionCount}×</span>
                    <span className="payment-pct">{pct.toFixed(0)}%</span>
                    <span className="payment-amount">{formatPaise(method.revenuePaise)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      <section className="panel chart-panel chart-full">
        <h2>Top selling products</h2>
        {!hasProducts ? (
          <p className="muted chart-empty">No sales recorded yet.</p>
        ) : (
          <div className="top-products">
            {analytics.topProducts.map((product, index) => (
              <div key={product.name} className="top-product-row">
                <span className="top-product-rank">{index + 1}</span>
                <span className="top-product-avatar">{product.name.trim().slice(0, 1).toUpperCase()}</span>
                <span className="top-product-name">{product.name}</span>
                <div className="top-product-bar">
                  <div
                    className="top-product-bar-fill"
                    style={{ width: `${Math.max(4, (product.quantity / maxQuantity) * 100)}%` }}
                  />
                </div>
                <span className="top-product-qty">{product.quantity} sold</span>
                <span className="top-product-revenue">{formatPaise(product.revenuePaise)}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
