# Sales

The bill history for one pharmacy: every sale raised at this shop, searchable and filterable,
with per-row reprint (80mm thermal HTML) and invoice PDF download.

> This screen replaced the "Sales reports coming soon." stub that previously occupied the
> `sales` view. The old `docs/screens/stub-screens.md` is gone — there are no stub screens left.

**Source:** [SalesPage.tsx](../../apps/web/src/pages/SalesPage.tsx), rendered from
[App.tsx](../../apps/web/src/App.tsx) when `view === 'sales'`.

## How it is reached and exited

- **Reached:** sidebar → **Sales** ([AppShell.tsx](../../apps/web/src/components/AppShell.tsx)).
- **Exited:** any other sidebar entry. There is no router, so no URL, no deep link, and no Back
  button behaviour — see [README.md](README.md) § Navigation model.
- The screen holds no cross-screen state; leaving and returning refetches from page 1 with
  filters reset.

## Permissions

| Gate | Where | Permission |
| --- | --- | --- |
| Sidebar entry | `canViewSales` in [AppShell.tsx](../../apps/web/src/components/AppShell.tsx) | `sales.view` |
| List data | `GET /v1/sales` in [sales.routes.ts](../../apps/local-server/src/routes/sales.routes.ts) | `sales.view` |
| Print / PDF | `GET /v1/sales/:id/invoice.html`, `GET /v1/sales/:id/invoice.pdf` | `sales.view` |
| Reorder button + preview | `GET /v1/sales/:id/reorder-preview` | `sales.create` |

The nav gate and the server guard now agree. **This is a change:** the entry was previously gated
on `reports.view`, which hid the screen from the seeded `CASHIER` role even though that role holds
`sales.view` and the API would have served it. A cashier can now see and reprint bills.

There is no separate "view other users' sales" permission — `sales.view` shows every bill in the
shop, not only the signed-in user's. `sales.user_id` is recorded but not filtered on or displayed.

## Data flow

One call, refetched (debounced 250ms) whenever any filter or the page number changes:

- `listSales(token, { q?, from?, to?, status?, page, pageSize: 25 })`
  → `GET /v1/sales` ([pos-api.ts](../../apps/web/src/api/pos-api.ts)).

Per-row actions reuse the endpoints the POS Checkout receipt buttons already use:

- **Print** → `fetchInvoiceHtml()` → `GET /v1/sales/:id/invoice.html` (the A4 invoice, same layout
  as the PDF), injected as `srcdoc` into
  the hidden off-screen iframe in [print.ts](../../apps/web/src/lib/print.ts) and printed from the
  parent. Bearer auth is why the HTML is fetched rather than pointed at with an iframe `src`.
- **PDF** → `fetchInvoicePdfBlob()` → `GET /v1/sales/:id/invoice.pdf?download=1`, saved via
  `downloadBlob()` as `<invoiceNumber>.pdf`.

