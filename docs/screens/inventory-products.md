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
| Mount, and after every mutation | `GET /v1/products` → `listProducts()` |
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
  Name, Batch number, Expiry (date), MRP ₹, Purchase rate ₹, Sale rate ₹, Quantity (all required),
  plus optional HSN, Pack and GST % (defaulting to `12`).
- **Import purchase list** modal: drag-and-drop / browse file input
  (`.pdf,.json,.csv`) and a paste textarea pre-filled with a one-item JSON sample.
- Feedback strip: red error line, amber `parseWarnings` banner, green import summary line.
- **QR labels for imported items** panel — only after an import that returned barcodes.
- **Catalog (N)** table: an expand toggle (▸/▾), S No, Name, HSN, Pack, GST, Barcode, Price,
  Quantity, Remaining, Actions (label ▤ / edit ✎ / delete 🗑, plus the expand ▸) — a single edit icon
  per row, which opens everything for that row (product fields and all of its batches) in one modal;
  there is no second edit icon inside the expanded batch panel. Each icon shows a
  tooltip on hover or focus (Show batches, Barcode / QR label, Edit product, Delete product). **S No** is just the row's position
  in the list (not a stored id). The `Pharmacy`/`Retail` Type column shown in earlier versions of
  this screen was removed — `product.isPharmacy` is still returned by the API and still drives
  pharmacy-only behaviour elsewhere (batch/expiry handling, FEFO), it's just not displayed as its
  own column here any more. **Quantity** is
  `totalReceivedQuantity` — lifetime units ever added to stock (opening stock, purchases,
  adjustments in, transfers in, sale returns); **Remaining** is `availableQuantity` — units
  sellable right now (non-expired batch stock for pharmacy products, `inventory_balances` for
  retail). Both come pre-computed from `GET /v1/products`
  ([catalog.repository.ts:390](../../apps/local-server/src/infrastructure/database/repositories/catalog.repository.ts:390));
  a product with no movement history shows `—` in both columns.
