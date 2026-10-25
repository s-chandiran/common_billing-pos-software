# Inventory / Products

The product catalog: list everything sellable, add stock (one item, pasted JSON/CSV, or a supplier
PDF), edit a product, deactivate one, and print barcode/QR labels.

**Source:** [ProductsPage.tsx](../../apps/web/src/pages/ProductsPage.tsx),
parser in [product-import.ts](../../apps/web/src/lib/product-import.ts) (unit-tested),
labels in [ProductQrLabel.tsx](../../apps/web/src/components/ProductQrLabel.tsx) and
[BarcodeLabelModal.tsx](../../apps/web/src/components/BarcodeLabelModal.tsx)

## Entry and exit

- `AppView = 'inventory'`. Sidebar entry **Inventory**, shown when the user has `inventory.view`
  **or** `products.view` ([AppShell.tsx:161](../../apps/web/src/components/AppShell.tsx:161)).
- Self-contained; nothing on it navigates to another screen.

## Permissions

| Capability | UI flag | API guard |
| --- | --- | --- |
| See the catalog | nav gate above | `authorize('products.view')` on `GET /v1/products` ([catalog.routes.ts:86](../../apps/local-server/src/routes/catalog.routes.ts:86)) |
| Add / import products | `products.create` → `canImport` | `authorize('products.create')` on `/v1/products/import` and `/v1/products/import/pdf` |
| Edit / delete | `products.update` → `canEdit` | `authorize('products.update')` on `PATCH /v1/products/:id` ([catalog.routes.ts:236](../../apps/local-server/src/routes/catalog.routes.ts:236)) |
| Edit a batch's descriptive/pricing fields | `products.update` → `canEdit` | `authorize('products.update')` on `PATCH /v1/products/:productId/batches/:batchId` |
| Edit a batch's quantity | `inventory.adjust` → `canAdjustStock` | `authorize('inventory.adjust')` on `POST /v1/inventory/adjustments` |

Without `products.create` the page renders the line *"Your role can view products but cannot import
them."* and hides both Add buttons. There is a single ✎ **Edit product** button per row
(`products.update`) — it opens one modal containing the product fields and every one of that
product's batches; if the user lacks `inventory.adjust` each batch's Quantity field is disabled with
an explanatory line — every seeded role that can edit products (`role-inventory-manager`,
`SUPER_ADMIN`) already holds both permissions together, so this split only matters for a future
custom role. There is no longer a separate per-batch edit icon inside the expanded batch accordion.

## Data flow

| Action | Call |
| --- | --- |
| Mount, page change, search, and after every mutation | `GET /v1/products?page&pageSize&q` → `listProducts()`. Default `pageSize` is 100 (max 100). `q` matches medicine name, HSN, any batch number, the product barcode, or a printed batch label barcode. Response `data` is `{ items, page, pageSize, total }` |
| Add one product / Import pasted data / drop a `.json`/`.csv` | `POST /v1/products/import` with a `PharmacyImportLineInput[]` |
| Drop or browse a `.pdf` | `POST /v1/products/import/pdf` (multipart, field `file`) |
| Delete | `PATCH /v1/products/:id` with `{ isActive: false }` |
| Expand a product row (first time only, then cached) | `GET /v1/products/:productId/batches` → `listProductBatches()` |
| Open **Edit product** (batches not yet cached for this row) | `GET /v1/products/:productId/batches` → `listProductBatches()`, to prefill the modal's batch section |
| Save changes in **Edit product** | `PATCH /v1/products/:id` → `updateProduct()`, always; then, for each batch row that actually changed, `POST /v1/inventory/adjustments` → `adjustStock()` (only if its quantity changed) followed by `PATCH /v1/products/:productId/batches/:batchId` → `updateBatch()` — unchanged batch rows issue no calls |

Both import endpoints return a `ProductImportSummary`
(`linesProcessed / productsCreated / batchesAdded / batchesToppedUp / failed` plus a per-line
`results[]`); the PDF variant adds `parseWarnings`, `linesFound`, `linesSkipped`.

## UI structure

- Header: title, subtitle, and — with `products.create` — **Add product** and **Add product in
  JSON**.
