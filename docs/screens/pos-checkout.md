# POS Checkout

The counter screen: scan or search a product, build a cart, take cash, print the invoice.

**Source:** [PosPage.tsx](../../apps/web/src/pages/PosPage.tsx),
cart logic in [cart.ts](../../apps/web/src/lib/cart.ts) (unit-tested in
[cart.test.ts](../../apps/web/src/lib/cart.test.ts))

## Entry and exit

- `AppView = 'pos'`. Nav entry **POS Checkout** (top bar and mobile menu), shown only to users with
  `sales.create` (`canSell` in `AppShell.tsx`). `App.tsx` also refuses to render `pos`/`shift` without
  it, and the Dashboard's "+ New Sale" action is hidden. An `INVENTORY_MANAGER` account therefore never
  sees POS; a `CASHIER` does.
- Landing screen after login for users without `reports.view` **who hold `sales.create`**; others land
  on Purchase, Inventory, Sales, Customers or Settings (first they have permission for —
  `defaultView()` in `App.tsx`).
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

- **A registered POS terminal**: `POST /v1/sales` also requires the `X-Terminal-Key` header
  (`requireRegisteredTerminal`); `createSale()` sends the key from `localStorage['pos.terminalKey']`.
  If the server answers `403 TERMINAL_NOT_REGISTERED`, `PosPage` shows
  [TerminalSetupPanel](../../apps/web/src/components/TerminalSetupPanel.tsx): an admin can take a
  free slot ("Set up this computer as POS"); anyone can enter a pairing code from Shop Settings,
  POS Terminals. The cart is kept and the operator presses Charge again. See `BUSINESS_RULES.md`
  Multi-tenancy and licensing.

The nav entry is gated on `sales.create`, so a user without it cannot open this screen. A user with
`sales.create` but not `sales.view` can still reach it and will only discover the missing receipt
permission when Print / Download PDF returns an error.

## Data flow

| Action | Call |
| --- | --- |
| Type ≥2 chars | `GET /v1/products/search?q=&limit=10` — debounced 250 ms; server answers with a prefix match, falling back to a substring match only when the prefix pass is empty, and reports which in `meta.matchMode` |
| Submit / scan (keyboard-wedge or camera) | `GET /v1/products/search?barcode=` — a batch shelf sticker (`label_barcode`) pins that batch; otherwise `product_barcodes` or `product_qrcodes`, and earliest-expiry still applies |
| Charge, when a customer name + phone were entered | `GET /v1/customers?q=<normalized phone>&limit=5` then, if no exact phone match, `POST /v1/customers` (name, phone, and age/address when typed). An existing phone is `PATCH`ed with the non-blank age and address only |
| Charge | `POST /v1/sales` — with `customerId`, `patientName`, `patientPhone` when a customer was entered, and `patientAge` / `patientAddress` whenever those boxes were filled |
| Print | `GET /v1/sales/:id/invoice.html` — the A4 invoice, same layout as the PDF (blob → text → hidden iframe `srcdoc` → `print()`) |
| Download PDF | `GET /v1/sales/:id/invoice.pdf?download=1` (blob → `<a download>` → object URL revoked) |

The customer quick-add runs before `POST /v1/sales` and resolves to a customer id, which the sale
carries as `customerId` — that link is what the Customers screen's **History** reads. See Business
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
  items: [{ productId, quantity, unitPricePaise?, discountPaise? }],
  payments: [{ method: 'CASH', amountPaise: <cart total after all discounts> }],
  doctorName?: <trimmed, omitted when blank>,
  notes?: <Remark field, trimmed, omitted when blank>,
  patientAge?: <whole number 0–150, omitted when blank>,
  patientAddress?: <trimmed, max 500, omitted when blank>,
  customerId?, patientName?, patientPhone?: when name and phone were both entered }
