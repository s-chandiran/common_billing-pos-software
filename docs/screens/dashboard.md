# Dashboard

Action-oriented overview of the shop: today's numbers, quick actions, an "Attention Required"
panel, a 14-day revenue trend, top products, payment mix, low-stock and expiry tables, and
recent sales. It is meant to answer "what do I need to know or do right now?", not only to
display numbers.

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

## The two halves

The page is deliberately split, and the split is the main thing to understand before changing it:

| Half | Question it answers | Driven by the period selector? |
| --- | --- | --- |
| **Analytics** — KPI cards 1–2, trend chart, payment panel, top products | *How did the pharmacy perform over this period?* | **Yes** |
| **Operational** — Low Stock / Expiring Soon / Inventory Value cards, Quick Actions, Attention Required, both alert tables, Recent Sales | *What needs attention right now?* | **No** — point-in-time |

The Attention Required panel carries the subtitle "Current inventory status" for exactly this
reason: switching 30 days → 7 days is not meant to move those numbers.

## Data flow

One call per period change:

`GET /v1/reports/dashboard?days=N` (or `?from=YYYY-MM-DD&to=YYYY-MM-DD` for the **Custom** range, which overrides `days`) → `getDashboardAnalytics(token, days | { from, to })`
([pos-api.ts](../../apps/web/src/api/pos-api.ts)).

`DashboardAnalytics` supplies everything on the page:

| Field | Used for |
| --- | --- |
| `trend[]` (date, saleCount, revenuePaise, itemCount) | Trend chart, **and every period KPI** (see below) |
| `lowStockCount`, `criticalStockCount`, `lowStockThreshold`, `inventoryValuePaise` | Stat cards 3 and 5 |
| `expiry.{expiredCount, within7Count, within30Count}` | Expiring Soon card + Attention Required |
| `expiry.items[]` | Expiring Soon table |
| `topProducts[]` | Top-products table |
| `paymentMethods[]` | Payment bars |
| `lowStockItems[]` (with `status`) | Low Stock table |
| `recentSales[]` (with `paymentMethod`, `customerName`, `customerPhone`) | Recent Sales table |

`totalProducts` is still returned by the API but is no longer displayed — the KPI slot went to
Expiring Soon, which is the more actionable pharmacy number. `todaysSaleCount` /
`todaysRevenuePaise` are likewise unused by the page now: at the "Today" range the same numbers
come from `trend`, which keeps one definition instead of two.

**Period totals are sums over `trend`, never a second aggregate.** `periodSaleCount`,
`periodRevenuePaise` and `periodItemCount` are `trend.reduce(...)` in `DashboardPage.tsx`, and
`averageSalePaise = floor(revenue / count)` (`0` when there are no bills). The API deliberately
returns no parallel period totals — two aggregates over the same window would eventually disagree.

## UI structure

1. Header — "Dashboard", a time-of-day greeting with the signed-in user's display name, and the
   **period picker** (Today / 7 days / 14 days / 30 days; default 14).
2. Stat grid — five `StatCard`s. The first two are period-scoped and relabel with the range
   ("Sales — last 7 days"), reading "Today's Sales" / "Today's Revenue" at the Today range;
   their sub-lines carry items sold and the average bill. Then Low Stock (sub-line "N critical"),
   Expiring Soon (≤30 days, sub-line "N already expired"), Inventory Value. Low Stock takes the
   `warning` accent when non-zero; Expiring Soon takes `danger` when anything is already expired,
   `warning` when only future expiries exist.
3. **Quick Actions** — New Sale (primary, → POS), Import Invoice (→ Purchases), Add Product
   (→ Inventory), New Customer (→ Customers), View Low Stock (→ Inventory). Each button is
   omitted when the user lacks the permission its screen needs. Rendered as arrow-corner cards
   (`.quick-actions-grid button`, `styles.css`): a corner arrow badge, and on hover/focus a
   `::before` fill that scales in from the right edge (`transform-origin: right`), so the colour
   sweeps right → left. Disabled under `prefers-reduced-motion`. Styling only — no behaviour change.
4. **Attention Required** — one row per non-zero condition (critical stock, expired stock,
   expiring ≤30 days, remaining low stock), each with a **View** link into Inventory. Rows at zero
   are not rendered; when every condition is zero the panel shows an all-clear line.
