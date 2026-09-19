# POS Checkout

The counter screen: scan or search a product, build a cart, take cash, print the invoice.

**Source:** [PosPage.tsx](../../apps/web/src/pages/PosPage.tsx),
cart logic in [cart.ts](../../apps/web/src/lib/cart.ts) (unit-tested in
[cart.test.ts](../../apps/web/src/lib/cart.test.ts))

## Entry and exit

- `AppView = 'pos'`. Sidebar entry **POS Checkout**, shown to **every** signed-in user — the nav
  button is not permission-gated ([AppShell.tsx:160](../../apps/web/src/components/AppShell.tsx:160)).
- Landing screen after login for users without `reports.view`.
- Never navigates away on its own; a completed sale stays on this screen.

## Permissions

- `sales.create` — required by both API calls this screen makes:
  `authorize('sales.create')` on `/v1/products/search`
  ([catalog.routes.ts:95](../../apps/local-server/src/routes/catalog.routes.ts:95)) and on
  `POST /v1/sales` ([sales.routes.ts:76](../../apps/local-server/src/routes/sales.routes.ts:76)).
- `sales.view` — required by the receipt routes, `GET /v1/sales/:id/invoice.pdf`,
  `GET /v1/sales/:id/invoice.html` and `GET /v1/sales/:id/receipt.html`
  ([sales.routes.ts](../../apps/local-server/src/routes/sales.routes.ts)), used by **Print** and
  **Download PDF**.

Because the nav entry is ungated, a user with neither permission can open this screen and will
only discover the problem when search or checkout returns a permission error.

## Data flow

| Action | Call |
| --- | --- |
| Type ≥2 chars | `GET /v1/products/search?q=&limit=10` — debounced 250 ms; server answers with a prefix match, falling back to a substring match only when the prefix pass is empty, and reports which in `meta.matchMode` |
| Submit / scan (keyboard-wedge or camera) | `GET /v1/products/search?barcode=` — matches either `product_barcodes` or `product_qrcodes` |
| Charge, when a customer name + phone were entered | `GET /v1/customers?q=<phone>&limit=5` then, if no exact phone match, `POST /v1/customers` (name + phone only) |
| Charge | `POST /v1/sales` |
| Print | `GET /v1/sales/:id/invoice.html` — the A4 invoice, same layout as the PDF (blob → text → hidden iframe `srcdoc` → `print()`) |
| Download PDF | `GET /v1/sales/:id/invoice.pdf?download=1` (blob → `<a download>` → object URL revoked) |

The customer quick-add runs before `POST /v1/sales` and is not linked to the sale row — see Business
rules below and `docs/screens/customers.md`.

Both A4 documents share one set of print conventions — bare amounts in the item table, `₹` only on
standalone totals, an embedded Roboto face so `₹` renders in the PDF at all, each Batch/Exp/Pack line
bound to its priced row, and a bill-number + `Page X of Y` footer per sheet. **Chromium ignores the
HTML's `@page` margin boxes**, so pages printed through the Print button are numbered only when the
operator ticks "Headers and footers" in Chrome's print dialog; the PDF download always is. Full
description in [API.md](../API.md#sales--returns).

Checkout payload:

```
{ clientTransactionId: crypto.randomUUID(),
  items: [{ productId, quantity }],
  payments: [{ method: 'CASH', amountPaise: <cart total> }],
  doctorName?: <trimmed, omitted when blank> }
```

`clientTransactionId` is the idempotency key — a fresh UUID per checkout attempt.

## UI structure

**Layout** — a two-column CSS grid (`.pos-grid`: `1fr | 360px`, viewport-height, collapses to one
column under 1100px). Left: search bar + cart table. Right: checkout panel. The cart table scrolls
internally, so the checkout panel and Charge button never leave the screen.

**Search bar** (`.pos-searchbar`)
- Autofocused input, doubling as barcode scanner target and type-ahead search box. Enter adds; the
  submit button is visually hidden (`.pos-add-hidden`), kept only for assistive tech.
- **"Camera" button** opens `CameraScannerModal`
  ([CameraScannerModal.tsx](../../apps/web/src/components/CameraScannerModal.tsx)), a
  conditionally-mounted modal that decodes barcodes/QR codes from the device camera via
  `@zxing/browser`'s `BrowserMultiFormatReader` (no format restriction — 1D barcodes, QR,
  DataMatrix, etc. are all tried). A decoded value is handed to the same `handleScannedCode()`
  lookup used by the keyboard-wedge path, so behaviour (including the not-found message) is
  identical between the two input methods. The modal stops the camera track on close, on a
  successful scan, and on unmount, so the camera is never left running in the background.