- **Add one product** modal (laid out as a 2-column grid, `form-row-2`, in a `modal-wide`):
  Name, Batch number, Expiry (date), MRP ₹ (whole strip/pack), Purchase rate ₹, Sale rate ₹
  (excl. GST, whole strip/pack), Quantity in tablets (all required), plus optional Units per pack
  (tablets/strip), HSN, Pack and GST % (defaulting to `12`). A filled units-per-pack stores MRP
  per tablet and the per-tablet ex-GST price, so Strip Qty is set on the first save. An empty
  Pack label becomes `N TABLET`. Blank units-per-pack leaves Strip Qty as `—`. JSON, CSV, and PDF
  imports that omit `unitsPerPack` are unchanged. Topping up an existing batch number only adds
  quantity.
- **Import purchase list** modal: drag-and-drop / browse file input
  (`.pdf,.json,.csv`) and a paste textarea pre-filled with a one-item JSON sample.
- Feedback strip: red error line, amber `parseWarnings` banner, green import summary line.
- **QR labels for imported items** panel — only after an import that returned barcodes.
- **Catalog (N)** table: an expand toggle (▸/▾), S No, Name, HSN, Pack, Exp. Date, MRP (Pack),
  Selling price (excl. GST), Strip Qty, Price, Quantity, Remaining, GST, Actions (label ▤ / edit ✎ / delete 🗑, plus the expand ▸) — a single edit icon
  per row, which opens everything for that row (product fields and all of its batches) in one modal;
  there is no second edit icon inside the expanded batch panel. Each icon shows a
  tooltip on hover or focus (Show batches, Barcode / QR label, Edit product, Delete product). **S No** is the row's place
  in the current result, continuing across pages (page 1 is 1–100, page 2 starts at 101). It is not a stored id. The `Pharmacy`/`Retail` Type column shown in earlier versions of
  this screen was removed — `product.isPharmacy` is still returned by the API and still drives
  pharmacy-only behaviour elsewhere (batch/expiry handling, FEFO), it's just not displayed as its
  own column here any more. **Pack** keeps the unit word from `products.pack_size` but takes its
  count from the soonest sellable batch's `unitsPerPack` (`catalogBatch`), so a stored label like
  `"10 TABLE"` shows `"15 TABLE"` once that batch is 15. With no sellable batch the stored label
  is shown, or `—` when it is empty. Listing the catalog does not write `pack_size`. **Exp. Date**,
  **MRP (Pack)**, **Selling price (excl. GST)**, and **Strip Qty** are that same batch, using the
  accordion's formulas (`mrpPaise * (unitsPerPack ?? 1)` and `stripQuantityLabel()`). They are `—`
  when `catalogBatch` is absent. **Price** stays the product catalog price and can differ from the
  batch selling price. **GST** sits immediately before Actions. Barcode is not a column on this row.
  **Quantity** is
  `totalReceivedQuantity` — lifetime units ever added to stock (opening stock, purchases,
  adjustments in, transfers in, sale returns); **Remaining** is `availableQuantity` — units
  sellable right now (non-expired batch stock for pharmacy products, `inventory_balances` for
  retail). Both come pre-computed from `GET /v1/products`
  ([catalog.repository.ts:390](../../apps/local-server/src/infrastructure/database/repositories/catalog.repository.ts:390));
  a product with no movement history shows `—` in both columns.