5. `SalesCharts` — three panels, all scoped to the selected period:
   - **Revenue & Sales** — one Recharts area chart with a `Revenue | Bills | Items Sold` toggle
     (local state in `SalesCharts.tsx`); the metric switches `dataKey`, the Y-axis formatter
     (`formatPaise` vs plain integer) and the tooltip label. Empty-state line when nothing sold.
   - **Payment methods** — a period summary (Revenue / Bills / Average bill) above one horizontal
     bar per tender in fixed `CASH / UPI / CARD` order, **including methods with no revenue**.
   - **Top selling products** — a table (`#`, Product, Qty, Revenue), ordered by revenue.
6. Two columns — **Low Stock** (Product / Stock / Status badge / a **Purchase** link, shown only
   with `purchases.create`) and **Expiring Soon** (Product / Batch / Expiry badge / Qty). Both
   carry a "View all →" into Inventory.
7. **Recent Sales** (full width, renamed from "Recent Invoices") — Invoice # / Customer / Phone / Date / Payment /
   Total, with "View all →" into Sales, shown only with `sales.view`.

The best-seller banner was removed: with Quick Actions and Attention Required above the charts,
the same fact is already visible in the top-products table.

## Business rules and behaviour

- **The period is `days` shop-local calendar days ending today**: Today = 1, 7 days = today plus
  the previous six, and so on. `trend[]` is always exactly that many points, zero-filled, so a day
  with no sales is `0` rather than absent. See `docs/BUSINESS_RULES.md` for the shop-local day rule
  that all three report endpoints now share.
- **Deltas are computed client-side and only at the Today range.**
  `pctDelta(trend.at(-1), trend.at(-2))` for revenue and sale count. Comparing a whole week against
  its last day is meaningless, so every other range shows no arrow. Because a 1-day window has no
  yesterday in it, the Today range **requests `days=2` and slices the extra leading day off before
  display** — it exists only to give the delta something to compare against. The delta is still
  suppressed when yesterday was `0`, so the first day of trading shows no comparison rather
  than "+∞%".
- **A period change never blanks the page.** The previous numbers stay on screen, dimmed and
  `aria-busy`, until the new payload lands (`.analytics-refreshing`). A failed *refetch* keeps the
  last good numbers and shows the error above them; only a first load with nothing to show
  replaces the page.
- **Payment percentages are shares of tender value**, `method amount / total tender amount × 100`,
  never of bill count — the panel is about money. All three methods render even at `₹0 / 0%`, and
  the population is the same `COMPLETED` sales as every other panel (returns and voids excluded).
- **Top products are ordered by revenue** (`revenue DESC, quantity DESC, name`), so the table's
  visual order matches its rightmost column.
- **Low stock has one definition, split into two statuses.** `lowStock()`
  (`reports.repository.ts`) is the single source for `lowStockCount`, `criticalStockCount` and
  `lowStockItems[]`: everything with `inventory_balances.quantity <= lowStockThreshold`, of which
  `CRITICAL` is `quantity <= floor(lowStockThreshold / 2)` and everything else is `LOW`. There is
  no per-product reorder level in the schema, so the critical split is derived from the shop-wide
  threshold rather than stored. `lowStockCount` keeps its previous meaning (all items at or below
  the threshold), so `criticalStockCount` is always a subset of it.
- **Expiry buckets** come from `expiry()`, over one eligibility condition —
  `product_batches.shop_id = ? AND quantity > 0` — with date ranges layered on top, against
  "today" in **Asia/Kolkata** (the same fixed zone the receipt renderers print in; there is no
  per-shop timezone column). `expired`: `expiry_date < today`. `within7`:
  `today <= expiry_date <= today+7`. `within30`: `today <= expiry_date <= today+30` — so within7
  is a subset of within30.
- **Expiry counts are distinct products; the table rows are batches.** A product with five expired
  batches counts once in `expiredCount` but can contribute several rows to `items[]`, which is the
  nearest 8 batches (`expiry_date ASC, name, batch_number`) and includes already-expired stock,
  since that is the most urgent thing to pull off the shelf.
- `daysLeft` is a whole-calendar-day difference computed server-side: `-1` expired yesterday, `0`
  expires today, `1` expires tomorrow.
