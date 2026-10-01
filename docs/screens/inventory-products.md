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
them."* and hides both Add buttons. The batch-edit ✎ button is shown to anyone with `products.update`;
if that user lacks `inventory.adjust` the modal opens but its Quantity field is disabled with an
explanatory line — every seeded role that can edit products (`role-inventory-manager`, `SUPER_ADMIN`)
already holds both permissions together, so this split only matters for a future custom role.

## Data flow

| Action | Call |
| --- | --- |
| Mount, and after every mutation | `GET /v1/products` → `listProducts()` |
| Add one product / Import pasted data / drop a `.json`/`.csv` | `POST /v1/products/import` with a `PharmacyImportLineInput[]` |
| Drop or browse a `.pdf` | `POST /v1/products/import/pdf` (multipart, field `file`) |
| Save changes in Edit | `PATCH /v1/products/:id` |
| Delete | `PATCH /v1/products/:id` with `{ isActive: false }` |
| Expand a product row (first time only, then cached) | `GET /v1/products/:productId/batches` → `listProductBatches()` |
| Save changes in Edit batch — quantity changed | `POST /v1/inventory/adjustments` → `adjustStock()`, then `PATCH /v1/products/:productId/batches/:batchId` → `updateBatch()` |
| Save changes in Edit batch — quantity unchanged | `PATCH /v1/products/:productId/batches/:batchId` → `updateBatch()` only |

Both import endpoints return a `ProductImportSummary`
(`linesProcessed / productsCreated / batchesAdded / batchesToppedUp / failed` plus a per-line
`results[]`); the PDF variant adds `parseWarnings`, `linesFound`, `linesSkipped`.

## UI structure

- Header: title, subtitle, and — with `products.create` — **Add product** and **Add product in
  JSON**.
- **Add one product** modal: Name, Batch number, Expiry (date), MRP ₹, Purchase rate ₹, Quantity
  (all required), plus optional HSN, Pack and GST % (defaulting to `12`).
- **Import purchase list** modal: drag-and-drop / browse file input
  (`.pdf,.json,.csv`) and a paste textarea pre-filled with a one-item JSON sample.
- Feedback strip: red error line, amber `parseWarnings` banner, green import summary line.
- **QR labels for imported items** panel — only after an import that returned barcodes.
- **Catalog (N)** table: an expand toggle (▸/▾), S No, Name, HSN, Pack, GST, Barcode, Price,
  Quantity, Remaining, Actions (label ▤ / edit ✎ / delete 🗑, plus the expand ▸). Each icon shows a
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
  Import Review screen, plus one extra: S No, HSN Code, Batch No., Exp. Date, MRP (Pack), Sale Rate,
  Quantity, **Strip Qty**, Amount, Taxable Amount, CGST %, CGST Amount, SGST %, SGST Amount, Total
  ([ProductsPage.tsx `BatchAccordion`](../../apps/web/src/pages/ProductsPage.tsx)). Batches are
  fetched once per product (`GET /v1/products/:productId/batches`) and cached in
  `batchesByProduct` state; re-expanding the same product does not refetch. **Sale Rate** here is
  the batch's `purchasePricePaise` (what the pharmacy paid per unit, same field the vendor PDF
  confusingly labels "Sale Rate") — not the retail selling price. **MRP (Pack)** renders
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
  shows "No batches recorded for this product yet." Each row also carries a ✎ **Edit batch**
  action (`products.update`), opening the **Edit batch** modal.
- **Edit product** modal: Name, SKU, HSN, Pack, Selling price ₹. Note **Pack** here
  (`products.pack_size`) is a free-text display label (e.g. `"10 TAB"`) — it is *not* the numeric
  tablets-per-strip value that drives Strip Qty/POS strip pricing. Changing it does not affect any
  batch's strip math; use **Edit batch**'s "Units per pack" field for that.