```

`discountPaise` per item combines that line's own Dis% discount with its proportional share of
the bill-level "Bill Discount ₹" field (`distributeBillDiscount()` in
[cart.ts](../../apps/web/src/lib/cart.ts)) — omitted when zero. The backend
(`saleItemSchema`/`buildSaleCommit()`) already accepted a per-item `discountPaise` before this
screen ever sent one; this is the first UI wiring for it. See § Discounts below.

`clientTransactionId` is the idempotency key — a fresh UUID per checkout attempt. `quantity` is
always the base tablet count, never a strip count. `unitPricePaise` is only sent for a line whose
product has strip/tablet pricing set (migration `035`) — it carries the per-tablet price for
whichever unit mode (Strip or Tablet) is selected on that cart line; the server independently
re-resolves and validates it against the FEFO-allocated batch/product before accepting it — see
[BUSINESS_RULES.md § Strip/tablet pricing](../BUSINESS_RULES.md#strip-tablet-pricing-migration-035).

## UI structure

**Layout** — a two-column CSS grid (`.pos-grid`: `1fr | 360px`, viewport-height, collapses to one
column under 1100px) for search bar + cart table (left) and the customer/payment checkout panel
(right), followed by a full-width **bill bar** (`.pos-billbar`) spanning both columns: totals,
Bill Discount ₹, Remark, and the Go & Print Bill (F9) action plus a `?` shortcuts icon. The cart
table scrolls internally, so the checkout panel is never pushed off screen by a long bill.

**Search bar** (`.pos-searchbar`)
- Autofocused input, doubling as barcode scanner target and type-ahead search box. Enter adds; the
  submit button is visually hidden (`.pos-add-hidden`), kept only for assistive tech.
- **"📷 Phone Scanner" button** opens `PhoneScannerModal`
  ([PhoneScannerModal.tsx](../../apps/web/src/components/PhoneScannerModal.tsx)): it calls
  `POST /v1/scanner/sessions` to start a short-lived (10-minute) pairing session and shows the
  returned QR. The operator scans that QR with a **phone**, which opens the public
  [phone-scan.md](phone-scan.md) page — no login on the phone. Every barcode/QR that page decodes
  (or the operator types manually there) is relayed to `POST /v1/scanner/sessions/:id/scan`; the
  desktop polls `GET /v1/scanner/sessions/:id/events` every ~1.5s and feeds each relayed code
  through the same `handleScannedCode()` lookup the keyboard-wedge path uses, so cart-add
  behaviour (stock checks, the not-found message) is identical across every input method — a
  successful add no longer surfaces an "Added `<name>`" confirmation anywhere (see "Invoice
  number hint" below). The status line reads "Waiting for scan…" until the phone's first hit, then "LIVE".
  Closing the modal calls `POST /v1/scanner/sessions/:id/close`. There is no websocket/SSE
  anywhere in this codebase — this is deliberately polling, the same "near-live" pattern as the
  Dashboard's 60s refresh, just faster because it needs to feel live mid-bill.
- **Shift** is still wired (`onOpenShift` → `AppView` `shift`, [shift.md](shift.md)) but the
  **💰 Shift** button in this row is hidden (`hidden` on the button). Opening a shift is optional
  and never blocks Charge. Remove `hidden` to show the button again.
- A small **🎥** icon button in the same row keeps the original single-device behaviour: it opens
  `CameraScannerModal` ([CameraScannerModal.tsx](../../apps/web/src/components/CameraScannerModal.tsx))
  and decodes from *this* device's own camera via `@zxing/browser`'s `BrowserMultiFormatReader` (no
  format restriction — 1D barcodes, QR, DataMatrix, etc. are all tried), for a desktop/laptop with
  a webcam. Also routes through `handleScannedCode()`. Stops the camera track on close, on a
  successful scan, and on unmount, so it is never left running in the background.
- **Find Invoice** opens a modal that searches `GET /v1/sales?q=` (same query the Sales screen
  uses — invoice number or patient name) and lists matches; **View** opens the read-only
  `SaleDetailModal` for that sale. This is lookup-only — there is no way to load a past sale back
  into the active cart for editing.
- **New Bill** clears the active cart — same guarded path as **Clear** and
  the `F2` shortcut (`handleClearCart()`: parks-or-discards if the cart isn't empty).
- **Hold** is a single merged button (previously two: "Hold" and a separate "Parked (n)"): with
  items in the cart it parks the active bill (`handleParkBill()`, same as the `F5` shortcut); with
  an empty cart it opens the parked-bills list instead (same modal the old **Parked (n)** button
  opened). Disabled only when the cart is empty *and* there are no parked bills. Moved here (next
  to New Bill) from the bill bar so the bar's own actions stay charge-only.
- **Clear** was moved out of the cart title bar into this toolbar row (same spot the **Keys**
  button used to occupy), disabled when the cart is empty, so the title bar no longer competes
  with the cart table for vertical space. The keyboard-shortcuts modal (grouped into **The Bill**
  F1/F2/F3/F5/F6/F9 and **Lines** — row-level Enter/Ctrl+Delete) lost its dedicated **Keys**
  toolbar button; it is reachable only from the bill bar's round `?` icon now. `keysOpen` state
  and the modal itself are unchanged.
- Suggestion dropdown (max 10) showing the name and the ex-GST price of what Enter will add. A strip-priced medicine shows the strip price (`₹30.00 / strip`) with the per-tablet price smaller beside it (`₹1.50 / tab`). A product with no strip shows its single unit price. Both figures are ex-GST, the same numbers the cart's Strip Rate and the per-tablet charge basis use.
- Status line (green) and error line (red) sit under the bar.

**Cart table** (`.cart-table`) — header with just the live item count (**Clear** moved to the
toolbar above, see "Top toolbar"); columns
`# | Product | Batch | Expiry | Unit | Qty (input + stepper) | MRP | Strip Rate (excl. GST) |
Tablet Rate (excl. GST) | GST % | GST Amt | Amount (incl. GST) | ✕`.
The per-line Dis% / Dis ₹ inputs were removed from the cart row (only the bill-level Bill Discount ₹
remains); `Enter` in Qty now returns focus straight to the search box. `CartLine.discountPercent`
and the cart helpers are unchanged, so parked bills with a stored line discount still price the same.
(Reordered: MRP and our rates first, then GST, then discount, with the GST-included line Amount last.
Display order only — no pricing change. The older text below that lists CGST/SGST columns or the
Dis% keyboard step is superseded.)
Batch/Expiry moved out of a Medicine-column subtitle into their own columns. The old **Pack**
column (tablets-per-strip count) was dropped once Strip Rate/Tablet Rate shipped, as redundant.
**Strip Rate / Tablet Rate / CGST %/Amt / SGST %/Amt are all plain, read-only columns**, matching
column-for-column the breakdown this app's own printed A4 invoice already shows per item
(`invoice-pdf.ts`/`invoice-html.ts`) — added so the same CGST/SGST split is visible on-screen
before Charge, not only after printing; the row's `title` tooltip still carries the same numbers
for a quick hover-over. **Strip Rate** is `line.stripPricePaise` (falling back to
`line.unitPricePaise` only when the product has no strip pricing at all, i.e. `stripPricePaise` is
`null`) — the real whole-strip/pack price, constant regardless of which unit mode is toggled.
**Fixed bug**: this column briefly rendered `line.unitPricePaise` directly, which `CartLine`
documents as the **per-tablet** effective price, not the strip price — so Strip Rate and Tablet
Rate showed the identical number for every strip-priced product until this was corrected.
**Tablet Rate** is `line.tabletPricePaise` directly (always the per-tablet price regardless of
toggle, `—` when the product has no strip pricing). Neither is editable — the server independently
re-derives and validates the charged price (`resolveUnitPrice()` in `build-sale-commit.ts`) and
rejects anything else, so an editable Rate field would either be cosmetic-only or reopen that
anti-tampering guard — see BUSINESS_RULES.md § strip/tablet pricing.
**MRP is a constant per-pack reference figure, not a running total** — `lineMrpUnitPaise()`
(`cart.ts`) returns the whole-strip MRP (`mrpPaise × unitsPerPack`) for a strip-priced product, or
the flat per-unit MRP otherwise, and does **not** multiply by `quantity`, unlike the older
`lineMrpTotalPaise()` (still in `cart.ts`, unused by this screen, kept in case another caller wants
the scaling total — check before removing it). This matches how MRP is always shown as a flat
per-item figure on a real printed pharmacy invoice, never multiplied by quantity, and fixes a
reported bug where MRP visibly grew every time more of the same strip was added to the cart.
**Explicitly out of scope**: Strip Rate/Tablet Rate do **not** become ex-GST figures with GST added
on top to reach Amount — confirmed with the pharmacy that at least one real batch here is priced at
Selling price ≈ MRP (near-zero discount margin), so adding GST on top for it would push the charged
total above MRP, a Legal Metrology violation. `Amount`/`Total` stay exactly as computed today
(GST-inclusive, `splitGst()` only decomposes it for display) unless batches are deliberately
re-priced with real discount margin and this is revisited as its own larger change.
**Dis%** and **Dis ₹** are two views of the same line-level discount (`CartLine.discountPercent` in
[cart.ts](../../apps/web/src/lib/cart.ts)) — editing either field recomputes the other against the
line's gross (`unitPricePaise × quantity`); **Amount** is always net of this discount. The −, +
and ✕ controls show an immediate tooltip (Decrease quantity, Increase quantity, Remove item). ✕
removes the line (`updateQuantity(…, 0)`). Empty cart shows an empty state.

**Qty is also a direct-entry input**, not only the +/- stepper — typing a value applies the same
`canAddUnit()` stock cap the stepper buttons already enforce (an over-cap value is silently
ignored, matching the disabled-button behaviour) and, in Strip mode, is interpreted as a strip
count and converted to the equivalent base tablet quantity before being written to the line.
**Row keyboard flow**: `Enter` in the Qty input moves focus to that row's Dis% input; `Enter` in
Dis% returns focus to the search box, ready for the next medicine (`focusSiblingInRow()` /
`handleCartRowKeyDown()` in `PosPage.tsx` — it queries the row's own `.dis-input` via
`closest('tr')` rather than holding an array of refs). `Ctrl+Delete` in either field removes that
line and refocuses the search box, same effect as the ✕ button.

A line for a product with strip/tablet pricing set (`CartLine.unitsPerPack != null`) also shows a
**Tablet / Strip** toggle under the qty stepper. Adding such a product starts the line in **Strip**
mode at `quantity: unitsPerPack` (one full strip), not one loose tablet — `addProduct()` in
`apps/web/src/lib/cart.ts` defaults this way whenever the coherent strip/tablet set is present.
Tablet mode steps the quantity by 1; Strip mode steps it by `unitsPerPack` and displays the
equivalent strip count — both the add-to-cart pre-flight check and the qty stepper's +/- buttons
size their available-stock check to the line's actual step (`unitStep()`/`pendingAddQuantity()` in
`cart.ts`), not always +1, so a strip can't be added or stepped past what's really in stock. Strip
mode, when the current tablet quantity doesn't already divide evenly by `unitsPerPack`, rounds the
quantity **up** to the next full strip (e.g. 1 tablet becomes 1 full strip) — never down, so a
switch never drops tablets already in the cart. The Strip button is only disabled when that
round-up would exceed the line's available stock (`canSwitchToStrip()`); the underlying
`quantity` is always the tablet count regardless of which mode is selected. Both modes charge
the same per-tablet price, `round(strip price ÷ unitsPerPack)` (`setUnitMode()` in
`apps/web/src/lib/cart.ts`) — switching to Tablet does not keep an older stored per-tablet price
(for example a ÷10 price after tablets per strip was changed to 12), and the amount for the same
tablets does not change. Only the step size and the displayed count change. A product without
strip pricing shows no toggle — unchanged single-price behaviour, Tablet mode, quantity 1.

**Checkout panel** (`.pos-checkout`) — Customer name, phone, age, address and prescribing doctor
inputs (all optional; same both-or-neither name/phone rule). Typing 2 or more characters in the
name box searches active customers (`GET /v1/customers?q=&limit=8`, same 250 ms debounce as medicine
search) and lists name matches under the field. Arrow keys and Enter choose one; choosing fills
name, phone, age and address from that customer and moves focus to the phone box. A blank age or
address on the saved customer clears that box. Then Cash / UPI / Card selector → Cash Received +
quick buttons `₹100 ₹200 ₹500 ₹1000 Exact` (set the received amount) + Change Due (cash only). Age must be a whole number 0–150 and address at most 500 characters; a blank box is stored
as null. Bill totals and the Charge action live in the bill bar below, not in this panel. `F3`
steps focus through Customer name → Phone → Age → Address → Doctor and wraps back to Customer name
(`cycleCustomerFields()` in `PosPage.tsx`, comparing `document.activeElement` against the five
field refs); there is no separate "Patient" field or shortcut — the customer name typed here is
what `POST /v1/sales` carries as `patientName`, so a distinct F4/Patient shortcut would have
nothing new to focus.

**Bill bar** (`.pos-billbar`, full width, below the two-column grid) reads left to right like an
invoice total line: the compact stat chips first — **Items** (line count), **Qty** (total units),
**Subtotal** (the *taxable* value, i.e. Total minus GST plus Discount — algebraically derived so
the row always reads `Subtotal − Discount + GST = Total`; display-only, since prices are
GST-inclusive under the hood and `Total` itself is unchanged), **Discount** (line discounts + Bill
Discount ₹, combined), **Bill Discount ₹** (an editable input — a single lump discount applied on
top of any per-line Dis%, distributed proportionally across lines by `distributeBillDiscount()` so
screen totals and the amount actually submitted per line agree), **GST** (post-discount
CGST+SGST, already included in `Total`) — then a compact **Remark** input (sent as
the sale's `notes`; kept small since it's rarely filled in). Each stat is one line (label beside
the value). The amount chips (Subtotal, Discount, Bill Discount ₹, GST) grow into the free space
on the row (`flex: 1`, `min-width: max-content`) so a long rupee value stays fully visible when
many items are on the bill. The trailing group (`.pos-billbar-end`,
pinned to the right edge via `margin-left: auto`) holding **Total** (what the customer pays —
computed the same, GST-inclusive way as before this reconciliation was added) immediately before
the action **Go & Print Bill (F9)** (same handler as the old "Charge" button — renamed to match
the printed-bill workflow; it still opens the existing Payment Received popup with explicit
Print/Download, there is no silent auto-print) plus a round **`?`** icon that opens the
keyboard-shortcuts modal — the only way to reach it now that the toolbar's **Keys** button is
gone. **Park Bill** was moved out of this bar to the top toolbar
(**Hold**, next to New Bill) so the bar's own action stays charge-only, matching the reference
layout at `docs`-referenced `nexcodpos.in/billing`. Total previously sat inline among the stat
chips with its own `margin-left: auto`; it was pulled out into the dedicated trailing group so it
reads as the row's grand total next to the print action, not just another stat tile.

**Keyboard shortcuts** (window `keydown`, ignored while any modal — payment, parked list, guard,
either camera scanner, Find Invoice, Keys, or a sale detail view — is open, and with Ctrl/Alt/Meta
held): `F1` focus search, `F2` new sale (same Clear guard), `F3` cycle Phone → Customer name → Age → Address → Doctor,
`F5` Hold bill, `F6` focus Cash Received (switches to Cash if needed), `F9` Go & Print Bill (same
enabled conditions as the button). There is no `Esc` binding. Separately, each cart row's Qty and
Dis% inputs carry their own **local** `keydown` handler (`handleCartRowKeyDown()`) — `Enter`
Qty→Dis%→search, `Ctrl+Delete` removes the line — which is not gated by the modal-open check above
since it only fires while that specific input has focus, and a modal open elsewhere already means
the row isn't focused. **F4/"Patient"** and a free-text **Rate override**, both shown in the
`nexcodpos.in/billing` reference's shortcuts panel, were deliberately not implemented — see
§ Checkout panel above and § Cart table's Rate note.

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
- **`barcode=` resolves a shelf sticker before the product codes.** `searchProducts()`
  ([catalog.repository.ts](../../apps/local-server/src/infrastructure/database/repositories/catalog.repository.ts))
  checks `product_batches.label_barcode` for this shop first. A hit sets `pinnedBatchId` and
  the cart keeps that batch as its own line; Charge sends `batchId`, and the sale allocates
  only that batch. A product barcode or QR (`product_barcodes` / `product_qrcodes`) does not
  set `pinnedBatchId`, so earliest-expiry is unchanged. See [barcode-labels.md](barcode-labels.md).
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
- **Discounts, two layers.** A per-line Dis%/Dis ₹ (`CartLine.discountPercent`) applies to that
  line alone; a single Bill Discount ₹ field applies once across the whole cart, distributed to
  lines proportional to each line's already-line-discounted total (`distributeBillDiscount()` in
  [cart.ts](../../apps/web/src/lib/cart.ts)), floor-rounded with the last line absorbing the
  remainder — the same allocation the server's `applyLineDiscount()` uses for a single lump
  discount on a multi-batch pharmacy line, so the two never disagree when combined. GST shown on
  screen (`cartNetGstTotals()`) is split off each line's amount **after** both discounts, since
  prices are GST-inclusive. Bill Discount ₹ is clamped to the cart's post-line-discount total —
  it can reduce the bill to ₹0 but never negative. Both discount amounts reset with the rest of
  the bill on Charge success, Clear, and New Bill, and are carried through Park/Resume
  (`ParkedBill.billDiscountPaise`/`remark` in
  [parked-bills.ts](../../apps/web/src/lib/parked-bills.ts)).
- **Tendered cash and change are cashier-facing only.** The sale request is unchanged —
  `payments: [{ method, amountPaise: totalPaise }]`. Nothing about the tender is persisted; the
  backend has no column for it and none was added.
- **Park / Resume Bill.** **Hold** (enabled when the cart has lines; the button itself has no
  charge-in-progress guard, but the `F5` shortcut path is blocked while a modal is open)
  snapshots cart lines, payment method, doctor and customer name/phone/age/address into `parkedBills`, then
  resets the active bill and returns focus to the scan box. **Parking calls no API: no sale is
  created, no invoice number is taken, and stock is untouched — inventory still moves only on a
  successful Charge.** There is deliberately no stock reservation.
  - **Hold with an empty cart** opens the parked-bills modal listing each bill as `Parked #101 ·
    3 items · ₹640 · 10:42 PM · CASH`, plus customer name/phone when present, with **Resume** and
    **Delete** (delete confirms first, and removes only that bill).
  - `number` is a **display identifier only** — a per-user counter starting at 101, not globally
    unique and reusable after a delete. Identity is the UUID `id`.
  - Resume restores lines, method, doctor and customer fields, clears any entered cash, and removes
    the bill from the list. Multiple bills can be parked; resuming one leaves the others alone.
  - **An active cart is never silently overwritten.** Resuming while the cart has items prompts
    `Park & Resume`/`Cancel`; **Clear** with items prompts `Park Bill`/`Discard`/`Cancel` (dialog
    button label unchanged even though the toolbar button is now **Hold**). Pressing **Hold**
    directly asks nothing — the cashier already said what they want.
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
- **Charge stays on screen.** On POS only, `AppShell` adds `.app-shell-pos` / `.app-main-pos`
  (shell = `100dvh`, main `overflow: hidden`); `.pos-content` is a flex column and `.pos-grid` takes
  the remaining height (`flex: 1`) — the old guessed `calc(100vh - 230px)` is gone, it let the
  wrapping bill bar push Total off screen. The cart scrolls in `.pos-cart-scroll`, the right panel
  scrolls only as a fallback with `.pos-payment` pinned at its bottom. The bill bar is one row
  (`nowrap`): each chip is label + value on one line, and the amount chips grow so full rupee
  values stay visible. Items/Qty tiles hide below 1280px, the right column narrows to
  320px, and below 1100px the layout stacks (`.pos-billbar`/`.pos-billbar-totals` wrap,
  `.pos-billbar-remark` grows back to full width, `.pos-billbar-end` drops its right-margin and
  spans full width) and the bar is `position: sticky; bottom: 0`. Customer fields are a 2-column
  grid (name/address/doctor full width). Not yet verified in a browser at every size.
- **Cash Received shows the exact amount due as an editable value.** While the cashier has not
  typed their own tender, the field follows the bill (`cashFollowsBill`). A blank field still means
  "exact" (`cashStatus()` is fed `amountDuePaise`). Any typed value overrides and must still cover
  the bill. Focusing the field selects the amount so it can be replaced in one step. `₹100`–`₹1000`
  stop the follow; **Exact** puts the current due amount back and follows again.
- **Double-submit guard.** `checkoutInFlight` (ref) ignores a second Charge while one is running.
  `pendingSale` keeps the `clientTransactionId` for an identical bill (same items, method, total,
  doctor, customer id/name/phone/age/address), so a retry after a failure or timeout is replayed by the server's idempotency guard
  instead of creating a second sale. Any change to the bill yields a new id.
- On success the cart, doctor field, and customer name/phone/age/address fields are cleared, the invoice number
  is remembered, and focus returns to the scan box — ready for the next customer.
- **Customer quick-add fires when name and phone are both filled** — filling just
  one blocks checkout with "Enter both customer name and phone, or leave both blank"
  ([PosPage.tsx](../../apps/web/src/pages/PosPage.tsx)). Age and address are optional on that same
  panel. An age that is not a whole number from 0 to 150, or an address longer than 500 characters,
  blocks checkout before any request. `ensureCustomerRecord()` strips the phone
  to digits and `+` (the same rule as the server's `normalizePhone()`), searches
  `GET /v1/customers?q=<that>` and takes an exact phone match, so repeat customers are
  recognized even when typed with spaces (`98765 43210`). A typed age or address is then
  `PATCH`ed onto that row; a blank box is left out of the patch, so it does not clear a value
  already stored. Otherwise it creates one with the typed age and address (null when blank); a `409
  CONFLICT` (concurrent create for the same phone) re-runs the lookup, patches the winner the same
  way, and uses that id. It
  previously compared the raw typed phone, so a spaced number never matched and fell through to a
  create that 409'd — harmless while nothing needed the id, but it would have left the sale unlinked. Gender is still left `NULL` and can only be filled
  in later from the Customers screen ([customers.md](./customers.md)).
- **The sale is linked to the customer.** `POST /v1/sales` carries `customerId` plus
  `patientName`/`patientPhone` (what the operator typed) when a customer was entered, and
  `patientAge`/`patientAddress` whenever those boxes were filled — even with no customer — so the bill is stamped with the customer,
  the Sales screen's patient-name search finds it, and the printed invoice shows the patient block.
  The server re-checks that `customerId` is an active customer of the caller's shop inside the sale
  transaction (`404 Customer not found` otherwise). If the phone matched an existing customer under
  a different name, the directory row keeps its name and only the bill carries the typed one.
- **A phone on the bill now enqueues the WhatsApp "invoice generated" notification**, because
  `patientPhone` is the notification recipient (`createSaleAtomic()`). Before this change POS never
  sent a phone, so that notification never fired from the till. It is still only *sent* if the
  shop has WhatsApp configured.

## Edge cases

- **No token → renders `null`** (a blank main area). The early return also sits *above* the
  `useEffect` that drives search, which violates the rules of hooks; it only survives because
  `App` never mounts this screen without a session.
- Unknown barcode/QR → `"No product found for code X"`, cart untouched.
- Scanning our own printed product QR (URL `…/v1/products/qr-view/<id>?token=…`) adds that product: `searchProducts` parses the id from the URL path and looks it up in the caller's shop (a foreign id → no match). Works from keyboard, camera and Phone Scanner. The real link is ~375 characters (90-day token), so the search/relay caps are 512 and the Phone Scanner stores only the compact `/v1/products/qr-view/<id>` form (no token). A deactivated product or another shop's product gives no match.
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

- No split tender (one payment row per sale, chosen method for the full total).
- Discount is Dis%/Dis ₹ per line plus one Bill Discount ₹ field — no discount reason/reason code,
  no per-line discount cap or manager-approval gate, and it is not reflected anywhere in
  `docs/BUSINESS_RULES.md`'s GST-summary report (`getGstSummary()` groups by tax slab off
  `sale_items`, which already carries the post-discount `line_total_paise` — the report itself is
  unaffected, but no discount total/percentage is broken out there for reconciliation).
- **Find Invoice is read-only.** It cannot reopen a past sale into the active cart for editing, add
  a return from here, or reprint from the result list directly (it opens `SaleDetailModal`, which
  has no print button of its own).
- No customer *selection* (search-and-pick an existing customer) or patient age/address fields,
  despite the schema supporting them; only `doctorName` and the name+phone quick-add are captured.
- The quick-add lookup happens before the sale and is not in the sale's transaction: if the
  customer is created and the sale then fails, the customer row stays (harmless — the retry finds
  it by phone).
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

## Loyalty points at checkout

When the shop has loyalty enabled (`GET /v1/settings` → `loyalty`) and a customer is attached, a **Loyalty points** block shows the balance and point value, a **Redeem points** input with **Use all**, and a preview ("N points = ₹X off", "This bill earns N points"). Order of caps: store credit first, then points against what remains (`loyaltyRedemption()` in `lib/checkout.ts`). The amount due, cash-received check and `payments[0].amountPaise` all use the post-redemption figure. Only `loyaltyPointsRedeemed` is sent; the server recomputes the discount. Gaps: printed bill does not show points yet; settings load failure silently hides the block.

## Earned points on the payment-confirmation panel

The "Payment received" modal shows "Earned N loyalty points" when the just-completed sale earned any, sourced directly from the `POST /v1/sales` response's `loyaltyPointsEarned` — no extra request. `handleCheckout()` also re-fetches `GET /v1/settings` right before computing the redemption, so a stale `loyalty` state (loaded before the shop enabled loyalty, or before rates changed) can't leave the redeem UI showing figures from an old rate; on a failed re-fetch it silently falls back to whatever was already loaded, since the server re-validates everything at commit time regardless.

## Phone-match auto-fill

Typing a phone number in the walk-in **Phone** field that exactly matches an existing customer (normalized the same way as `ensureCustomerRecord()` / the server's `normalizePhone()` — digits and `+` only, so spacing/formatting doesn't block the match) auto-fills Name/Age/Address and attaches that customer, same as picking a row from the name-search dropdown — this is `selectCustomerMatch()` reused, triggered by a 250ms-debounced effect keyed on `customerPhone`. Store credit and loyalty points become available the moment the match attaches. A phone with no match, or a phone shorter than 7 digits, does nothing. As with the name-based match, editing the phone away from the attached customer's stored value detaches them (existing effect); this new effect only *attaches*, it never clears the typed fields itself.

## Refill reminder opt-in checkbox
Under the customer fields: *Monthly refill reminders on WhatsApp (customer agrees)*. Ticked on a new or typed-in customer → opted in at checkout (`ensureCustomerRecord()` sends `refillOptIn`). Selecting an existing customer pre-fills the box from their stored consent; unticking an attached opted-in customer opts them out. Leaving it blank for an unattached typed-in repeat customer never opts anyone out.

## Combined GST columns in the cart
The cart table shows one **GST %** (CGST + SGST rate, e.g. 5%) and one **GST Amt** (CGST + SGST) instead of four CGST/SGST columns. It is display only: the amounts come from the same `lineGst()` split as before (CGST rounded, SGST = total − CGST), so GST Amt is the single GST figure the bill uses. The row's hover tooltip still lists CGST and SGST separately, and the printed bill keeps its CGST/SGST columns. `Amount` and the bill total are unchanged.

## Pricing engine (Slice 3)

The cart is priced by the shared engine with the same inputs the server uses
(`apps/web/src/lib/cart.ts` → `packages/shared-utils/src/pricing.ts`; spec
`docs/domain/pricing-engine.md`), so the on-screen Total is what `POST /v1/sales` charges:
whole strips exact, MRP cap first (exact strip MRP when the batch has one), **discounts before
GST** (Dis%, Dis ₹ and Bill Discount ₹ are now ex-GST amounts for pharmacy products), and GST once
per line. Bill bar: **Subtotal** = value before discount excl. GST; **Discount** = line + bill
discounts actually applied (`cartNetDiscountPaise()`); Subtotal − Discount + GST = Total. MRP column
shows the exact strip MRP. Retail products keep GST-inclusive pricing. Known gap: a line that FEFO
splits across batches with different prices can still disagree with the preview (the server rejects
the bill with a payment-total error); same-price splits match exactly.

## Add items to an existing bill

Started by **+ Add items** in a bill-detail modal (`pos:start-add-on` → `App.tsx` → `PosPage` `addOnFor` prop). An open cart is held as a parked bill, the customer fields are pre-filled from the bill and a banner names the bill. Charge sends `appendToSaleId` plus the bill's own `customerId` (never find-or-create from the typed fields) and collects only the new items; the server appends them to the same bill. **✕ Make it a new bill** drops the link. The payment dialog's receipt Print/PDF load the whole updated bill. Parked bills keep the link (`ParkedBill.addOnParent`, now with `customerId`).

## Reorder mode

Started by **Load into POS** in `ReorderModal` (Sales header or bill detail → `pos:start-reorder` → `App.tsx` → `PosPage` `reorderFrom` prop). As with add-ons, an open cart is **held as a parked bill**, the bill is reset, and the source bill's patient name/phone/age/address/doctor are pre-filled (the customer is not enforced). Each line is added with `addReorderLine()` (`lib/reorder.ts`): quantity in base units, capped by sellable stock minus what the cart already holds, and switched to Tablet mode through `setUnitMode()` when it is not a whole number of strips. Lines that could not get their full quantity are named in the error line. A banner "Reorder of bill INV-…" with **✕ Not a reorder** sits above the status line. Charge sends `reorderSourceSaleId` (also in the retry key); a new invoice number is issued as for any sale. Parking keeps the link (`ParkedBill.reorderSource`, `parseReorderSource()`; older parked records load as `null`). New Bill / Clear and a successful Charge clear it. See `docs/domain/sale-reorder.md`.

## Invoice number hint

There is no longer an on-screen hint for this — the former "Invoice no. assigned on Charge — keep adding items until then; they all go on one bill." line and the "Added `<name>`" confirmation after each add were both removed (they ate into the cart's vertical space on the fixed-height POS layout; see `.claude/CLAUDE.md` "POS Checkout owns the viewport"). The invoice number is still issued inside the sale transaction only (no reservation, so no sequence gaps). The shared `status`/`error` line above the cart is unchanged for everything else (stock errors, no-match messages, park/resume/add-on/reorder/terminal-registration confirmations).

## Layout note: banners above the bill
The subscription-expiry and licence-grace banners render above the POS content inside the same flex column (`.app-main-pos`). The bill bar always stays on screen: the cart/customer area shrinks instead. See `.claude/CLAUDE.md` (POS Checkout owns the viewport).

## Layout: customer row on top, payment on the right
The six customer fields (**Phone, Customer name**, Age, Address, Doctor, refill checkbox) sit in one full-width row above the cart (`.pos-customerbar`, no `overflow: hidden` so the name suggestions can overlay the cart). Phone is first; the name search dropdown still attaches an existing customer, then focus moves to Age. Payment (Cash/UPI/Card, Cash Received, quick amounts, Remaining Balance, store credit, loyalty) is a slim right column of at least 300px; at 1100px and below it stacks under the cart at full width and nothing is hidden. The subscription/licence banners are compact on this screen only (`.app-main-pos .app-banner`).

## Payment popup, full-width cart (supersedes the right-hand payment column)
- **Go & Print Bill (F9) opens a Payment popup** instead of charging at once. It shows the bill total, store credit and loyalty redemption (when the customer is eligible), **Select payment mode** (Cash / UPI / Card) and **Confirm & Print Bill**. Cash shows **Cash received** (pre-filled with the amount due, cursor in the box) and the **Remaining balance**; UPI and Card show only a confirmation line. **Enter** in the cash box or **F9** inside the popup confirms; **Esc** or Cancel closes it. One payment mode per bill, as before.
- **F6** opens the popup on Cash. The global shortcuts are blocked while the popup is open.
- The ₹100 / ₹200 / ₹500 / ₹1000 / Exact quick-amount buttons are removed.
- The right-hand column is gone: the cart is full width. The cart **Amount** column now sits right after **Qty** so it is never scrolled out of view. The bottom bill bar (Subtotal / Discount / Bill Discount / GST / Total / Go & Print Bill) is unchanged.
- The top-left "Last: INV / Print / Download PDF" bar and the "Sale complete" status line are removed; **Payment received** (after the sale) still has Print / Download PDF, and Find Invoice / Sales cover reprints.
- Billing maths, store credit, loyalty, idempotency and printing are unchanged (`handleCheckout()` is the same function; the popup only collects the tender).

## Dismissible subscription reminder
The "Your subscription ends in N days" banner (`ExpiryBanner.tsx`, last 7 days) has an **×** that hides it in this browser for the rest of the **local calendar day**; it returns the next day until renewed. Stored in `localStorage` under `pos.expiryBanner.dismissed.<tenantId>.<userId>` as `{ expiresAt, day }`, so a renewal (new expiry) or another tenant/user never inherits it, and any storage failure leaves the banner visible. It is cosmetic only: server licence enforcement, the Renew button and Settings → Subscription are unchanged. The licence-grace box in `App.tsx` is not dismissible.

## Cart product name: one line on desktop
At ≥901px the cart's Product cell shows the name on a single line (`.cart-name`: `max-width: 340px`, ellipsis) so more rows fit; the cell's `title` carries the full name for the hover tooltip. Below 900px (card mode) names still wrap. Display only: the invoice PDF/HTML/80mm renderers are unchanged and print the complete name.
