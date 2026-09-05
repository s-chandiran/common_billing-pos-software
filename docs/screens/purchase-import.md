# Purchases → Import invoice

Upload a supplier PDF invoice. Step 1 of a two-step flow; it parses the file and hands off to
[Review import](purchase-import-review.md).

**Source:** [PurchaseImportPage.tsx](../../apps/web/src/pages/purchases/PurchaseImportPage.tsx)

## Entry and exit

- `AppView = 'purchases'`. Sidebar section **Purchases** → **Import invoice**, shown only with
  `purchases.create` ([AppShell.tsx:162](../../apps/web/src/components/AppShell.tsx:162)).
- On a successful upload, `onImported(result.importId)` stores the id in `App` and switches to
  `purchase-review` ([App.tsx:85](../../apps/web/src/App.tsx:85)).
- The sidebar keeps **Import invoice** highlighted while the review screen is open
  ([AppShell.tsx:132](../../apps/web/src/components/AppShell.tsx:132)).

## Permissions

`purchases.create`, enforced by `authorize('purchases.create')` on every
`/v1/purchases/import/*` route
([purchases.routes.ts:46](../../apps/local-server/src/routes/purchases.routes.ts:46)).

## Data flow

`POST /v1/purchases/import/upload` (multipart, field `file`) → `uploadPurchaseInvoice()`
([pos-api.ts:367](../../apps/web/src/api/pos-api.ts:367)).

Returns `PurchaseImportUploadResult`: `importId`, `billNo`, `billDate`, `supplierName`,
`itemCount`, `validationWarnings[]`, `matchSummary`. **This screen uses only `importId`** — the
rest is re-fetched by the review screen.

`GET /v1/purchases/import?page=&pageSize=` → `listPurchaseInvoices()`
([pos-api.ts](../../apps/web/src/api/pos-api.ts)) loads the "Recent imports" history table below
the dropzone, 10 rows per page. Refetched on mount and again after every upload attempt (success or
failure) so a newly created draft appears immediately.

## UI structure

Two panels:

- **Upload dropzone** — drag-and-drop or click to choose. Copy states *"Upload a Credence Pharma
  PDF. Stock is not changed until you review and confirm."* and *"Maximum 10MB. Text PDFs only —
  scanned images cannot be parsed."* While uploading it reads "Reading invoice…". Errors render as
  a red line below.
- **Recent imports** — a paginated table (bill no, bill date, supplier, file name, item count,
  grand total, status, imported-on date), 10 rows per page with Previous/Next controls. Status
  reads "In review" / "Confirmed" / "Failed"; a `FAILED` row's `failedReason` shows as a title
  tooltip. Clicking any row (any status) calls `onImported(invoice.id)` and opens
  [Review import](purchase-import-review.md) for that invoice — the review screen already renders
  `CONFIRMED` invoices read-only, so this doubles as a way to look back at a past import.

## Business rules and behaviour

- **Nothing is committed here.** The upload creates a draft invoice in `REVIEW` status; products,
  batches and stock are untouched until Confirm on the next screen.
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
  can retry.
- Nothing prevents uploading the same invoice twice — duplicate detection is
  `TBD — needs confirmation` (no client-side guard exists).

## Known gaps

- No supplier selection, no manual/keyed entry path — PDF or nothing.
- Single-file only; no batch upload.
- No progress indicator for large files beyond the static "Reading invoice…" text.
- The history table has no filter/search (by bill no, supplier, status, or date) — pagination only.
- A `FAILED` invoice's draft row and PDF are kept, but there is no delete/retry action from this
  screen; re-uploading the same file attempts a fresh parse (and will still hit the duplicate
  `(supplier_name, bill_no)` conflict if the bill parsed a `billNo` the first time).