- **Batch accordion** — clicking the ▸ toggle on a product row expands an inline sub-table listing
  every batch of that product with the same column set as the vendor invoice PDF and the Purchase
  Import Review screen, plus the product barcode and one extra: S No, HSN Code, Batch No., Barcode, Exp. Date, MRP (Pack),
  **Purchase price**, **Selling price (excl. GST)**, Quantity, **Strip Qty**, Amount, Taxable Amount,
  CGST %, CGST Amount, SGST %, SGST Amount, Total, **Profit**
  ([ProductsPage.tsx `BatchAccordion`](../../apps/web/src/pages/ProductsPage.tsx)).
  Selling price is the stored whole-strip ex-GST price. Profit is the same ex-GST sale minus
  purchase amount the Edit modal shows (`batchProfitLine()`). A batch whose expiry is before today
  is marked **Expired** and tinted; it stays in this table. Catalog **Remaining** still leaves that
  stock out, which is why Remaining can be lower than the quantities listed here.
  Batches are fetched once per product (`GET /v1/products/:productId/batches`) and cached in
  `batchesByProduct` state; re-expanding the same product does not refetch. **Purchase price** here
  is the batch's `purchasePricePaise` (what the pharmacy paid per unit) — this column used to be
  labeled "Sale Rate" (the same field the vendor PDF itself confusingly calls "Sale Rate"), which
  collided with the unrelated, genuinely customer-facing "Selling price" concept used elsewhere on
  this screen and in the Edit product modal below; renamed to remove that collision. **MRP (Pack)**
  renders
  `batch.mrpPaise * (batch.unitsPerPack ?? 1)` — `product_batches.mrp_paise` itself is stored per
  base unit (per tablet, matching how `build-sale-commit.ts`/`build-return-commit.ts` multiply it
  by the sold tablet count), so the column multiplies back up to the whole-strip figure its header
  promises and the vendor invoice prints. **Quantity** is the batch's raw
  base-unit (tablet) count; **Strip Qty** (`stripQuantityLabel()`) derives the equivalent whole-strip
  count from `batch.unitsPerPack` (`Math.floor(quantity / unitsPerPack)`) for purchasing decisions,
  showing any leftover loose tablets as `N + M tabs` rather than dropping them, and `—` when the
  batch has no strip pricing set (`unitsPerPack` null) — added because Quantity alone as a tablet
  count wasn't useful for deciding how many strips to reorder. Amount/Taxable/CGST/SGST/Total
  are **computed live** (`batchInvoiceLine()`) from the batch's current `quantity` ×
  `purchasePricePaise` and the product's own `gstRatePercent` split evenly into CGST/SGST — they
  are not the frozen numbers from whichever purchase invoice originally created the batch, so they
  stay correct as stock is sold or a batch's price is corrected later. A product with no batches
  shows "No batches recorded for this product yet." This table is **read-only** — there is no edit
  icon in it; use the row's own ✎ **Edit product** button above to edit a batch.
