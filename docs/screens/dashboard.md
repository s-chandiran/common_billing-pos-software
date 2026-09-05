# Dashboard

Read-only overview of the shop: today's numbers, a 14-day revenue trend, top products, payment
mix, low-stock alerts and recent invoices.

**Source:** [DashboardPage.tsx](../../apps/web/src/pages/DashboardPage.tsx),
charts in [SalesCharts.tsx](../../apps/web/src/components/SalesCharts.tsx)

## Entry and exit

- `AppView = 'dashboard'`. Sidebar entry **Dashboard**, shown only when the user has
  `reports.view` ([AppShell.tsx:159](../../apps/web/src/components/AppShell.tsx:159)).
- It is the landing screen after login for users with `reports.view`; everyone else lands on POS
  Checkout.
- Also the destination of **Back** from Shop Settings
  ([App.tsx:102](../../apps/web/src/App.tsx:102)).

## Permissions

`reports.view` — enforced in the UI for the nav entry, and on the API by
`authorize('reports.view')` at
[reports.routes.ts:63](../../apps/local-server/src/routes/reports.routes.ts:63).

## Data flow

One call, once, on mount:

`GET /v1/reports/dashboard` → `getDashboardAnalytics()`
([pos-api.ts:237](../../apps/web/src/api/pos-api.ts:237)).

`DashboardAnalytics` supplies everything on the page:

| Field | Used for |
| --- | --- |
| `todaysSaleCount`, `todaysRevenuePaise` | Top stat cards |
| `totalProducts`, `lowStockCount`, `lowStockThreshold`, `inventoryValuePaise` | Remaining stat cards |
| `trend[]` (date, saleCount, revenuePaise) | Revenue area chart + the vs-yesterday deltas |
| `topProducts[]` | Best-seller banner and the top-products chart |
| `paymentMethods[]` | Payment-mix pie |
| `lowStockItems[]` | Low Inventory Alerts list |
| `recentSales[]` | Recent Invoices table |

## UI structure

1. Header — "Dashboard" + subtitle.
2. Stat grid — five `StatCard`s. Low Stock Items takes the `warning` accent when
   `lowStockCount > 0`.
3. Best-seller panel — rendered only when `topProducts[0].quantity > 0`.
4. `SalesCharts` — Recharts: revenue area chart (last 14 days), top products, payment-method pie.
   Each chart renders an empty-state line instead when its slice of data is empty.
5. Two columns — Low Inventory Alerts (list, or a "all above threshold (N)" message) and Recent
   Invoices (invoice #, local date-time, total).

## Business rules and behaviour

- **Deltas are computed client-side**, not returned by the API:
  `pctDelta(trend.at(-1), trend.at(-2))` for both revenue and sale count
  ([DashboardPage.tsx:8](../../apps/web/src/pages/DashboardPage.tsx:8)). The delta is suppressed
  (no arrow shown) when either point is missing or yesterday was `0` — so the first day of trading
  and any day following a zero-revenue day show no comparison at all rather than "+∞%".
- The trend window is fixed at 14 days by the API; the label "Best seller (last 14 days)" is
  hard-coded to match.
- All money renders through `formatPaise`.
- `recentSales[].createdAt` is formatted with `new Date(...).toLocaleString()` — browser locale and
  browser timezone, not the shop's.

## Edge cases

- **Loading** → `"Loading dashboard…"`.
- **Error or null payload** → a single red line (`ApiError.message`, else
  `"Failed to load dashboard"`); nothing else on the page renders.
- Empty shop: stat cards read `0`, both lists show their empty-state text, charts show their
  empty-state lines.

## Known gaps

- **No refresh.** Data is fetched once on mount, with no interval, no manual refresh button, and no
  invalidation after a sale completes on the POS screen. Navigating away and back re-mounts the
  component, which is currently the only way to update the numbers.
- No date-range control — the ranges (today, 14 days) are whatever the API returns.
- No drill-through: rows in Recent Invoices and Low Inventory are not clickable.
- `lowStockThreshold` is displayed but not configurable from this screen.
- `lowStockItems[]` is capped at 20 rows (worst-first) for the alerts list, but `lowStockCount` comes
  from a separate uncapped `COUNT(*)` ([reports.repository.ts](../../apps/local-server/src/infrastructure/database/repositories/reports.repository.ts))
  so the stat card reflects the true total even when more than 20 products are below threshold.