- **Edit batch** modal: Batch number, Expiry date, Purchase price ₹, MRP ₹ (whole strip/pack),
  Selling price ₹ (whole strip/pack), Units per pack (tablets/strip, blank = not strip-priced), Unit
  selling price ₹ (per tablet, blank = not strip-priced), and Quantity. **MRP is displayed and
  edited as the whole-strip figure**, same convention as Selling price, even though
  `product_batches.mrp_paise` stores it per base unit (per tablet) — `openEditBatch()` multiplies by
  `unitsPerPack` (default 1) when populating the field, and `handleEditBatchSubmit()` divides the
  entered value back down before sending `mrpPaise` to `PATCH .../batches/:batchId`
  ([ProductsPage.tsx](../../apps/web/src/pages/ProductsPage.tsx)). The "Selling price cannot exceed
  MRP" check (client, `updateBatchSchema`'s `.refine()`, and the PATCH route) all compare
  `sellingPricePaise <= mrpPaise * (unitsPerPack ?? 1)` for this reason — comparing the raw
  per-tablet `mrpPaise` against the whole-strip selling price directly was a real bug (fixed) that
  could reject a perfectly valid strip batch. **Unit selling price is always the strip selling
  price ÷ tablets per strip.** The field is read-only. Changing Units per pack (or the strip
  selling price) updates only that per-tablet figure; it does not change the strip selling price.
  Save always sends `Math.round(sellingPricePaise / unitsPerPack)`, including when an older
  per-tablet price (a ÷10 figure after the pack was changed to 12) is still what the batch had
  stored. Clearing Units per pack also clears Unit selling price. The PATCH route applies the
  same derivation and likewise does not rewrite `sellingPricePaise` because the pack size
  changed. This matters because `hydrateProduct()`'s coherent-set rule
  (`docs/BUSINESS_RULES.md`) only surfaces a batch's strip pricing when *both* fields are non-null —
  a batch saved with only one set is silently invisible everywhere (Strip Qty, POS pricing), which
  is exactly what happened before this safety net existed (both here and server-side in the route,
  in case another caller hits the API directly). Quantity is disabled (with an explanatory
  line) for a user who lacks `inventory.adjust`. Save issues up to two calls: if Quantity changed,
  `POST /v1/inventory/adjustments` first (an `IN`/`OUT` delta from the old value, audit-tracked via
  `recordStockMovement` — never a silent overwrite), then `PATCH
  /v1/products/:productId/batches/:batchId` for the rest. On success both the expanded batch
  accordion and the catalog's Quantity/Remaining columns are refetched, so the correction is visible
  immediately without navigating away — POS Checkout's own product search reads the same live
  `product_batches`/`inventory_balances` rows, so it picks up the change on its next search too, no
  separate cache to invalidate. Client-side and server-side both reject Selling price > MRP.
- **Barcode label** modal: switch between barcode and QR, download as PNG or JPG.

## Business rules and behaviour

- **"Add one product" is an import, not a create.** The single-item form serialises itself into a
  one-element JSON array and goes through the same `/v1/products/import` path
  ([ProductsPage.tsx:166](../../apps/web/src/pages/ProductsPage.tsx:166)) — so it inherits import
  semantics: an existing product+batch is topped up rather than duplicated.
- The form's field labelled **"Purchase rate (₹)"** is sent as `saleRate`
  ([ProductsPage.tsx:172](../../apps/web/src/pages/ProductsPage.tsx:172)). The label and the wire
  name disagree — `TBD — needs confirmation` which one reflects the intended meaning.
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
- **Edit batch** has no delete-batch action, and cannot change a batch's product association.
- Product-level `unitsPerPack`/`unitSellingPricePaise` (the *default* applied to new batches) are
  still not editable from any UI — `CatalogRepository.updateProduct()` and the domain
  `CreateProductInput` type already support them, but `updateProductSchema`, the
  `PATCH /v1/products/:id` route, and the **Edit product** modal don't expose them yet. Only the
  per-batch value (via **Edit batch**) is editable today.
