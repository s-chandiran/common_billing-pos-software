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
| Type ≥2 chars | `GET /v1/products/search?q=&limit=10` — debounced 250 ms |
| Submit / scan | `GET /v1/products/search?barcode=` |
| Charge, when a customer name + phone were entered | `GET /v1/customers?q=<phone>&limit=5` then, if no exact phone match, `POST /v1/customers` (name + phone only) |
| Charge | `POST /v1/sales` |
| Print | `GET /v1/sales/:id/invoice.html` — the A4 invoice, same layout as the PDF (blob → text → hidden iframe `srcdoc` → `print()`) |
| Download PDF | `GET /v1/sales/:id/invoice.pdf?download=1` (blob → `<a download>` → object URL revoked) |

The customer quick-add runs before `POST /v1/sales` and is not linked to the sale row — see Business
rules below and `docs/screens/customers.md`.

Checkout payload:

```
{ clientTransactionId: crypto.randomUUID(),
  items: [{ productId, quantity }],
  payments: [{ method: 'CASH', amountPaise: <cart total> }],
  doctorName?: <trimmed, omitted when blank> }
```

`clientTransactionId` is the idempotency key — a fresh UUID per checkout attempt.

## UI structure

**Scan / Search panel**
- Autofocused input, doubling as barcode scanner target and type-ahead search box.
- Suggestion dropdown (max 10) showing name + selling price.
- "Prescribing Doctor (optional)" free-text field.
- "Customer name (optional)" and "Customer phone (optional)" free-text fields — quick-add for a
  walk-in customer, independent of the doctor/patient fields.
- Status line (green) and error line (red).

**Cart panel**
- Header with live item count and **Clear**.
- One card per line showing: index, name, batch/expiry meta, MRP total, quantity stepper,
  price/strip, CGST % and amount, SGST % and amount, line subtotal.
- Footer with cart total and the `Charge ₹X (Cash)` button.

**Toolbar** — appears after the first sale: `Last: <invoice#>` pill + a receipt-action row with
**Print** and **Download PDF**. Both buttons are disabled (and the pressed one reads "Preparing…")
while either request is in flight.

## Business rules and behaviour

- **Search vs scan are different endpoints.** Typing hits `q=`; pressing Enter (or a scanner's
  trailing Return) hits `barcode=` and silently takes `products[0]`. If a suggestion is
  highlighted with the arrow keys, Enter picks that instead of firing a barcode lookup
  ([PosPage.tsx:88](../../apps/web/src/pages/PosPage.tsx:88)).
- **Stale-response guard:** each search increments `searchRequestId`; a resolved response whose id
  no longer matches is dropped, so slow responses cannot overwrite newer results.
- **Lines are keyed by `productId`.** Adding the same product again increments quantity rather than
  creating a second line ([cart.ts:34](../../apps/web/src/lib/cart.ts:34)) — so one cart line can
  never span two batches, and the batch/expiry shown is whichever the first lookup returned.
- **Decrementing to 0 removes the line** ([cart.ts:59](../../apps/web/src/lib/cart.ts:59)).
- **Prices are GST-inclusive.** `lineTotal = unitPrice × qty`, and `lineGst()` *splits* CGST/SGST
  out of that total via `splitGst` — tax is not added on top. Cart total is the plain sum of line
  totals.
- **MRP column** falls back to the unit price when the product has no MRP
  ([cart.ts:80](../../apps/web/src/lib/cart.ts:80)).
- **Cash only.** `payments` is hard-coded to a single `CASH` entry for the exact total; the API
  supports `CARD` and `UPI` but this screen exposes no way to choose them, split a payment, or
  enter tendered/change.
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

## Known gaps

- No payment method selection, split tender, tendered-amount/change calculation, or discount entry.
- No customer *selection* (search-and-pick an existing customer) or patient fields, despite the
  schema supporting patient fields; only `doctorName` and the name+phone quick-add are captured, and
  the quick-added customer is never attached to the sale (`customerId` is not sent).
- No batch picker — the cart cannot sell two batches of one product in a single line.
- No stock check before checkout: over-selling is only caught by the API.
- No held/parked sales, no returns or voids from this screen (`/v1/sales/:id/returns` and
  `/void` exist on the API but have no UI).
- Suggestions list has no keyboard-accessible role/aria markup beyond the plain `<ul>`/`<button>`.
- No direct thermal/USB printing (raw ESC/POS): printing always goes through the browser's print
  dialog. Deliberately out of scope for now — deferred rather than attempted.
- No auto-print-after-sale option; printing is always an explicit click.
- The HTML receipt's footer text ("Thank You! Visit Again.") is hard-coded, not a shop setting.
