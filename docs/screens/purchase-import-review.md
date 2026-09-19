# Purchases → Review import

Step 2 of the purchase-invoice flow: check every parsed line, correct what the PDF got wrong,
then confirm — which creates products and batches.

**Source:** [PurchaseImportReviewPage.tsx](../../apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx)

## Entry and exit

- `AppView = 'purchase-review'`, and only renders when `App` holds an `importId`
  ([App.tsx:92](../../apps/web/src/App.tsx:92)) — it is reachable only by completing an upload on
  [Import invoice](purchase-import.md).
- **Back** returns to the upload screen. There is no other exit; confirming keeps you here, with a
  **Print QR labels** button available for whoever needs to print pack labels.

## Permissions

`purchases.create` for all three calls
([purchases.routes.ts:77,91,106](../../apps/local-server/src/routes/purchases.routes.ts:77)).

## Data flow

| Action | Call |
| --- | --- |
| Mount | `GET /v1/purchases/import/:id` → `PurchaseInvoiceView` |
| Save draft | `PUT /v1/purchases/import/:id/items` with the full `PurchaseItemPatch[]` |
| Confirm import | `PUT .../items` (persist first), then `POST .../confirm`, then re-`GET` |

Every save sends **all** rows, not a delta.

## UI structure

- Header: supplier · bill no · bill date · grand total, with **Back**, **Save draft**,
  **Confirm import** (the last two hidden once status is `CONFIRMED`), and a **Print QR labels**
  toggle button (shown once confirmed, only if any row created a barcoded product).
- Amber banner of `invoice.validationWarnings`, when any.
- Explanatory paragraph + a "why Confirm is disabled" line.
- **QR labels** panel — hidden by default; toggled on by the **Print QR labels** button once the
  invoice is confirmed and at least one row created a product. Not shown automatically, so the
  review table is the first thing visible right after confirming. Toggling hides it again, and it
  resets to hidden whenever a different invoice is loaded or the same one is re-confirmed.
- 25-column review table, 10 rows per page, with a totals footer (`quantity`, amount, taxable,
  CGST, SGST, total, plus an "N rows (X OK, Y review)" label) and prev/next pagination.

Per-row columns: S No, HSN, Product Name, **SKU**, **Pack**, **GST %**, **Pharmacy**, Batch No.,
Exp. Date, MRP (Pack), Sale Rate, Quantity, Purchase Unit, Base Unit, Pack Size, Purchase Cost,
Amount, Taxable Amount, CGST %, CGST Amount, SGST %, SGST Amount, Total, Status, Actions.

The four bolded columns are the **catalog snapshot** (`productSku`, `productPackLabel`,
`productGstRatePercent`, `productIsPharmacy`), copied server-side from the linked `products` row
when `product_id` is set. They are read-only in every row state — never editable, because they
record what the catalog said at import time rather than what the reviewer wants.

**Known gap:** because `withImportDefaults` blanks `productId` on every load and every save (see
below), these four cells show `—` for the whole review stage. They only fill in after **Confirm**
creates the product and the page re-fetches. That is a consequence of the deferred-matching
decision, not of the snapshot itself — once matching is re-enabled the columns populate during
review too. The API returns four more snapshot fields the table does not show
(`productCategoryId`, `productSellingPricePaise`, `productIsActive`, `productHsnCode`,
`productCatalogName`, and the `barcodeId` / `qrcodeId` code links added in migration `023`); the
table is already wide, so they stay API-only. `qrcodeId` is always `null` — `product_qrcodes`
exists but nothing writes it yet.

## Business rules and behaviour

- **Every row is imported as a NEW product.** `withImportDefaults` forcibly sets
  `matchStatus: 'NEW'`, `productId: null`, `matchedProduct: null` on load *and* after every save
  ([:45](../../apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx:45)). The API's matching
  result (`MATCHED` / `UNMATCHED` / candidates) is fetched but deliberately discarded — matching to
  existing products is an explicitly deferred task, called out in the on-screen copy and in the
  code comment at [:19](../../apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx:19).
