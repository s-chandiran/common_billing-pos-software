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

Without `products.create` the page renders the line *"Your role can view products but cannot import
them."* and hides both Add buttons.

## Data flow

| Action | Call |
| --- | --- |
| Mount, and after every mutation | `GET /v1/products` → `listProducts()` |
| Add one product / Import pasted data / drop a `.json`/`.csv` | `POST /v1/products/import` with a `PharmacyImportLineInput[]` |
| Drop or browse a `.pdf` | `POST /v1/products/import/pdf` (multipart, field `file`) |
| Save changes in Edit | `PATCH /v1/products/:id` |
| Delete | `PATCH /v1/products/:id` with `{ isActive: false }` |
| Expand a product row (first time only, then cached) | `GET /v1/products/:productId/batches` → `listProductBatches()` |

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
  Quantity, Remaining, Actions (label ▤ / edit ✎ / delete 🗑). **S No** is just the row's position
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
  Import Review screen: S No, HSN Code, Batch No., Exp. Date, MRP (Pack), Sale Rate, Quantity,
  Amount, Taxable Amount, CGST %, CGST Amount, SGST %, SGST Amount, Total
  ([ProductsPage.tsx `BatchAccordion`](../../apps/web/src/pages/ProductsPage.tsx)). Batches are
  fetched once per product (`GET /v1/products/:productId/batches`) and cached in
  `batchesByProduct` state; re-expanding the same product does not refetch. **Sale Rate** here is
  the batch's `purchasePricePaise` (what the pharmacy paid per unit, same field the vendor PDF
  confusingly labels "Sale Rate") — not the retail selling price. Amount/Taxable/CGST/SGST/Total
  are **computed live** (`batchInvoiceLine()`) from the batch's current `quantity` ×
  `purchasePricePaise` and the product's own `gstRatePercent` split evenly into CGST/SGST — they
  are not the frozen numbers from whichever purchase invoice originally created the batch, so they
  stay correct as stock is sold or a batch's price is corrected later. A product with no batches
  shows "No batches recorded for this product yet."
- **Edit product** modal: Name, SKU, HSN, Pack, Selling price ₹.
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
