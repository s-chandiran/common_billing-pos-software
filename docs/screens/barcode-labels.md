# Barcode Labels

Print shelf stickers for in-stock batches. Each sticker names one batch — product, batch number,
expiry, MRP — and carries that batch’s own barcode. Scanning the sticker at POS Checkout adds
that batch, not the earliest expiry.

**Source:** [BarcodeLabelsPage.tsx](../../apps/web/src/pages/BarcodeLabelsPage.tsx)

## Entry and exit

- `AppView = 'barcode-labels'`. Top-nav entry **Barcode Labels**, after Inventory, shown when the
  user has `products.view` or `products.create` ([AppShell.tsx](../../apps/web/src/components/AppShell.tsx)).
- Self-contained. Nothing on it navigates to another screen.

## Permissions

| Capability | UI flag | API guard |
| --- | --- | --- |
| Open the screen and load batches | nav gate above | `authorize('products.view')` on `GET /v1/products/label-batches` |
| Print Labels | **Print Labels** | `authorize('products.view')` on `POST /v1/products/label-batches` |

A cashier who can sell but cannot view products does not see this screen. Scanning a sticker
that was already printed uses `sales.create` on `GET /v1/products/search`, the same gate as any
other barcode.

## Data flow

| Action | Call |
| --- | --- |
| Open the screen | `GET /v1/products/label-batches` → `listLabelBatches()`. Read-only. `labelBarcode` is null until that batch has been printed |
| Search | Filters the loaded rows in the browser (product name or batch number). A typed search does not reset label counts |
| Print Labels | `POST /v1/products/label-batches` with `{ batchIds }` for the selected rows only → `assignLabelBarcodes()`. The page stores the returned codes, draws those barcodes, shows the sticker sheet under the table, then calls `window.print()` |

The list row is `{ productId, productName, batchId, batchNumber, expiryDate, mrpPaise, unitsPerPack, quantity, labelBarcode }`.
`mrpPaise` is per tablet, the same value stored on `product_batches`. The print response is `{ batchId, labelBarcode }[]`.

## What the screen shows

- Search box, a running “Selected: N batches · M labels” count, and **Print Labels**
- Table: checkbox, product, batch, expiry (`MM/YYYY`), pack MRP, stock packs, labels.
  `table-card-mobile` with a `data-label` on each cell
- The sticker sheet appears under the table only after **Print Labels**

A sticker is a small bordered table: medicine name, then `B.No` and `Exp`, a CODE128 of
`labelBarcode` (drawn with the existing `JsBarcode` path), and pack MRP. Borders are black on
white. The barcode image is drawn once per printed batch and repeated.
There is no TEST mark and no PNG/JPG download. Those stay on the Products screen’s single-label modal.

## Business rules

- The list is every batch in the shop with `quantity > 0` on an active product. It is not limited
  to one purchase.
- Stock packs = `ceil(quantity / unitsPerPack)` when a strip size is set, otherwise `quantity`.
  The Labels box starts at that count, can be lowered, and cannot go above it. `0` drops the row
  from the sheet. Checking the box again restores the pack count.
- Pack MRP on the sticker is `mrpPaise * (unitsPerPack || 1)`.
- **Print Labels** assigns `label_barcode` (`NXB` + 6 digits) only to the selected batches that
  do not already have one. Opening the screen does not write codes. A batch left unchecked is
  not assigned a code. A batch that already has a code is returned unchanged. The code is not
  written into `product_barcodes`. A batch id that is not in this shop is `404`.
- Product EAN generation and the purchase-review QR labels are unchanged.

## Scanning the sticker

`GET /v1/products/search?barcode=` checks `label_barcode` before product barcodes and QR codes.
A hit returns `pinnedBatchId`. The cart keeps that batch as its own line (two batches of one
product do not merge, and a pinned line does not merge with a normal line of the same product).
Charge sends `batchId` only for a pinned line. The sale allocates only that batch and stamps its
MRP; the charged price is still that batch’s permitted selling price. A normal product-barcode
scan sends no `batchId` and still uses earliest-expiry.

See [pos-checkout.md](pos-checkout.md) and `docs/BUSINESS_RULES.md` § FEFO.

## Edge cases

- No in-stock batches: the table says so and Print Labels stays disabled.
- A search hides rows but does not unselect them. Print includes every selected batch, including
  ones the current search is hiding.
- An expired batch with quantity still on hand can be listed and labeled. Its scan reports no
  sellable quantity (`availableQuantity` is 0 once the expiry date is past), and a sale that
  still sends that `batchId` fails with `PRODUCT_EXPIRED` rather than moving to another batch.
- Assigning a code retries on collision with another label code, a product barcode, or a QR code.
  Creating a product barcode that equals an existing label code is rejected as a duplicate barcode.