- **`recentSales[].paymentMethod` is `'SPLIT'` for a bill with more than one distinct tender**, the
  method itself for a single-tender bill, and `null` (rendered `—`) when the sale has no payment
  rows. It is never an arbitrarily chosen one of several methods.
- **The Low Stock "Purchase" link only navigates** to the Import invoice screen. It does not create
  a purchase order or notify a supplier — nothing in this codebase does — so the label and its
  tooltip deliberately avoid the word "reorder".
- All money renders through `formatPaise`.
- **`inventoryValuePaise` is a cost-basis figure** — money tied up in stock at what the pharmacy
  paid, not what it could sell for. `getInventoryReport()` (`reports.repository.ts`) values each
  pharmacy product's stock as the sum of `quantity × purchase_price_paise` across its own
  unexpired, in-stock batches — the same set `hydrateProduct()`/`availableQuantity` treats as
  sellable — rather than total quantity times the single `products.selling_price_paise` value
  (which is retail/MRP, set once at first import/edit, and goes stale the moment a later purchase
  brings the same product in at a different price). Retail products (no batches, and no
  purchase-price field anywhere in the schema) still use
  `inventory_balances.quantity × products.selling_price_paise` — that's the only price available
  for them, so their contribution to this total is a retail figure, not cost.
- `recentSales[].createdAt` is formatted with `new Date(...).toLocaleString()` — browser locale and
  browser timezone, not the shop's.

## Edge cases

- **First load** → `"Loading dashboard…"`; a **period change** dims the existing page instead.
- **Error with no data to show** → a single red line (`ApiError.message`, else
  `"Failed to load dashboard"`). **Error on a refetch** → the same message as a banner above the
  last good numbers.
- Empty shop / period with no sales: stat cards read `0`, average bill `₹0`, all three payment bars
  `₹0 / 0%`, `trend` still has exactly `days` zero points, and the chart and tables show their
  empty-state lines.

## Add-on bills from Recent Sales

The eye icon on a Recent Sales row opens `SaleDetailModal`, which carries the **+ Add items** button for a same-day completed bill (see `docs/screens/sales.md` § Add-on bills). The Dashboard itself has no new data or API call.

## Known gaps

- **Auto-refresh is limited to "tab revisited".** Data is fetched on mount, on every period change,
  and when the browser tab becomes visible again more than 60 s after the last load
  (`visibilitychange`). There is no interval and no manual refresh button. An in-app "sale
  completed" event was deliberately *not* built: with no router, POS Checkout and the Dashboard are
  never mounted together, so navigating to the Dashboard already refetches. The case this covers is a
  Dashboard left open on a screen while another terminal sells.
- **Custom range is capped at 90 days and shows no vs-yesterday delta** (the delta is a Today-only
  comparison). A custom range may end in the past; the operational half (stock, expiry, recent
  sales) is still point-in-time and ignores it.
- The 30-day expiry horizon is fixed and independent of the period picker.
- No per-method trend — the payment panel is a period total, not a series.
- Partial drill-through: an invoice number in **Recent Sales** opens a read-only bill detail modal
  (`SaleDetailModal`, `GET /v1/sales/:id`, only for users with `sales.view`). Low Stock and Expiring
  Soon rows are still not clickable, and "View all" / the per-row Purchase link land on the
  destination screen unfiltered — Inventory has no low-stock or expiry filter to deep-link into.
- **No per-product reorder level.** "Critical" is derived from half the shop-wide
  `lowStockThreshold`; a slow-moving product and a fast-moving one are judged by the same number.
- No Return/Refund quick action — returns and voids are API-only with no UI
  (see [sales.md](sales.md)).
- The expiry "today" is fixed to `Asia/Kolkata`, not a per-shop setting — a shop in another zone
  would see its buckets roll over at the wrong hour. `TBD — needs confirmation` whether a per-shop
  timezone is wanted.
- Expiry covers pharmacy products only, because retail products have no `product_batches` rows.
- `lowStockThreshold` is displayed but not configurable from this screen.
- `lowStockItems[]` is capped at 20 rows (worst-first) for the alerts list, but `lowStockCount` comes
  from a separate uncapped `COUNT(*)` ([reports.repository.ts](../../apps/local-server/src/infrastructure/database/repositories/reports.repository.ts))
  so the stat card reflects the true total even when more than 20 products are below threshold.
