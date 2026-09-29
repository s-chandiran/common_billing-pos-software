# GST Summary

Output tax collected on this pharmacy's completed bills over a date range, grouped by GST rate
slab — the figures a GSTR-1 style filing starts from.

**Source:** [GstSummaryPage.tsx](../../apps/web/src/pages/GstSummaryPage.tsx), rendered from
[App.tsx](../../apps/web/src/App.tsx) when `view === 'gst-summary'`.

## How it is reached and exited

- **Reached:** sidebar → **GST Summary** ([AppShell.tsx](../../apps/web/src/components/AppShell.tsx)).
- **Exited:** any other sidebar entry. No router, no URL — see [README.md](README.md) § Navigation model.
- Holds no cross-screen state; leaving and returning resets the range to *start of this month → today*.

## Permissions

| Gate | Where | Permission |
| --- | --- | --- |
| Sidebar entry | `canViewReports` in `AppShell.tsx` | `reports.view` |
| Data | `GET /v1/reports/gst-summary` in [reports.routes.ts](../../apps/local-server/src/routes/reports.routes.ts) | `reports.view` |

## Data flow

One call: `GET /v1/reports/gst-summary?from=YYYY-MM-DD&to=YYYY-MM-DD` via `getGstSummary()` in
[pos-api.ts](../../apps/web/src/api/pos-api.ts). It refetches whenever `from` or `to` changes; a
sequence counter discards a slow earlier response. Server side:
`ReportsService.getGstSummary` (rejects `from > to`) → `SqliteReportsRepository.getGstSummary`
(the class name is historical; it is MySQL) in
[reports.repository.ts](../../apps/local-server/src/infrastructure/database/repositories/reports.repository.ts).

## UI structure

- Header + quick ranges (**Today / Last 7 days / This month**) and two date inputs.
- Table, one row per slab: GST rate, Taxable value, CGST, SGST, Total tax, Invoice value; footer
  totals row with the distinct bill count.
- A range change dims the table (`analytics-refreshing`) rather than blanking it.
- Amounts print bare (no `₹`), matching the printed bill.

## Business rules

- **Only `COMPLETED` bills count.** A fully returned (`CANCELLED`) or `VOID` bill drops out.
- **Bucketed by shop-local calendar day** through `dayWindow()` (Asia/Kolkata), the same helper as
  every other sales report, so a 01:00 IST bill lands on the right day.
- **Sale prices are tax-inclusive.** Per slab: `taxable = line total − CGST − SGST`; `Invoice value`
  is the sum of line totals. Slab = `cgst_rate_percent + sgst_rate_percent` on the sale line, so it
  reflects the rate *at sale time*, not the product's current rate.
- **Total tax = CGST + SGST** (intra-state only — there is no IGST anywhere in the schema).
- **Footer bill count is distinct bills**, not the sum of per-slab counts: a bill with items in two
  slabs appears in both rows but counts once in the total.
- Integer paise throughout; the UI only formats.

## Edge cases

- No bills in range → "No completed bills in this period."; totals are zero.
- `from > to` or an empty date → the UI shows a message and does not call the API; the API answers `400`.
- Bills are read through `sales` (which carries `shop_id`); another pharmacy's bills are never included.

## Known gaps

- **Partial returns are not netted.** A partial return leaves its bill `COMPLETED`, so tax is
  overstated by the returned lines until the bill is fully returned. `sale_returns` carries its own
  `cgst_paise`/`sgst_paise` (migration 018), so netting is feasible but not done.
- No HSN-wise breakup, no export (CSV/JSON), no purchase-side (input tax) view, no IGST.
- No drill-through from a slab to its bills.
