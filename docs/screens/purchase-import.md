# Purchases → Purchase

Upload a supplier PDF invoice. Step 1 of a two-step flow; it parses the file and hands off to
[Review import](purchase-import-review.md).

**Source:** [PurchaseImportPage.tsx](../../apps/web/src/pages/purchases/PurchaseImportPage.tsx)

## Entry and exit

- `AppView = 'purchases'` (unchanged internally). Nav label **Purchase**, shown only with
  `purchases.create` ([AppShell.tsx:162](../../apps/web/src/components/AppShell.tsx:162)). The
  screen was previously labelled "Import invoice" — the label changed, the `AppView` value,
  permission, and routes did not.
- On a successful upload, `onReviewPending(file, view)` keeps the file and parsed view in `App`
  and switches to `purchase-review`. Sidebar navigation away from that screen drops both.
  Opening a history row calls `onOpenSaved(id)` instead, for an invoice already in the database.
- The sidebar keeps **Purchase** highlighted while the review screen is open
  ([AppShell.tsx:132](../../apps/web/src/components/AppShell.tsx:132)).

## Permissions

`purchases.create`, enforced by `authorize('purchases.create')` on every
`/v1/purchases/import/*` route
([purchases.routes.ts:46](../../apps/local-server/src/routes/purchases.routes.ts:46)).

## Data flow

`POST /v1/purchases/import/upload` (multipart, field `file`) → `uploadPurchaseInvoice()`
([pos-api.ts](../../apps/web/src/api/pos-api.ts)).

Returns a `PurchaseInvoiceView` (`invoice`, `items`, `matchSummary`). The page keeps that view
and the original `File` in memory and opens Review import. Nothing is written to the database
or to `PURCHASE_INVOICE_DIR`.

`GET /v1/purchases/import?page=&pageSize=` → `listPurchaseInvoices()`
([pos-api.ts](../../apps/web/src/api/pos-api.ts)) loads the "Recent imports" history table below
the dropzone, 10 rows per page. Refetched on mount and again after every upload attempt. A new
upload does not appear here until Confirm import. Clicking a row opens that stored invoice.

## UI structure

Four sections, in order:

- **Stat tiles** (`.stat-grid`/`.stat-card`, same convention as Dashboard/Sales) — **Purchases**
  (count) and **Total Purchases** (sum of `grandTotalPaise`, via `formatPaise()`). Both are scoped
  to the currently loaded history page filtered by the toolbar below, **not** a global total —
  there is no summary API for this screen. A "Payable" tile (paid/due) does **not** exist: there is
  no payment-tracking concept anywhere in the purchase-invoice backend today —
  `TBD — needs confirmation` if that is ever built.
- **Filter toolbar** (`.panel.purchases-toolbar` + `.filter-row`, same convention as Sales) —
  Search (matches `billNo`/`supplierName` substring), From/To (date range on `billDate`), Status
  (`REVIEW`/`CONFIRMED`/`FAILED`), and a Clear filters button when any filter is active. **These
  filters run client-side over the currently loaded page only** — `listPurchaseInvoices()` has no
  filter query params, and adding server-side filtering was out of scope for this pass.
- **Upload button** — the big dropzone was replaced by a compact button, labelled **"Scan purchase
  invoice (PDF)"** (with an inline upload-arrow SVG icon, at the top right of the page header; hidden
  `<input type="file" accept=".pdf">` behind it). Tooltip: "PDF only, up to 10 MB. Scanned photos
  can't be read." — this app reads text PDFs only, no camera/photo OCR, and the button's own wording
  deliberately doesn't claim "photo" support (checked against a real competitor app that does
  support photo scanning, to avoid implying a capability this app doesn't have). Dropping a PDF
  anywhere on the page also works. While uploading the button reads "Reading invoice…" and is
  disabled. Errors render as a red line under the header. Subtitle: "Import a supplier invoice PDF,
  review it, then confirm. Nothing is saved until you confirm."
- **Recent imports** — a paginated table (bill no, bill date, supplier, file name, item count,
  grand total, status, imported-on date), 10 rows per page with Previous/Next controls, filtered by
  the toolbar above. Status renders as a `.badge` (`badge-success` Confirmed, `badge-warning` In
  review, `badge-danger` Failed) instead of plain text; a `FAILED` row's `failedReason` still shows
  as a title tooltip. The table carries `table-card-mobile` for the existing stacked-card mobile
  layout. Clicking any row (any status) calls `onOpenSaved(invoice.id)` and opens
  [Review import](purchase-import-review.md) for that stored invoice — the review screen already renders
  `CONFIRMED` invoices read-only, so this doubles as a way to look back at a past import. There are
  no per-row action buttons (edit/print/etc.) — the row click is the only action, since this screen
  has no edit/print/delete operations on a saved import.

## Business rules and behaviour

- **Nothing is stored here.** Upload only parses the PDF. Invoice rows, the PDF file, products,
  batches, and stock are written together when Review import's Confirm import succeeds. Leaving
  that screen without confirming discards the parsed bill.
- **PDF only** — client-side check on MIME type *or* `.pdf` extension; anything else gives
  *"Choose a PDF invoice"* without a request.
- **Text PDFs only.** Scanned/image PDFs have no text layer to parse; there is no OCR fallback.
- The 10MB cap in the copy is the server's limit — `TBD — needs confirmation` that it is enforced
  client-side (it is not checked in this component).
- The file input is cleared after each pick (`event.target.value = ''`) so re-selecting the same
  file fires again.

## Edge cases

- **No token → `upload` returns early and the spinner never appears** — the click looks like it did
  nothing.
- Parse failure server-side surfaces as the API's error message; the user stays on this screen and
  can retry. A failed parse does not insert a `FAILED` invoice.
- Uploading a bill number that is already stored returns `409` with the earlier import date.
  There is no client-side duplicate check before the request.

## Known gaps

- No supplier selection, no manual/keyed entry path — PDF or nothing. (A manual entry grid is
  under separate consideration — not part of this redesign pass.)
- Single-file only; no batch upload.
- No progress indicator for large files beyond the static "Reading invoice…" text.
- The history table's Search/From/To/Status filters run client-side over the loaded page only —
  they do not query the server, so a filter can't reach rows on other pages. True server-side
  search/filtering is `TBD — needs confirmation` if ever prioritized.
- No Paid/Due/Payable tracking — the backend has no partial-payment concept for purchase invoices.
- No per-row actions (edit/print/delete) — only the row click-through to Review import.
- Older `FAILED` rows from before confirm-only imports can still appear in history. There is no
  delete action. A new upload of a bill that is not already stored parses again and stores nothing
  until Confirm import.