- **Phase-1 defaults** fill the fields the UI does not expose:
  `purchaseUnit = 'UNIT'`, `baseUnit = 'UNIT'`, `packSize = 1` (when null),
  `sellingPricePaise = mrpPaise` (when null), `baseQuantity = quantity × packSize`.
  **Selling price therefore defaults to MRP**, i.e. zero margin unless corrected later in
  Inventory.
- **Review rows sort to the top.** `REVIEW_REQUIRED` before `OK`, S.No order within each group, so
  problems land on page 1 instead of being buried
  ([:152](../../apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx:152)).
- **Two levels of editability:**
  - *Row edit* (**Edit** → **Done**) unlocks HSN, name, MRP, sale rate, quantity, purchase unit,
    base unit, pack size, purchase cost, CGST %, SGST %, batch and expiry. Purchase unit and base
    unit are `<select>`s constrained to `PurchaseUnit` (`STRIP`, `BOTTLE`, `BOX`, `TUBE`, `SACHET`,
    `UNIT`) and `PurchaseBaseUnit` (`TABLET`, `ML`, `G`, `CAPSULE`, `UNIT`) respectively, so they
    can never hold a free-text/invalid value. Editing quantity or pack size recomputes
    `baseQuantity = quantity × packSize` client-side, same as the load-time default.
  - *Batch and expiry stay editable on a `REVIEW_REQUIRED` row even outside edit mode* — the parsed
    value is missing or impossible (e.g. `30-02-2028`), so manual correction is the only route to
    acceptance ([:101](../../apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx:101)).
- **Accept checkbox** flips a row's `parseStatus` to `OK`. It is disabled until the row has a
  usable batch and expiry, so a bad row cannot be waved through.
  - *Usable batch* = non-empty and not the literal `UNKNOWN`.
  - *Usable expiry* = matches `YYYY-MM-DD` and is neither `1970-01-01` nor `0000-00-00`.
- **Confirm is gated** on `status === 'REVIEW'` **and** zero `REVIEW_REQUIRED` rows **and**
  `rowReady()` for every row — which additionally requires purchase unit, base unit, `packSize > 0`,
  a non-null `purchaseCostPaise` and a non-null `sellingPricePaise`
  ([:60](../../apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx:60)).
- **Confirm does not add stock.** The success message says so explicitly: it creates products and
  batches only, and stock must be recorded separately.
- Editing is re-locked after Save draft or Confirm (`editingIds` is reset and the state is
  re-hydrated from the server response).
- **Amount/taxable/CGST/SGST amounts are display-only.** Editing MRP, sale rate, quantity or a GST
  percentage does **not** recompute them client-side — the footer totals will disagree with the
  edited row until the server recalculates on save.
- **QR labels come from the freshly fetched `view`, not local state** — `withImportDefaults` blanks
  `matchedProduct` on every load, so only the server's post-confirm response carries the barcodes
  ([:167](../../apps/web/src/pages/purchases/PurchaseImportReviewPage.tsx:167)).

## Edge cases

- **No token → `persist()` returns `null`**; Save draft appears to succeed silently and Confirm
  does nothing.
- Loading shows "Loading invoice…"; a failed load shows the error, or "Invoice not found".
- `page` is clamped every render (`Math.min(page, pageCount - 1)`), so removing rows cannot strand
  the user on an empty page.
- Once `status === 'CONFIRMED'`, every input and button in the table is disabled — the screen is
  read-only apart from Back and the Print QR labels toggle.
- A `Confirm` that fails after `persist()` succeeded leaves the edits saved but the invoice in
  `REVIEW`; retrying is safe.

## Known gaps

- **No product matching UI** — the single biggest gap. `matchCandidates` are fetched and thrown
  away, so re-importing a supplier's invoice creates duplicate products every time.
- Client-side totals do not track edits (see above).
- No row delete/skip: the `SKIPPED` match status exists in the type but has no UI.
- No way to reopen or re-list a confirmed import later.
- Pagination is fixed at 10 rows with no page-size control.