- Suggestion dropdown (max 10) showing name + selling price.
- **Parked (n)** opens the parked-bills list.
- Status line (green) and error line (red) sit under the bar.

**Cart table** (`.cart-table`) — header with live item count and **Clear**; columns
`# | Medicine (batch/expiry) | Qty stepper | MRP | Rate | Amount | ✕`. Per-line CGST/SGST are no
longer columns — they are in each row's `title` tooltip and totalled in the Bill summary. ✕ removes
the line (`updateQuantity(…, 0)`). Empty cart shows an empty state.

**Checkout panel** (`.pos-checkout`) — Customer name, phone and prescribing doctor inputs (all
optional; same both-or-neither name/phone rule) → **Bill summary** (Taxable value, CGST, SGST, Total —
GST is split out of the GST-inclusive total, never added on top) → Cash / UPI / Card selector →
Cash Received + quick buttons `₹100 ₹200 ₹500 ₹1000 Exact` (set the received amount) + Change Due
(cash only) → `Charge ₹X (<method>)` (visually dominant) and **Park Bill**.

**Keyboard shortcuts** (window `keydown`, ignored while any modal — payment, parked list, guard,
camera — is open, and with Ctrl/Alt/Meta held): `F1` focus search, `F2` new sale (same Clear guard),
`F5` park bill, `F6` focus Cash Received (switches to Cash if needed), `F9` Charge (same enabled
conditions as the button). Hint bar under the cart. There is no `Esc` binding.

**Payment received popup** — a blocking modal (`role="dialog" aria-modal="true"`) that opens
immediately when `createSale` succeeds, before the cart is even visible again. Shows the invoice
number and the amount charged, with **Print**, **Download PDF**, and **Close**. Print/Download call
the same `handlePrintReceipt`/`handleDownloadPdf` as the toolbar below and are disabled (reading
"Preparing…") while a request is in flight. **Close is the only way to dismiss it** — the backdrop
has no click handler and there is no `Esc` binding — so the salesperson can't accidentally skip past
a completed sale without seeing the invoice number. Closing refocuses the barcode input; the cart
and customer/doctor fields were already reset by `handleCheckout`, so the screen is immediately
ready for the next bill.

**Toolbar** — appears after the first sale, but only once the popup above has been closed
(`lastInvoice && !paymentModalOpen`): `Last: <invoice#>` pill + a receipt-action row with **Print**
and **Download PDF**, for re-printing that same bill later. Both buttons are disabled (and the
pressed one reads "Preparing…") while either request is in flight.

## Business rules and behaviour

- **Search vs scan are different endpoints.** Typing hits `q=`; pressing Enter (or a scanner's
  trailing Return) hits `barcode=` and silently takes `products[0]`. If a suggestion is
  highlighted with the arrow keys, Enter picks that instead of firing a barcode lookup
  ([PosPage.tsx:88](../../apps/web/src/pages/PosPage.tsx:88)).
- **Camera scans and keyboard-wedge scans share one lookup function.** `handleScannedCode()`
  (extracted from the non-suggestion branch of `handleBarcodeSubmit`) is called both on Enter in
  the scan box and from `CameraScannerModal`'s `onScan` callback, so there is exactly one code path
  that calls `searchByBarcode` and `tryAddProduct` — no separate camera-only lookup logic to drift
  out of sync.
- **`barcode=` resolves against both code tables.** `searchProducts()`
  ([catalog.repository.ts:262](../../apps/local-server/src/infrastructure/database/repositories/catalog.repository.ts:262))
  checks `product_barcodes` OR `product_qrcodes` for the given value, shop-scoped — added so a
  camera scan of a product's printed QR label (`product_qrcodes`, previously only used for
  purchase-invoice matching) resolves the same way a printed barcode does.