- **Batch accordion** — clicking the ▸ toggle on a product row expands an inline sub-table listing
  every batch of that product with the same column set as the vendor invoice PDF and the Purchase
  Import Review screen, plus one extra: S No, HSN Code, Batch No., Exp. Date, MRP (Pack),
  **Purchase price**, Quantity, **Strip Qty**, Amount, Taxable Amount, CGST %, CGST Amount, SGST %,
  SGST Amount, Total ([ProductsPage.tsx `BatchAccordion`](../../apps/web/src/pages/ProductsPage.tsx)).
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
  (`.edit-batch-row-header`) reading "Batch 1", "Batch 2", … plus the batch number once typed, so
  cards are distinguishable at a glance on a product with several batches. The batch's live
  Amount/Taxable/CGST/SGST/Total summary (`.batch-live-totals`) is shown as a tinted strip
  (`--primary-tint`) instead of a plain dashed divider, to read as a computed result rather than
  another input row.
  - **Product fields**: Name, SKU, HSN, **Pack label**, **Default selling price ₹**, laid out as
    2-column rows (`.form-row-2` in [styles.css](../../apps/web/src/styles.css), the same class the
    batch section below already used) — Name+SKU on one row, HSN+Pack label on the next, Default
    selling price alone on the last — instead of one full-width field per row, to match the batch
    section's layout and fit more of the form on screen without scrolling. Collapses back to a single
    column under 520px. **Pack label** (`products.pack_size`, renamed from the earlier plain "Pack")
    is free text shown on the catalog list (e.g. `"10 TAB"`) — it is *not* the numeric
    tablets-per-strip value that drives Strip Qty/POS strip pricing, and changing it does not affect
    any batch's strip math. It commonly shows the same number as a batch's own **"Units per pack"**
    field below (e.g. both read `10`); they are two independently stored fields that typically agree
    because they were set from the same import, not one field shown twice — **Units per pack** is the
    one that actually drives strip/tablet pricing math. Editing Pack label itself never touches Units
    per pack. Saving a batch with a *changed* Units per pack goes the other direction, though: the
    PATCH handler re-derives Pack label's leading number from the new count (see "Pack label is also
    synced" below), so the two stay visually in step after a batch edit instead of only agreeing by
    coincidence. (An explanatory helper line under the field was tried and then removed at the user's
    request — this is a single-item edit modal, not a place that needs inline teaching text.)
    **Default selling price** (`products.selling_price_paise`, label changed from the earlier plain
    "Selling price" to stop it reading as a duplicate of each batch's own field below it — a short
    helper line under the field says so) is a genuinely separate stored row from each batch's own
    selling price, but it is **one-way kept in sync from whichever batch you last saved**: `PATCH
    .../batches/:batchId` ([catalog.routes.ts:340](../../apps/local-server/src/routes/catalog.routes.ts:340))
    writes the batch row, then — when the save changed that batch's Selling price or Units per pack —
    also calls `updateProduct()` with the same resolved `sellingPricePaise` /`unitsPerPack` /
    `unitSellingPricePaise`, mirroring the sync `purchases.repository.ts confirm()` already does for a
    `MATCHED` import line, so the catalog list's **Price** column (bound to this same product-level
    field) never goes stale the moment a batch is edited. Editing **Default selling price** directly
    (with no batch change) still writes only the product row, same as before. If a product has
    multiple batches, saving a non-"primary" one still overwrites the catalog-level default with
    *that* batch's price — same accepted tradeoff the import-confirm sync already has. The field
    remains the retail product's only price (retail products have no batches), and for a pharmacy
    product it's the **fallback** `build-sale-commit.ts` charges when the FEFO-allocated batch isn't
    "coherent" (missing `unitsPerPack`/`unitSellingPricePaise` — see the coherent-set rule in
    `docs/BUSINESS_RULES.md`); when the batch *is* coherent, POS charges the batch's own price instead
    and this field is not used for that sale.
    **Pack label is also synced, but only its leading number.** When a batch save changes Units per
    pack, the same PATCH handler derives a new `products.pack_size` via
    `deriveUpdatedPackLabel(existingPackSize, newUnitsPerPack)` — it swaps only the leading numeral in
    the existing label (`"10 TABLET"` + `15` → `"15 TABLET"`), keeping whatever unit word was already
    there; a label with no leading number is left untouched, and no label (`null`) stays `null`. This
    exists so the Pack label shown on the catalog list doesn't visibly disagree with the strip count
    you just changed — it does **not** make Pack label and Units per pack the same field: Pack label
    is still free text with no effect on any strip/tablet math, it just now tracks the number.
  - **Batches section** — one card per batch (hidden entirely when the product has no batches, no
    empty placeholder shown), each with: Batch number, Expiry date, Purchase price ₹, MRP ₹ (whole
    strip/pack), **Selling price ₹ — this batch, whole strip/pack** (label changed the same way, to
    make clear it's this batch's own price, independent of the product's Default selling price
    above), Units per pack (tablets/strip, blank = not strip-priced), Unit selling price ₹ (per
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
    the strip selling price) updates only that per-tablet figure; it does not change the strip
    selling price. Save always sends `Math.round(sellingPricePaise / unitsPerPack)`, including when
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
    reflected the saved batch, so nothing updated while the modal was open; editing Units per pack
    alone correctly leaves this preview unchanged, since Amount/Total are purchase price × quantity
    and don't depend on strip grouping.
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
- **Delete is a soft delete** — it PATCHes `isActive: false` after a `window.confirm`. Nothing is
  removed from the database.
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
- A product with no barcode gets `—` in the Barcode column and no label button.

## Known gaps

- **No pagination, search, sort or filter** on the catalog table — every active product renders at
  once.
- No way to reactivate a soft-deleted product, and deleted rows simply vanish from the list.
- Edit cannot change GST %, category, or the pharmacy/retail flag.
- `window.confirm` for delete; no undo.
- The PDF importer is written against Credence Pharma invoices specifically — other suppliers are
  `TBD — needs confirmation`.
- The batch section of **Edit product** has no delete-batch action, and cannot change a batch's
  product association.
- Product-level `unitsPerPack`/`unitSellingPricePaise` (the *default* applied to new batches) are
  still not editable from any UI — `CatalogRepository.updateProduct()` and the domain
  `CreateProductInput` type already support them, but `updateProductSchema` and the
  `PATCH /v1/products/:id` route don't expose them yet. Only each batch's own value (via the
  **Edit product** modal's batch section) is editable today.
