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
| Open the screen and load batches | nav gate above | `authorize('products.view')` on `POST /v1/products/label-batches` |

A cashier who can sell but cannot view products does not see this screen. Scanning a sticker
that was already printed uses `sales.create` on `GET /v1/products/search`, the same gate as any
other barcode.

## Data flow

| Action | Call |
| --- | --- |
| Open the screen | `POST /v1/products/label-batches` with `{}` → `prepareLabelBatches()` |
| Search | Filters the loaded rows in the browser (product name or batch number). The API also accepts `q`, which the page does not send, so a typed search does not reset label counts |
| Print Labels | `window.print()`. No extra request |

The response row is `{ productId, productName, batchId, batchNumber, expiryDate, mrpPaise, unitsPerPack, quantity, labelBarcode }`.
`mrpPaise` is per tablet, the same value stored on `product_batches`.

## What the screen shows

- Search box, a running “Selected: N batches · M labels” count, and **Print Labels**
- Table: checkbox, product, batch, expiry (`MM/YYYY`), pack MRP, stock packs, labels.
  `table-card-mobile` with a `data-label` on each cell
- A preview under the table of every sticker that will print

A sticker shows the product name, `B.No`, `Exp`, a CODE128 of `labelBarcode` (drawn with the
existing `JsBarcode` path), and pack MRP. The barcode image is drawn once per batch and repeated.
There is no TEST mark and no PNG/JPG download. Those stay on the Products screen’s single-label modal.

## Business rules

- The list is every batch in the shop with `quantity > 0` on an active product. It is not limited
  to one purchase.
- Stock packs = `ceil(quantity / unitsPerPack)` when a strip size is set, otherwise `quantity`.
  The Labels box starts at that count, can be lowered, and cannot go above it. `0` drops the row
  from the sheet. Checking the box again restores the pack count.
- Pack MRP on the sticker is `mrpPaise * (unitsPerPack || 1)`.
- Opening the screen assigns `label_barcode` (`NXB` + 6 digits) to any listed batch that does not
  have one. A later open only reads. The code is not written into `product_barcodes`.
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