Both printed documents follow the same conventions, described in full in
[API.md](../API.md#sales--returns): amounts inside the item table and GST summary print as bare
numbers (the `₹` is kept only for `Total Amount`, the grand `Total` and the savings line), the PDF
embeds Roboto so `₹` renders at all, and each medicine's Batch/Exp/Pack line is bound to the priced
row above it. Both carry a per-sheet footer of bill number + `Page X of Y`, but **Chromium ignores
the HTML's `@page` margin boxes**, so a bill sent to a printer through the Print button is numbered
only if the operator ticks "Headers and footers" in Chrome's print dialog — the PDF download always
is. Changing one renderer without the other makes the printed page and the downloaded PDF of the
same bill disagree.

A `requestSeq` ref discards a slow in-flight response whose filters have since changed, so a
laggy earlier query cannot overwrite a newer result (same guard as `CustomersPage`).

## UI structure

1. **Header** — title and one line of description. No action buttons; this screen creates nothing.
2. **Filter panel** (`.filter-row`) — Search (invoice number or patient name), From, To, Status,
   and a **Clear filters** button that appears only when at least one filter is set.
3. **Bills panel** — count in the heading, then a table:
   Invoice · Billed on · Patient · Doctor · Items · Payment · Total · Status · Actions.
4. **Pagination** — 25 per page, Previous / Next, "Page N of M", total count.

## Business rules and behaviour

- **Shop scoping** — every clause of `listSales` is anchored on `shop_id = ?`
  ([sales.repository.ts](../../apps/local-server/src/infrastructure/database/repositories/sales.repository.ts)).
  A bill list is precisely the query that would leak another pharmacy's takings if the scope were
  dropped.
- **Ordering** — `created_at DESC, id DESC`; newest bill first.
- **Search** — a `LIKE '%term%'` on `invoice_number` **or** `patient_name`. Not on doctor name,
  not on product. POS now stamps `patient_name` with the entered customer name, so new bills are
  findable by customer name here.
- **`customerId` filter** — `GET /v1/sales?customerId=<uuid>` restricts the list to one customer's
  bills (`s.customer_id = ?`, still inside `s.shop_id = ?`). This screen does not send it; the
  Customers screen's History modal does ([customers.md](customers.md)).
- **Date range** — `from`/`to` are inclusive calendar days compared against the ISO `created_at`
  string. `to` is padded to `T23:59:59.999Z` server-side; without that padding a bare
  `'YYYY-MM-DD'` upper bound would exclude everything billed on that day.
- **Status labels** — the DB stores `COMPLETED` / `CANCELLED` / `VOID`. `CANCELLED` is displayed
  as **Returned**, because that status is set only when a return covers the whole bill
  (`buildReturnCommit` → `isFullReturn`); nothing else cancels a sale.
- **Item count and payment methods** are per-row subqueries (`COUNT(sale_items)` and
  `GROUP_CONCAT(DISTINCT payments.method)`), not stored columns. A split-tender bill shows e.g.
  `CASH, UPI` with no amounts.
- **Money** — integer paise throughout; `formatPaise` supplies the ₹ symbol, so the cell must not
  prefix another one.
- **Filter changes reset to page 1** — page 4 of the old result set is rarely a page at all in the
  new one.
- **Only one row action runs at a time** — every Print/PDF button disables while any is in flight,
  because both share the single print iframe and one download slot.

## Edge cases

- **Expired session** — `getAccessToken()` returns null: the screen renders an inline "session has
  expired, reload and sign in again" message and makes no request. There is still no global 401
  handling anywhere in the app (README.md § Shared session).
- **Empty result** — distinguishes "No bills match these filters." from "No bills raised yet."
- **Unparseable `createdAt`** — `formatBilledAt` falls back to printing the raw ISO string rather
  than `Invalid Date`.
- **Print/PDF failure** — the error text lands in the panel-level error line; the row stays.
- **A `VOID` or `CANCELLED` bill still prints.** The receipt renderers do not check status, so a
  reprinted voided bill looks identical to a live one. Flagged as a gap below.

## Returns and void

Each row for a `COMPLETED` bill gets two extra action buttons, each gated on its own permission
(`sales.return`/`sales.void` — both held by `CASHIER` as of this change, see
[BUSINESS_RULES.md](../BUSINESS_RULES.md) § Returns & Cancel):

- **Return (↩)** opens `ReturnModal` (`apps/web/src/components/ReturnModal.tsx`), which fetches
  `GET /v1/sales/:id` and lists every line that still has something returnable (`quantity -
  returnedQuantity > 0`) with an editable "Return qty" input capped at that line's remaining
  quantity, plus a strip-equivalent hint (`qty / unitsPerPack`) when the product has strip
  pricing. Submitting posts to `POST /v1/sales/:id/returns` and shows the computed amount as
  **"Refund due: ₹X"** — this app has no payment gateway, so a return only records the refund
  owed and reverses stock; it never moves money itself. The quantities/remaining shown are a UX
  convenience only — the server always re-validates from a fresh, row-locked read (see
  `buildReturnCommit`/`returnSaleAtomic` in `sales.repository.ts`). A return that completes every
  line on the bill flips its status to `CANCELLED` ("Returned" in the Status column); a partial
  one leaves it `COMPLETED` with the remaining quantity updated.
- **Void (⊘)** shows a `confirm()` dialog naming the bill's invoice number and total, then an
  optional reason prompt, before posting to `POST /v1/sales/:id/void`. Void is refused with
  `409 CONFLICT` ("Sale already has a return and cannot be voided") once any return exists on the
  sale — the error message is surfaced verbatim rather than a generic failure, since the backend
  is the single source of truth for this (the row-list doesn't pre-fetch each sale's return state
  to avoid an extra query per row).

`SaleDetailModal` also shows each line's already-returned quantity (a "—" when never returned)
and a "Partially returned" note next to the status line when `hasReturns` is true on a still-
`COMPLETED` bill.

## Add-on bills

An add-on bill row shows "Add-on to INV-…" under its invoice number (`parentInvoiceNumber`). The bill detail modal (`SaleDetailModal`, shared with Dashboard Recent Sales, Customers → History and POS Find invoice) shows the parent link or the list of add-on bills, and a **+ Add items** button when `addOnEligible` (server-computed: `COMPLETED` and created today, shop-local) and the user holds `sales.create`. Clicking it dispatches `pos:start-add-on` (`lib/add-on-bill.ts`); `App.tsx` switches to POS Checkout. Nothing on this screen edits the original bill. See `docs/domain/sale-add-on-bill.md`.

## Reorder (repeat purchase)

- **Entry points:** a **↻ Reorder** button in the screen header (search first), and **↻ Reorder** in `SaleDetailModal` (opens straight on that bill). Both are shown only with `sales.create`; the server gate is the same (`GET /v1/sales/:id/reorder-preview`, `POST /v1/sales`).
- **Search** (`ReorderModal.tsx`): debounced `GET /v1/sales?q=` (≥ 2 characters, 20 rows) matching invoice number, patient name or patient phone → **Select** a bill.
- **Preview:** `GET /v1/sales/:id/reorder-preview`. One row per product with last-time quantity (and how much was returned), today's price (strip price `/N` for strip products), sellable stock, an editable quantity in base units (tablets) and an include box. `INACTIVE`/`OUT_OF_STOCK` rows are disabled; `PARTIAL_STOCK` defaults to the available quantity.
- **Load into POS** dispatches `pos:start-reorder` (`lib/reorder.ts`); `App.tsx` switches to POS Checkout, and the bill-detail modal (if any) closes. Nothing is written until Charge. See `docs/screens/pos-checkout.md` § Reorder mode and `docs/domain/sale-reorder.md`.
- The Search box placeholder now mentions phone, since `q` matches `patient_phone`.
- Known gaps: the printed bill does not mention the source bill (audit row only, by decision); the Sales list does not mark reorder bills.

## Known gaps

- **A reprinted VOID/CANCELLED bill carries no "cancelled" marking** on the receipt or PDF.
- **No customer column or customer filter in this screen.** Sales are linked to customers
  (`sales.customer_id`, written by POS Checkout), but the list only shows `patient_name`; the
  per-customer view lives on the Customers screen. Bills from before linking have neither.
- **No totals row.** The screen lists bills but does not sum the filtered set; day/period takings
  still come from `/v1/reports/*` on the Dashboard.
- **No CSV/export.**
- **Date filtering is a string comparison** on an ISO `created_at`, so it follows UTC, not the
  shop's local day. For a shop billing near midnight IST the boundary day can be off by one —
  TBD, needs confirmation against how `created_at` is written (`new Date().toISOString()`).