- **Name search (`q=`) is two-pass: prefix first, substring only as a fallback.**
  `CatalogService.searchProducts()`
  ([catalog.service.ts](../../packages/domain-core/src/catalog/catalog.service.ts)) asks the
  repository for `LIKE '<query>%'`; **only if that returns zero rows** does it re-ask for
  `LIKE '%<query>%'`. A prefix hit is returned untouched and the second query never runs, so
  short queries still can't be swamped by unrelated substring matches — but typing `ba` for
  "Amlodipine Besylate 5 mg **Tab**s" now returns suggestions instead of an empty dropdown
  (the original prefix-only behaviour forced the cashier to guess the first word of a long
  vendor-formatted name). Matching is case-insensitive via the table's default `utf8mb4`
  collation, and both passes carry the same `shop_id = ?`, `is_active = 1`, `ORDER BY name`
  and `LIMIT`.
  - The pass that produced the rows comes back as `meta.matchMode`
    (`'PREFIX' | 'CONTAINS' | 'BARCODE'`) on the API envelope — never inside `data`, so
    callers that only read the product array are unaffected.
  - `buildNameLikePattern()`
    ([catalog.repository.ts](../../apps/local-server/src/infrastructure/database/repositories/catalog.repository.ts))
    escapes `%`, `_` and `\` before building the pattern (paired with `ESCAPE '\'` in the SQL),
    so a typed `%` searches for a literal percent sign instead of matching the whole catalogue.
  - `LIKE '%term%'` cannot use a prefix index; it is an acceptable cost here only because it
    runs after a zero-row prefix pass and carries the same `LIMIT`. A catalogue in the tens of
    thousands wants `FULLTEXT`, not a wider `LIKE`.
  - Barcode lookups (`barcode=`) are an identity lookup — exact-match, and they take neither
    name pass.
- **The dropdown labels loose matches.** When `matchMode === 'CONTAINS'` *and* there is at
  least one result, a non-interactive `.suggestion-hint` row reading "No exact match — did you
  mean…" is rendered above the suggestions. A zero-row fallback shows an empty dropdown with
  no hint. The hint is `aria-hidden` and is not part of `suggestions`, so arrow-key navigation
  and `activeSuggestionIndex` are unaffected by it.
- **Stale-response guard:** each search increments `searchRequestId`; a resolved response whose id
  no longer matches is dropped, so slow responses cannot overwrite newer results.
