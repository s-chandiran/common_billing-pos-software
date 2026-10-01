# Reports

Three shop reports on one screen: product-wise sales, confirmed purchase lines, and current stock.
Each can be downloaded as PDF or CSV of the rows just applied.

**Source:** [ReportsPage.tsx](../../apps/web/src/pages/ReportsPage.tsx), rendered from
[App.tsx](../../apps/web/src/App.tsx) when `view === 'reports'`.

## How it is reached and exited

- **Reached:** top nav → **Reports** ([AppShell.tsx](../../apps/web/src/components/AppShell.tsx)).
  The phone menu lists the same entry. It is omitted without `reports.view`.
- **Exited:** any other nav entry. No router, no URL — see [README.md](README.md) § Navigation model.
- Holds no cross-screen state. Leaving and returning resets the tab to Sales Reports and the
  dates to *start of this month → today*. Nothing loads until **Apply**.

## Permissions

| Gate | Where | Permission |
| --- | --- | --- |
| Nav entry | `canViewReports` in `AppShell.tsx` | `reports.view` |
| Data and downloads | `GET /v1/reports/product-sales`, `/purchase-lines`, `/stock` | `reports.view` |

GST Summary stays under **Sales**. This screen does not replace it.

## Data flow

Apply calls one of `getProductSales` / `getPurchaseLines` / `getStockReport` in
[pos-api.ts](../../apps/web/src/api/pos-api.ts). Download PDF and Download CSV call the same path
with `format=pdf` or `format=csv` via `downloadReport()`, using the filters from the last Apply,
not the inputs still being edited.

Server: `ReportsService` (rejects `from > to` before the repository) →
`SqliteReportsRepository` in
[reports.repository.ts](../../apps/local-server/src/infrastructure/database/repositories/reports.repository.ts).
CSV is built in [reports.routes.ts](../../apps/local-server/src/routes/reports.routes.ts). PDF is
`buildReportPdf()` in [report-pdf.ts](../../apps/local-server/src/infrastructure/pdf/report-pdf.ts),
the existing pdfmake printer and Roboto fonts.

## UI structure

- Tabs: **Sales Reports**, **Purchase Reports**, **Stock Reports**. Switching tabs clears the table
  until Apply.
- Sales and Purchase: From, To, Find (medicine name or part), Apply, Download PDF, Download CSV.
- Stock: Find and the same buttons. The header says dates do not apply, and the date inputs are hidden.
- Empty result: “No records found for this date range.”
- A hit on the 2,000-row cap shows a note to narrow the dates or the medicine name.

## Business rules

- Sales: `COMPLETED` bills only, shop-local days (`Asia/Kolkata`), grouped by product. Amount is
  `SUM(line_total_paise)`. Partial returns are not netted.
- Purchases: `CONFIRMED` invoices only. `bill_date` is an inclusive `YYYY-MM-DD` compare, not the
  sales `created_at` window. Product name is `product_catalog_name` when set, otherwise the vendor
  line text. Amount is `amount_paise`.
- Stock: batches with `quantity > 0` for this shop, including expired. Columns are product, batch,
  expiry, quantity.
- Find escapes `%`, `_`, and `\` and uses `LIKE ... ESCAPE '\'`.
- CSV amounts are rupees with two decimals and no currency symbol. The file is UTF-8 with a BOM.

## Edge cases

- `from > to` disables Apply. The API still returns `400` if a client sends it.
- Download stays disabled until a report has loaded.
- A name that matches nothing is an empty table, not an error.