- **Edit product** modal — a single combined modal (`products.update`) that edits the product and
  every one of its batches in one Save. The modal (`.product-edit-modal` in
  [styles.css](../../apps/web/src/styles.css), width `min(680px, 100%)`) is capped at
  `calc(100vh - 48px)` and splits into three fixed regions so it never grows off-screen on a product
  with many batches: the header row (title + close ✕) stays pinned at the top, a single scrollable
  body (`.edit-modal-scroll`) holds the "Product details" fields and the "Batches" section together
  (replacing the batch section's own separate 50vh scroll area — one scrollbar, not two), and the
  error message + **Save changes** button sit in a footer (`.edit-modal-footer`, divider line above
  it) pinned at the bottom, always visible without scrolling. Each batch card has a small header row
  (`.edit-batch-row-header`) reading "Batch 1", "Batch 2", … plus the batch number, so
  cards are distinguishable at a glance on a product with several batches. The batch's live
  Amount/Taxable/CGST/SGST/Total summary (`.batch-live-totals`) is shown as a tinted strip
  (`--primary-tint`) instead of a plain dashed divider, to read as a computed result rather than
  another input row.
  - **Product fields**: Name, SKU, HSN, **Pack label**, **Default selling price ₹**, laid out as
    2-column rows (`.form-row-2` in [styles.css](../../apps/web/src/styles.css), the same class the
    batch section below already used) — Name+SKU on one row, HSN+Pack label on the next, Default
    selling price alone on the last — instead of one full-width field per row, to match the batch
    section's layout and fit more of the form on screen without scrolling. Collapses back to a single
    column under 520px. **SKU** and **Batch number** are display-only. The lot id is not sent on
    save, so a batch cannot be renamed away from the purchase and the sale that already point at it.
    **Pack label** (`products.pack_size`) is free text stored on the product (e.g. `"10 TABLET"`). The catalog column derives its leading number from the soonest sellable batch; this field itself is still the stored text. It
    is not the numeric tablets-per-strip value that drives Strip Qty. When the product has batches,
    Pack label is display-only and its leading number follows Units per pack as you type (`"10
    TABLET"` and 20 becomes `"20 TABLET"`; a label with no leading number stays as text). A product
    with no batches (retail) still types Pack label directly. **Units per pack** remains the field
    that drives strip/tablet pricing math.
    **Default selling price** (`products.selling_price_paise`) is the catalog Price column. When the
    product has batches it is display-only: a single batch shows that batch's selling price as soon
    as the modal opens, and editing any batch's selling price updates this box while you type (the
    batch you just edited wins, same as the save). Unit selling price stays disabled and keeps
    showing strip price ÷ units. A product with no batches still types this price; retail charges it
    GST-inclusive. Save sends the pack label and catalog price shown in those boxes, then writes the
    batch fields without a batch number. The batch PATCH still mirrors price and pack onto the
    product; the screen writes the shown values again afterwards so the catalog keeps the batch you
    just typed. For a pharmacy product this field is also the **fallback** `build-sale-commit.ts`
    charges when the FEFO-allocated batch isn't
    "coherent" (missing `unitsPerPack`/`unitSellingPricePaise` — see the coherent-set rule in
    `docs/BUSINESS_RULES.md`); when the batch *is* coherent, POS charges the batch's own price instead
    and this field is not used for that sale. The server still has
    `deriveUpdatedPackLabel` for a batch PATCH that changes units: it swaps only the leading numeral
    (`"10 TABLET"` + `15` → `"15 TABLET"`). The edit screen applies that same rule while you type.
  - **Batches section** — one card per batch (hidden entirely when the product has no batches, no
    empty placeholder shown), each with: Batch number, Expiry date, Purchase price ₹, MRP ₹ (whole
    strip/pack), **Selling price ₹ — this batch, whole strip/pack** (this is the price you type;
    Default selling price above follows it), Units per pack (tablets/strip, blank = not strip-priced),
    Unit selling price ₹ (per
    tablet, blank = not strip-priced), and Quantity.
    **MRP is displayed and edited as the whole-strip figure**, same convention as Selling price, even
    though `product_batches.mrp_paise` stores it per base unit (per tablet) — `toEditBatchRow()`
    multiplies by `unitsPerPack` (default 1) when prefilling the field, and `handleEditSubmit()`
    divides the entered value back down before sending `mrpPaise` to
    `PATCH .../batches/:batchId` ([ProductsPage.tsx](../../apps/web/src/pages/ProductsPage.tsx)). The
    "Selling price cannot exceed MRP" check (client, `updateBatchSchema`'s `.refine()`, and the PATCH
    route) all compare `sellingPricePaise <= mrpPaise * (unitsPerPack ?? 1)` for this reason —
    comparing the raw per-tablet `mrpPaise` against the whole-strip selling price directly was a real
    bug (fixed) that could reject a perfectly valid strip batch. **Unit selling price is always the
    strip selling price ÷ tablets per strip.** The field is `disabled`, not just `readOnly` — a
    `readOnly` number input still looks and clicks like a normal editable field (white background,
    text cursor), and a user who typed into it reasonably read the silent no-op as the field being
    broken rather than deliberately locked. `disabled` greys it out, matching every other
    non-editable control in this modal, and carries a `title` tooltip explaining it's derived.
    Changing Units per pack (or
    the strip selling price) updates that per-tablet figure; it does not change the strip
    selling price. It does change Quantity when the current tablet count is a whole number of
    strips: 100 tablets at 10 per strip is 10 strips, so 15 per strip becomes 150 tablets. Save
    posts that difference through `adjustStock()`, which is what updates the batch quantity and
    the catalog Quantity column. A count that is not a whole number of the old strip is left as
    it is. Save always sends `Math.round(sellingPricePaise / unitsPerPack)`, including when
    an older per-tablet price (a ÷10 figure after the pack was changed to 12) is still what the batch
    had stored. Clearing Units per pack also clears Unit selling price. The PATCH route applies the
    same derivation and likewise does not rewrite `sellingPricePaise` because the pack size changed.
    This matters because `hydrateProduct()`'s coherent-set rule (`docs/BUSINESS_RULES.md`) only
    surfaces a batch's strip pricing when *both* fields are non-null — a batch saved with only one
    set is silently invisible everywhere (Strip Qty, POS pricing), which is exactly what happened
    before this safety net existed (both here and server-side in the route, in case another caller
    hits the API directly). Quantity is disabled (with an explanatory line) for a user who lacks
    `inventory.adjust`.
  - **Live Amount/Taxable/CGST/SGST/Total preview per batch card**, recomputed via
    `batchInvoiceLine()` from that card's *current* Purchase price × Quantity input values (not the
    saved batch) on every keystroke — editing Quantity or Purchase price updates it immediately,
    before Save. This was added because the batch accordion's read-only figures previously only ever
    reflected the saved batch, so nothing updated while the modal was open. Editing Units per pack
    also changes this preview when it rescales Quantity, because Amount/Total are purchase price ×
    quantity.
  - **The same live preview also shows Sale Taxable Amount / Sales total (incl. GST) / Profit /
    Margin**, via `batchProfitLine()` — added so changing a batch's Selling price or Units per pack
    shows its profit impact immediately, without saving first. Reuses the identical GST-net approach
    and naming Purchase Import Review already uses (`lineSalesExGstPaise()`/`lineProfitPaise()`/
    `marginPercent()` in `purchase-line.ts`/`PurchaseImportReviewPage.tsx`): Selling price is
    GST-inclusive (MRP and Selling price must legally include tax), so Sales total is divided by
    `1 + gstRatePercent/100` to an ex-GST figure — shown as its own **Sale Taxable Amount** row,
    positioned right after the purchase block's `Total` and before `Sales total (incl. GST)`, mirroring
    the purchase side's own Amount → Taxable Amount pairing — before subtracting the already-ex-GST
    Purchase `Amount` from the same preview row — Profit is that difference, Margin is
    `Profit ÷ ex-GST sales × 100`. Same accepted tradeoff as Purchase Import Review: an identical
    typed Purchase price and Selling price is therefore always a thin loss, not an exact break-even.
    Margin shows `—` when ex-GST sales is zero. The purchase side (`batchInvoiceLine()`) and the sale
    side (`batchProfitLine()`) are computed independently off different base amounts, but both read
    the same single `gstRatePercent` stored on the product (`editTarget.gstRatePercent`) — split
    50/50 into CGST/SGST on the purchase side, used as one combined GST factor on the sale side. There
    is no separate purchase-GST% vs sale-GST% anywhere in this screen or the schema; GST rate is a
    property of the product (HSN/category), not of which side of the transaction is being shown.
  - **Fixed bug: editing Selling price or Units per pack into loss-making territory blanked the
    entire page, not just the modal.** `money()` (this file's local formatter) calls
    `formatPaise()`/`validatePaise()` (`packages/shared-utils`), which **throw** on a negative paise
    value — correct for every other figure on this screen (purchase amounts, taxes, totals), all of
    which are non-negative by construction, but Profit is legitimately allowed to go negative (a
    loss). The live preview recomputes on every keystroke, so the moment a batch's Selling
    price/Units-per-pack edit pushed Profit negative, `money(profit.profitPaise)` threw during
    render — and since `apps/web/src` has no error boundary anywhere, the uncaught error unmounted
    the whole React tree instead of just failing the modal. Fixed with a second formatter,
    `moneySigned()`, used only for the Profit row: it formats the absolute value through the normal
    `formatPaise()` and prefixes a `-` when negative, so a loss now displays as e.g. `-₹12.50`
    instead of crashing. Sales total/Amount/Total etc. keep using `money()` unchanged, since they can
    never legitimately be negative. A root-level `ErrorBoundary` was also added app-wide as a
    backstop for the next uncaught render error — see the gotcha in `.claude/CLAUDE.md` — but this
    fix is the real one; the boundary only prevents a blank page, it doesn't prevent state loss.
  - **Save** only writes what changed: `updateProduct()` always runs for the product fields; for each
    batch card, a `batchRowChanged()` check skips the API calls entirely if nothing in that card
    differs from the saved batch. A changed card issues `POST /v1/inventory/adjustments` first if its
    Quantity changed (an `IN`/`OUT` delta from the old value, audit-tracked via
    `recordStockMovement` — never a silent overwrite, and blocked client-side for a user without
    `inventory.adjust`), then `PATCH /v1/products/:productId/batches/:batchId` for the rest.
    Every batch card is validated (Selling price ≤ MRP, permission check) *before* any network call
    is made for the submission, so one invalid card blocks the whole save rather than partially
    applying some batches and not others. On success the expanded batch accordion and the catalog's
    Quantity/Remaining columns are both refetched, so the correction is visible immediately without
    navigating away — POS Checkout's own product search reads the same live
    `product_batches`/`inventory_balances` rows, so it picks up the change on its next search too, no
    separate cache to invalidate.
- **Barcode label** modal: switch between barcode and QR, download as PNG or JPG.

## Business rules and behaviour

- **"Add one product" is an import, not a create.** The single-item form serialises itself into a
  one-element JSON array and goes through the same `/v1/products/import` path
  ([ProductsPage.tsx:166](../../apps/web/src/pages/ProductsPage.tsx:166)) — so it inherits import
  semantics: an existing product+batch is topped up rather than duplicated.
- **The form's field labelled "Purchase rate (₹)" is sent on the wire as `saleRate`** — confirmed,
  not a bug: `saleRate` is a historically-named JSON field that `POST /v1/products/import`
  (`catalog.routes.ts`) maps to `purchasePricePaise` (what the supplier charged), so the on-screen
  label is correct for what the field actually becomes server-side; only the wire name is
  misleading. **Sale rate (₹)** is a separate field, sent as `sellingPrice` (optional on the wire,
  added alongside `saleRate` so older bulk-JSON imports that never set it keep working) and mapped
  to `sellingPricePaise` — what the shop actually charges the customer. Before this field existed,
  a manually-added product's selling price silently defaulted to MRP (zero margin) with no way to
  set a different sale price from this modal; it still defaults to MRP for bulk JSON/CSV/PDF
  imports that omit `sellingPrice`, only the single-item form now always sends one. The server caps
  it at MRP the same way Purchase Import Review does (`catalog.service.ts`:
  `sellingPricePaise cannot exceed mrpPaise`).
- **Delete is permanent** — `DELETE /v1/products/:id` removes the product, its batches, its stock
  ledger, and its barcodes after a `window.confirm`. Purchase-invoice lines keep their text
  snapshot and drop the product link, so the same name can be added again. A product that is
  already on a sale or a sale return is refused; those bills still point at the row.
- **File type decides the route:** `.pdf` (by MIME or extension) uploads to the PDF importer;
  anything else is read as text with `FileReader`, dropped into the paste box, and pushed through
  `parseImportText`.
- The PDF importer **skips lines with unreadable batch/expiry** — the modal says so and points at
  Purchases → Import invoice, which surfaces those rows for correction instead.
- **QR labels are deduped by `productId`** and only include result rows that came back with both a
  `productId` and a `barcode` ([ProductsPage.tsx:227](../../apps/web/src/pages/ProductsPage.tsx:227)).
- Edit sends `sku`/`hsnCode`/`packSize` as `null` when blanked, and converts the rupee price input
  with `toPaise`.
- Every successful mutation calls `refresh()`, so the table always reflects the server.

## Edge cases

- **No token → the page renders but stays empty:** `refresh`, the import handlers and the edit
  handler all return early, and `loading` never clears, so the catalog area shows
  "Loading products…" forever.
- A malformed paste throws inside `parseImportText` and is caught by the same handler as an API
  failure — the message surfaces in the modal's error line.
- `reader.onerror` sets an error and clears the spinner; `reader.onload` failures inside
  `runImport` are handled there.
- Import summaries are additive-free: starting a new import clears the previous summary, warnings
  and error.
- A product with no barcode gets `—` in the batch grid's Barcode column and no label button.

## Known gaps

- **No sort** on the catalog table — rows stay in name order. Search and paging are in place:
  one box above the table (`Medicine name, HSN, batch no or barcode`) and Previous / Next under
  it, 100 products a page, over the whole active catalog rather than a silent cap of 500. The
  heading count is the number of matches, not the length of the current page.
- Edit cannot change GST %, category, or the pharmacy/retail flag.
- `window.confirm` for delete; no undo. A product already on a sale cannot be deleted.
- The PDF importer is written against Credence Pharma invoices specifically — other suppliers are
  `TBD — needs confirmation`.
- The batch section of **Edit product** has no delete-batch action, and cannot change a batch's
  product association.
- Product-level `unitsPerPack`/`unitSellingPricePaise` (the *default* applied to new batches) are
  still not editable from any UI — `CatalogRepository.updateProduct()` and the domain
  `CreateProductInput` type already support them, but `updateProductSchema` and the
  `PATCH /v1/products/:id` route don't expose them yet. Only each batch's own value (via the
  **Edit product** modal's batch section) is editable today.