- **Selecting a suggestion always closes the dropdown and clears the search box**, regardless of
  outcome. `selectProduct()` ([PosPage.tsx:123](../../apps/web/src/pages/PosPage.tsx:123)) resets
  `barcode`/`suggestions`/`showSuggestions`/`activeSuggestionIndex` *before* attempting the add, so
  a rejected add (out of stock, or already at the cart's sellable-quantity limit) still leaves a
  clean, closed search box with only the error message on screen. Previously the "already in the
  cart" rejection path left the dropdown open with the stale query still typed in, because only the
  success and out-of-stock branches reset that state.
- **Lines are keyed by `productId`.** Adding the same product again increments quantity rather than
  creating a second line ([cart.ts:34](../../apps/web/src/lib/cart.ts:34)) — so one cart line can
  never span two batches, and the batch/expiry shown is whichever the first lookup returned.
- **Decrementing to 0 removes the line** ([cart.ts:59](../../apps/web/src/lib/cart.ts:59)).
- **Prices are GST-inclusive.** `lineTotal = unitPrice × qty`, and `lineGst()` *splits* CGST/SGST
  out of that total via `splitGst` — tax is not added on top. Cart total is the plain sum of line
  totals.
- **MRP column** falls back to the unit price when the product has no MRP
  ([cart.ts:80](../../apps/web/src/lib/cart.ts:80)).
- **Payment method selector (Cash / UPI / Card).** A segmented control above the Charge button
  (`paymentMethod` state, default `CASH` on page load). The selection persists after both a
  successful and a failed checkout; it is only disabled while a charge is processing. `payments` is
  a single entry for the exact total with the chosen method. Known gap: **no split payment** (the
  `payments` table already holds one row per payment, so that would be UI-only work later).
- **Cash Received / Change Due** appear only when the method is `CASH`.
  `parseRupeesToPaise()`/`cashStatus()` ([checkout.ts](../../apps/web/src/lib/checkout.ts)) do the
  work in **integer paise** — the typed rupee string is matched against `^\d{1,7}(\.\d{1,2})?$` and
  split on the decimal point, never `parseFloat`, so `640.50` cannot land as `64049`. Anything
  malformed (`1e3`, `-5`, `1.234`, `1,000`) parses to `null`, not a guess.
  - `received > total` → `Change Due ₹X`; `received === total` → `Change Due ₹0`; both allow Charge.
  - `received < total` → `Short by ₹X` and **Charge is disabled**.
  - Empty or invalid → Charge disabled.
  - `handleCheckout()` **re-checks the same rule** before calling the API rather than trusting the
    disabled button, so no keyboard or future UI path can bill a short-paid customer.
  - Switching method clears the entered cash (a tendered amount belongs to one transaction). A
    *failed* checkout keeps both the method and the amount so the cashier can retry without
    re-typing.
- **Tendered cash and change are cashier-facing only.** The sale request is unchanged —
  `payments: [{ method, amountPaise: totalPaise }]`. Nothing about the tender is persisted; the
  backend has no column for it and none was added.
- **Park / Resume Bill.** **Park Bill** (enabled when the cart has lines and no charge is running)
  snapshots cart lines, payment method, doctor and customer name/phone into `parkedBills`, then
  resets the active bill and returns focus to the scan box. **Parking calls no API: no sale is
  created, no invoice number is taken, and stock is untouched — inventory still moves only on a
  successful Charge.** There is deliberately no stock reservation.
  - **Parked Bills (n)** opens a modal listing each bill as `Parked #101 · 3 items · ₹640 · 10:42 PM
    · CASH`, plus customer name/phone when present, with **Resume** and **Delete** (delete confirms
    first, and removes only that bill).
  - `number` is a **display identifier only** — a per-user counter starting at 101, not globally
    unique and reusable after a delete. Identity is the UUID `id`.
  - Resume restores lines, method, doctor and customer fields, clears any entered cash, and removes
    the bill from the list. Multiple bills can be parked; resuming one leaves the others alone.
  - **An active cart is never silently overwritten.** Resuming while the cart has items prompts
    `Park & Resume`/`Cancel`; **Clear** with items prompts `Park Bill`/`Discard`/`Cancel`. Pressing
    **Park Bill** directly asks nothing — the cashier already said what they want.
  - Park & Resume parks the active bill and restores the chosen one from **one** computed list and
    saves once, so neither write can be lost to a stale React closure.
- **Parked bills live in `sessionStorage`** under `pos.parkedBills.<userId>`
  ([parked-bills.ts](../../apps/web/src/lib/parked-bills.ts)), matching the existing session model
  (`lib/session.ts`). They **survive a page refresh and switching away from the POS screen** (which
  otherwise destroys the cart, since `PosPage` only mounts while `view === 'pos'`). They are
  **per user, per browser tab**: not visible from another terminal or browser, and gone when the tab
  or session closes. Every storage read/write is wrapped in `try/catch` and each record is shape-
  validated, so corrupt or foreign JSON yields an empty list instead of breaking the counter. Making
  parked bills durable across terminals would need a server table and API — a separate,
  contract-first task, deliberately not done here.
- **Stale stock on resume.** A parked bill restores exactly as it was; quantities are never silently
  adjusted and nothing is reserved. If the stock sold out meanwhile, Charge fails with the existing
  descriptive stock error and no sale is created.
- **Park and Resume can never create a duplicate sale.** They only repopulate screen state; the sole
  path to a sale is Charge → `handleCheckout`, which keeps the `checkoutInFlight` and `pendingSale`
  guards. Both handlers clear `pendingSale` so a resumed bill starts a fresh idempotency key.
- **Charge stays on screen.** The grid is viewport-height and the cart table scrolls inside
  `.pos-cart-scroll`, so the checkout panel (Total, method selector, Charge) is never pushed off
  screen by a long bill.
- **Double-submit guard.** `checkoutInFlight` (ref) ignores a second Charge while one is running.
  `pendingSale` keeps the `clientTransactionId` for an identical bill (same items, method, total,
  doctor), so a retry after a failure or timeout is replayed by the server's idempotency guard
  instead of creating a second sale. Any change to the bill yields a new id.
- On success the cart, doctor field, and customer name/phone fields are cleared, the invoice number
  is remembered, and focus returns to the scan box — ready for the next customer.
- **Customer quick-add is name + phone only**, and only fires when *both* are filled — filling just
  one blocks checkout with "Enter both customer name and phone, or leave both blank"
  ([PosPage.tsx](../../apps/web/src/pages/PosPage.tsx)). It searches `GET /v1/customers?q=<phone>`
  first so repeat customers are recognized by an exact phone match rather than re-created; a `409
  CONFLICT` from `POST /v1/customers` (a concurrent create for the same phone) is treated as success,
  not an error. Gender and every other field are left `NULL` and can only be filled in later from
  the Customers screen ([customers.md](./customers.md)).
- **The new customer is not linked to the sale.** `sales.customer_id` and
  `createSaleSchema.customerId` exist but this screen never sends `customerId`, and `SalesService`
  still ignores it — see Known gaps.

## Edge cases

- **No token → renders `null`** (a blank main area). The early return also sits *above* the
  `useEffect` that drives search, which violates the rules of hooks; it only survives because
  `App` never mounts this screen without a session.
- Unknown barcode → `"No product found for barcode X"`, cart untouched.
- `"<name>" has no more stock available to add.` fires only when the cart **already** holds every
  sellable unit — `tryAddProduct()` checks `canAddUnit(cart, …)` against current state *before*
  calling `setCart`. It previously set a flag inside the `setCart` updater and read it back
  synchronously, which React never ran in time, so the error also showed on a successful add.
- **Out of stock → rejected at scan time, not at Charge.** `tryAddProduct` checks
  `sellableQuantity(product.availableQuantity)` before touching the cart: `0` gives
  `"X" has no stock available.`, and asking for more than is left (e.g. already at the stock cap in
  the cart) gives `"X" has no more stock available to add.` (the `+` stepper is disabled at the same
  bound via `canAddUnit`). Neither message shows the exact `availableQuantity` number — the operator
  only sees whether the item can be added, not how many units are left. This works because
  `availableQuantity` is `min(batch sum, ledger balance)` server-side — see BUSINESS_RULES.md §
  FEFO. Before that, a pharmacy product whose batches carried stock the ledger had never recorded
  added to the cart normally and killed the whole bill at Charge with a generic "Insufficient stock
  for this operation".
- **Pressing Enter in the scan box now calls `handleBarcodeSubmit` exactly once.**
  `handleBarcodeKeyDown`'s `Enter` branch calls `event.preventDefault()` before invoking it — without
  that, the keydown handler ran `handleBarcodeSubmit` manually *and* the browser's native form submit
  (bound to the same handler) fired right after, so a single Enter press could add a product and then
  immediately re-run the same add attempt against the now-updated cart. When the item's
  `availableQuantity` was exactly 1, that phantom second attempt hit the stock cap and showed
  `"X" has no more stock available to add.` on the very first add, even though the cart correctly
  ended up with just one unit and the operator never tried to add it twice.
- A sale that still fails the server's stock re-check now names the product and the numbers, e.g.
  `Insufficient stock for "Dolo 650": 3 requested, 1 available.` The cart is kept, so the operator
  can fix the offending line rather than rebuild the bill.
- Empty cart → Charge button disabled; `handleCheckout` also returns early.
- Checkout in flight → button shows "Processing…" and is disabled, so the idempotency key cannot be
  double-submitted from the UI.
- A failed checkout **keeps the cart intact** so the sale can be retried — but the retry generates
  a *new* `clientTransactionId`, so a request that actually succeeded server-side while failing in
  transit would be duplicated on retry.
- **Receipt actions only ever act on the most recent sale** (`lastSaleId`); there is no way to
  reprint an earlier invoice from this screen, and the Sales screen is still a stub.
- **Print** renders the 80mm HTML receipt, not the A4 PDF — the two layouts carry the same figures
  but differ in shape (the HTML receipt drops the per-line CGST/SGST columns and the Authorized
  Signatory block). Fetching it needs a Bearer token, so it is fetched and injected as `srcdoc`
  rather than pointed at with an iframe `src`.
- The print frame is created once and reused; the browser's print dialog is fired from the parent
  after `onload`, so a very slow render could in principle print an empty frame.
- **Download PDF** names the file from `lastInvoice`, falling back to the sale id if the invoice
  number is somehow missing.
- Neither button is reachable before the first sale of the session — the whole toolbar is hidden.
- **Camera scanning needs a secure context.** `CameraScannerModal` checks
  `window.isSecureContext`/`navigator.mediaDevices` before requesting the camera; on a plain
  `http://<lan-ip>` origin (not `https://` or `localhost`) it shows a message pointing back to the
  keyboard-wedge input instead of a raw `getUserMedia` failure. Permission-denied and no-camera
  errors get their own distinct messages, each with a "Try again" control.

## Known gaps

- No payment method selection, split tender, tendered-amount/change calculation, or discount entry.
- No customer *selection* (search-and-pick an existing customer) or patient fields, despite the
  schema supporting patient fields; only `doctorName` and the name+phone quick-add are captured, and
  the quick-added customer is never attached to the sale (`customerId` is not sent).
- No batch picker — the cart cannot sell two batches of one product in a single line.
- Stock is gated at scan time from `availableQuantity` only. The server re-checks at Charge, so a
  quantity sold on another terminal between the scan and the Charge is still only caught by the API
  — the cart holds a snapshot, it does not subscribe to stock.
- No held/parked sales, no returns or voids from this screen (`/v1/sales/:id/returns` and
  `/void` exist on the API but have no UI).
- Suggestions list has no keyboard-accessible role/aria markup beyond the plain `<ul>`/`<button>`.
- No direct thermal/USB printing (raw ESC/POS): printing always goes through the browser's print
  dialog. Deliberately out of scope for now — deferred rather than attempted.
- No auto-print-after-sale option; printing is always an explicit click.
- The HTML receipt's footer text ("Thank You! Visit Again.") is hard-coded, not a shop setting.
