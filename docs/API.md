# API

Base URL (dev): `http://127.0.0.1:3000`. All routes are versioned under `/v1` except the root health check.

**Source of truth:** this document is derived directly from the route files in `apps/local-server/src/routes/*.routes.ts` (`auth`, `catalog`, `purchases`, `inventory`, `sales`, `reports`, `backup`, `qr`, `health`), cross-checked against `packages/shared-validation/src/index.ts` for request shapes. Where the old per-module docs and the route code disagreed, the route code won.

## Response envelope

### Success

```json
{ "success": true, "data": { }, "requestId": "uuid" }
```

### Error

```json
{ "success": false, "error": { "code": "INSUFFICIENT_STOCK", "message": "..." }, "requestId": "uuid" }
```

Every response includes `requestId` (Fastify `genReqId` / `request.id`). See `BUSINESS_RULES.md` for the full error code → HTTP status table.

## Shop scoping

Every authenticated business route operates on the caller's own shop, taken from the access token via
`requireShopId(request)` — never from a query, body or path parameter. A row id belonging to another
pharmacy is therefore indistinguishable from one that does not exist: those routes answer
`404 NOT_FOUND`, never the other shop's data. See `BUSINESS_RULES.md` § Multi-tenancy and licensing.

## Health

| Method | Path | Auth | Notes |
|--------|------|------|-------|
| GET | `/health` | Public | Liveness. `{ status, database: { readable, writable, ... }, timestamp }`, HTTP 200/503 |
| GET | `/v1/health` | Public | Same check, wrapped in the standard envelope |

## Auth (`auth.routes.ts`)

| Method | Path | Auth | Body / Query | Notes |
|--------|------|------|---------------|-------|
| POST | `/v1/auth/login` | Public | `{ tenantCode?, username, password }` (`loginSchema`) | Returns `{ accessToken, refreshToken, expiresInSeconds, user, tenant, shop, terminal, licenseWarning? }` via `AuthService.login` |
| POST | `/v1/auth/refresh` | Public | `{ refreshToken }` | Looks up session by hashed token, rejects if revoked/expired, issues new access token |
| POST | `/v1/auth/logout` | Public (requires refresh token) | `{ refreshToken }` | Revokes the session; returns `{ loggedOut: true }` |
| GET | `/v1/settings` | Bearer + `settings.view` | — | Returns shop settings for the authenticated user's shop (includes `logoPath` and the complete `receiptHeader` print config) |
| PUT | `/v1/settings` | Bearer + `settings.update` | `updateShopSettingsSchema` (see below) | Updates shop settings; `404` if shop not found |
| POST | `/v1/settings/logo` | Bearer + `settings.update` | Multipart field `file` (PNG/JPEG/WEBP/SVG, ≤10MB) | Stores the shop logo to disk, replaces any previous logo file, returns updated shop settings |
| GET | `/v1/settings/logo` | Bearer + `settings.view` | — | Streams the raw logo image bytes with the correct `Content-Type`; `404` if no logo is set |
| GET | `/v1/auth/me` | Bearer (any authenticated user) | — | Debug/probe route — returns `request.auth` (decoded JWT claims) |

`updateShopSettingsSchema`:

```typescript
{
  name?: string,            // 1-200 chars
  address?: string | null,  // max 500
  phone?: string | null,    // max 30
  gstNumber?: string | null,        // max 30
  drugLicenseNumber?: string | null,// max 100
  invoicePrefix?: string,   // 1-20 chars
  receiptHeader?: {         // print-header config; merged over the stored value
    tagline?: string | null,        // max 120
    email?: string | null,          // max 200
    website?: string | null,        // max 200
    documentTitle?: string | null,  // max 60,  default "TAX INVOICE"
    footerNote?: string | null,     // max 200, default "Thank You! Visit Again."
    alignment?: 'left' | 'center',  // default 'center'
    showLogo?: boolean, showAddress?: boolean, showPhone?: boolean,
    showEmail?: boolean, showWebsite?: boolean, showGst?: boolean,
    showDrugLicense?: boolean, showPatientBlock?: boolean, // all default true
  },
}
```

`receiptHeader` is a partial patch: only the keys sent are changed, the rest keep their stored
value. `GET /v1/settings` always returns it **complete** (defaults filled in), even for a shop that
has never saved one. It is stored as JSON in `shops.receipt_header_json` (migration `024`) and is
read by all three receipt renderers — `GET /v1/sales/:id/invoice.pdf`,
`GET /v1/sales/:id/invoice.html` and `GET /v1/sales/:id/receipt.html` — via `loadInvoiceView()` in
`sales.routes.ts`.

Login/session model: short-lived JWT access token in `Authorization: Bearer`; long-lived refresh token stored **hashed** (SHA-256) in `sessions`, not JWT-only. Argon2 password hashing (`@node-rs/argon2`). Session revocation checked on every authenticated request via `isSessionRevoked()`.

Shop and terminal identity both come from the access token, never from a constant:

- `requireShopId(request)` returns `request.auth.shopId`, or `401`. There is no default shop id.
- `requireTerminalId(request)` returns `request.auth.terminalId`, or `409 NO_ACTIVE_TERMINAL` when
  the caller's shop has no active terminal. There is no default terminal id.

`terminalId` is resolved once at login by `AuthService.login()` via
`TerminalRepository.findDefaultTerminalForShop(user.shopId)` — the shop's oldest active terminal —
then stored on the `sessions` row and carried in the JWT. `POST /v1/auth/refresh` re-signs the token
from `sessions.terminal_id`, so it stays stable for the life of the session. `POST /v1/auth/login`
returns the resolved terminal as `terminal: { id, name } | null`.

## Catalog (`catalog.routes.ts`)

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/v1/categories` | `products.view` | List categories for the shop |
| POST | `/v1/categories` | `products.create` | `{ name, parentId? }` (`createCategorySchema`). `201` |
| GET | `/v1/products` | `products.view` | List all products for the shop |
| GET | `/v1/products/search` | `sales.create` | Query `{ q?, barcode?, limit? }` (`productSearchSchema`) — requires `q` or `barcode`, else `400 VALIDATION_ERROR` |
| GET | `/v1/products/:id` | `products.view` | Single product |
| POST | `/v1/products` | `products.create` | See `createProductSchema` below. `201` |
| PATCH | `/v1/products/:id` | `products.update` | Partial update (`updateProductSchema` = `createProductSchema.partial()`) — only `name`, `sku`, `categoryId`, `sellingPricePaise`, `gstRatePercent` are currently wired to the repository patch |
| GET | `/v1/products/:productId/batches` | `products.view` | List batches for a product |
| POST | `/v1/products/:productId/batches` | `products.create` | See `createBatchSchema` below. `201` |

`createProductSchema`:

```typescript
{
  categoryId?: string | null,      // uuid
  name: string,                    // 1-300 chars
  sku?: string | null,             // max 100
  sellingPricePaise: number,       // integer, >= 0
  barcodes?: string[],
  isPharmacy?: boolean,
  gstRatePercent?: number,         // 0-100
  medicine?: {
    genericName?: string | null,
    manufacturer?: string | null,
    composition?: string | null,
    prescriptionRequired?: boolean,  // default false
    drugSchedule?: 'NONE' | 'H' | 'H1' | 'X',  // default 'NONE'
  }
}
```

`createBatchSchema`:

```typescript
{
  batchNumber: string,          // 1-100 chars
  expiryDate: string,           // YYYY-MM-DD
  purchasePricePaise: number,   // integer, >= 0
  sellingPricePaise: number,    // integer, >= 0
  mrpPaise: number,             // integer, >= 0
  quantity: number,             // integer, >= 0
}
// refine: sellingPricePaise <= mrpPaise, else 400 on field sellingPricePaise
```

Expiry date is validated against "today" by `validateBatchExpiryDate` (from `domain-pharmacy`) at batch creation — past dates rejected with `400 VALIDATION_ERROR`.

**Not documented in the old per-module docs but present in code:** `GET /v1/products` (list all), `PATCH` field-level whitelist, `gstRatePercent` on products/batches.

## Customers (`customers.routes.ts`)

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/v1/customers` | `customers.view` | `customerSearchSchema` query. Active customers only unless `includeInactive=true`. Ordered by name |
| GET | `/v1/customers/:id` | `customers.view` | `404 NOT_FOUND` when missing. Returns inactive customers too |
| POST | `/v1/customers` | `customers.create` | `createCustomerSchema`. `201`. Duplicate phone → `409 CONFLICT` |
| PATCH | `/v1/customers/:id` | `customers.create` | `updateCustomerSchema`, field-level whitelist. Duplicate phone → `409 CONFLICT` |
| DELETE | `/v1/customers/:id` | `customers.create` | **Soft delete** — sets `is_active = 0` and returns the updated customer. Nothing is removed |

`customerSearchSchema`: `{ q?: string(≤100), limit?: int 1..500, includeInactive?: 'true'|'false' }`
— `q` is a `LIKE %q%` across `name`, `phone` and `email`. `limit` defaults to 200, capped at 500.

`createCustomerSchema`:

```
{
  name: string,                  // 1..255, required
  phone: string,                 // 1..32, required
  email?: string|null,           // valid email, ≤255, or '' (stored as NULL)
  age?: number|null,             // integer 0..150
  address?: string|null,         // ≤500
  gender?: 'M'|'F'|'O'|null,     // "sex code" — see migration 025_customers_gender.sql
}
```

`updateCustomerSchema` is `createCustomerSchema.partial()` plus `isActive?: boolean` — so `PATCH` may
still omit or clear `phone`; only `POST /v1/customers` requires it. `CustomersService.createCustomer`
re-checks both `name` and `phone` server-side (throws `VALIDATION_ERROR` if phone normalizes to
empty), so the requirement holds even if a caller bypasses the Zod schema.

Writes use `customers.create` rather than a `customers.update` permission — no such code is seeded,
and `seed.ts` only inserts permissions when the `roles` table is empty, so a new code would never
reach an existing database's `CASHIER` role. See `docs/screens/customers.md` § Known gaps.

Every optional string is trimmed and stored as `NULL` when blank; email is lower-cased. Phone is
normalized to digits and `+` before the duplicate check, so `98765 43210` and `9876543210` collide.
The check only considers **active** customers, and an update never collides with its own row.

## Inventory (`inventory.routes.ts`)

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/v1/inventory/stock` | `inventory.view` | Full stock list for the shop |
| GET | `/v1/inventory/products/:productId/movements` | `inventory.view` | Movement history for a product. `404 NOT_FOUND` if the product is not in the caller's shop |
| POST | `/v1/inventory/opening-stock` | `inventory.adjust` | `openingStockSchema`. `201`. One opening stock per product — second attempt returns `409 CONFLICT` |
| POST | `/v1/inventory/adjustments` | `inventory.adjust` | `adjustmentSchema`. `201`. `OUT` direction rejects if result would be negative (`422 INSUFFICIENT_STOCK`) |
| GET | `/v1/inventory/products/:productId/reconcile` | `inventory.view` | Ledger vs. projection reconciliation for a product. `404 NOT_FOUND` if the product is not in the caller's shop |

`openingStockSchema`: `{ productId: uuid, quantity: int > 0, batchId?: uuid|null, notes?: string|null }`

`adjustmentSchema`: `{ productId: uuid, direction: 'IN'|'OUT', quantity: int > 0, batchId?: uuid|null, notes?: string|null }`

Both `createdBy` on the movement come from the authenticated user (`request.auth.sub`), not the request body.

## Sales (`sales.routes.ts`)

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/v1/sales` | `sales.view` | Paginated bill list for the Sales screen. Query per `saleSearchSchema` below |
| POST | `/v1/sales` | `sales.create` | See `createSaleSchema` below. `201` |
| GET | `/v1/sales/:id/invoice.pdf` | `sales.view` | Streams a GST-compliant A4 PDF invoice (`application/pdf`). `Content-Disposition: inline` by default; `?download=1` switches it to `attachment` |
| GET | `/v1/sales/:id/invoice.html` | `sales.view` | The same A4 invoice as a standalone HTML document (`text/html`) — what the POS/Sales **Print** button prints. Does **not** print itself — the caller triggers `print()` |
| GET | `/v1/sales/:id/receipt.html` | `sales.view` | The same invoice as a standalone 80mm thermal-roll HTML document (`text/html`), for roll printers. Does **not** print itself. No UI button points at it since Print moved to `invoice.html` |
| POST | `/v1/sales/:id/returns` | `sales.return` | Partial or full return. See `createReturnSchema` below. `201` |
| POST | `/v1/sales/:id/void` | `sales.void` | Full reversal of a completed sale. See `voidSaleSchema` below. `201` |

`saleSearchSchema` (query string of `GET /v1/sales`):

```typescript
{
  q?: string,        // max 100 — LIKE match on invoice_number OR patient_name
  from?: string,     // 'YYYY-MM-DD', inclusive lower bound on created_at
  to?: string,       // 'YYYY-MM-DD', inclusive — padded to T23:59:59.999Z server-side
  status?: 'COMPLETED' | 'CANCELLED' | 'VOID',
  page?: number,     // default 1
  pageSize?: number, // default 25, max 200
}
```

Response `data`:

```typescript
{
  items: [{
    id: string,
    invoiceNumber: string,
    status: 'COMPLETED' | 'CANCELLED' | 'VOID',
    createdAt: string,          // ISO
    totalPaise: number,
    patientName: string | null,
    doctorName: string | null,
    itemCount: number,          // COUNT of sale_items
    paymentMethods: string[],   // DISTINCT payments.method for the sale
  }],
  page: number, pageSize: number, total: number,
}
```

Rows are ordered `created_at DESC, id DESC` and every clause is anchored on `shop_id = ?`
(`SqliteSalesRepository.listSales`).

`createSaleSchema`:

```typescript
{
  clientTransactionId: string,   // uuid, idempotency key
  customerId?: string,           // uuid — accepted but currently IGNORED by SalesService (no customer linking wired)
  items: [{
    productId: string,           // uuid
    quantity: number,            // integer, > 0
    unitPricePaise?: number,     // integer, >= 0 — override, requires appropriate permission in principle (see BUSINESS_RULES.md)
    discountPaise?: number,      // integer, >= 0
  }],                             // min 1 item
  payments: [{ method: 'CASH'|'CARD'|'UPI', amountPaise: number }],  // min 1
  notes?: string,                 // max 500
  doctorName?: string | null,     // max 200
  patientName?: string | null,    // max 200
  patientAge?: number | null,     // 0-150
  patientAddress?: string | null, // max 500
  patientPhone?: string | null,   // max 30
}
```

Sale commit transaction (inside `BEGIN IMMEDIATE`): 1) insert/check idempotency row, 2) load fresh product/batch data, 3) `buildSaleCommit()` — pricing, FEFO allocation, GST computation, payment validation, 4) bump `invoice_sequences` for today, 5) insert `sales`/`sale_items`/`payments`, 6) record `SALE` stock movements, 7) cache response JSON on the idempotency row.

Idempotency behavior:

| Scenario | Response |
|----------|----------|
| New `clientTransactionId` | `201` — sale created |
| Same ID + same body (SHA-256 hash match) | `201` — cached result returned |
| Same ID + different body | `409` — `DUPLICATE_TRANSACTION` |

Invoice format: `{prefix}-{YYYYMMDD}-{NNN}` (e.g. `INV-20260830-001`) — `prefix` from `shops.invoice_prefix` (default `INV`), `NNN` a daily counter per shop per date, zero-padded to 3 digits, assigned atomically in the same transaction as the sale insert.

**Not implemented:** `GET /v1/sales/:id` (fetch one sale as JSON — the two receipt routes are still the only per-sale reads, so the Sales screen can list and reprint a bill but cannot show its line items in the UI). No UI exists yet for returns/void (API only — see `tasks/task-013.md`).

**Present in code but absent from the old docs:** `GET /v1/sales/:id/invoice.pdf` — a full GST invoice PDF generator (`buildInvoicePdf`, `apps/local-server/src/infrastructure/pdf/invoice-pdf.ts`) using shop GST/address/phone/drug-license settings, patient/doctor fields, and per-line MRP/CGST/SGST breakdown.

The PDF's item table prints the **full** medicine name: Medicine Name is the only flexible column, the ten fixed columns are trimmed to their widest realistic value, the table renders at 8pt, and `wrappableName()` seeds zero-width spaces into any unbroken token longer than 16 characters so pdfmake (which otherwise wraps only on whitespace) can break it inside the cell instead of overflowing into the HSN column. Long names wrap onto extra lines rather than being clipped or abbreviated.

All three receipt routes build their view of the sale through one shared `loadInvoiceView()` helper in `sales.routes.ts`, so they can never disagree on totals, patient fields, or the shop header. The renderers are `buildInvoicePdf` (`infrastructure/pdf/invoice-pdf.ts`, A4 PDF), `buildInvoiceHtml` (`infrastructure/receipt/invoice-html.ts`, the A4 HTML twin the Print button uses) and `buildReceiptHtml` (`infrastructure/receipt/receipt-html.ts`, 80mm roll). Both HTML renderers escape every operator-entered value because the web app injects the document into a same-origin iframe. The header identity lines the two A4 renderers print (`Store Address : … CONTACT NO:-…`, `Drug License Number : …, GST : …`) come from one shared `buildHeaderLines()` in `infrastructure/receipt/header-config.ts`, so the PDF and the printed page cannot drift.

`createReturnSchema`:

```typescript
{
  clientTransactionId: string,   // uuid, idempotency key (same discipline as sale creation)
  items: [{
    saleItemId: string,          // uuid, must belong to the sale in the URL
    quantity: number,            // integer, > 0, capped at (original qty - already returned)
  }],                             // min 1 item
  reason?: string | null,         // max 500
}
```

`voidSaleSchema`:

```typescript
{
  clientTransactionId: string,   // uuid, idempotency key
  reason?: string | null,         // max 500
}
```

Return transaction: row-locks the `sales` row and all its `sale_items` (`FOR UPDATE`), rejects if `sales.status != 'COMPLETED'`, prorates each returned unit's tax/MRP from the original line's per-unit amounts, restocks the **original batch** per line (`SALE_RETURN` stock movement), and sets `sales.status = 'CANCELLED'` only once every line is fully returned (across this and prior returns) — otherwise the sale stays `COMPLETED` with a linked `sale_returns` record. Returns share the sale-creation idempotency mechanism (`idempotency_records`, keyed by `clientTransactionId`).

Void transaction: row-locks the `sales` row, rejects if `status != 'COMPLETED'`, reverses every line's stock via `SALE_RETURN` movements (`reference_type = 'SALE_VOID'` — there's no dedicated `VOID` movement type in the enum), and sets `sales.status = 'VOID'`. One void per sale (`sale_voids.sale_id` is unique).

Return/void document numbers: `{prefix}-CN-{YYYYMMDD}-{NNN}` (returns) / `{prefix}-VD-{YYYYMMDD}-{NNN}` (voids), from their own `return_sequences` table (keyed by shop + document type + date) — independent of the sales invoice sequence, so returns/voids never create gaps in invoice numbering.

Both endpoints require a manager-level permission (`sales.return` / `sales.void`) not granted to the seeded `CASHIER` role — only `SUPER_ADMIN` has them by default.

## Reports (`reports.routes.ts`)

| Method | Path | Permission | Query | Notes |
|--------|------|------------|-------|-------|
| GET | `/v1/reports/daily-sales` | `reports.view` | `{ date: YYYY-MM-DD }` | Daily sales report |
| GET | `/v1/reports/sales-summary` | `reports.view` | `{ from: YYYY-MM-DD, to: YYYY-MM-DD }` | Sales summary over a range |
| GET | `/v1/reports/inventory` | `reports.view` | — | Inventory report |

## Backup (`backup.routes.ts`)

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/v1/backups` | `backups.create` | Lists backups for the shop (`toPublicBackup` shape — omits internal fields) |
| POST | `/v1/backups` | `backups.create` | Creates a backup (`PRAGMA wal_checkpoint(TRUNCATE)` → copy → SHA-256 checksum). `201` |
| POST | `/v1/backups/:id/verify` | `backups.create` | Verifies checksum + readability; updates `verified_at` |

Public backup shape: `{ id, filename, fileSizeBytes, checksumSha256, status, verifiedAt, createdBy, createdAt }`.

**Not implemented:** `POST /v1/backups/:id/restore` (`backups.restore` permission is seeded and reserved for it).

## QR (`qr.routes.ts`)

Not present in the original docs set at all — discovered directly from route code.

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/v1/products/:id/qr` | `products.view` | Generates a signed, time-scoped QR view token and returns `{ viewUrl, qrDataUrl }` (data-URL PNG) |
| GET | `/v1/products/qr-view/:id` | Public + `token` query param | Renders a minimal HTML stock-lookup page for the product (name, SKU, barcode, current quantity), guarded by `verifyQrViewToken` |

The `qr-view` page is intended for scanning a printed QR code (e.g. on a shelf label) to check live stock without authenticating — the token is shop/product-scoped and time-limited.

## Purchases (`purchases.routes.ts`)

Credence Pharma PDF import. Permission: `purchases.create` on every route. Uploaded PDFs are stored under `PURCHASE_INVOICE_DIR` (default `./data/purchase-invoices`). Stock is not changed until confirm.

| Method | Path | Notes |
|--------|------|-------|
| POST | `/v1/purchases/import/upload` | `multipart/form-data` field `file` (PDF ≤ 10MB). Parses the invoice, exact-name matches products, inserts status `REVIEW`. `201`. Duplicate `(supplier_name, bill_no)` → `409 CONFLICT`. |
| GET | `/v1/purchases/import` | Paginated history of imported invoices for the shop, newest first. Query `page` (default `1`), `pageSize` (default `10`, capped at `100`). Returns `{ items: PurchaseInvoiceSummary[], page, pageSize, total }`, where each summary is `id`, `billNo`, `billDate`, `supplierName`, `fileName`, `status`, `totalItems`, `grandTotalPaise`, `createdAt`, `confirmedAt`, `failedReason` — no line items. |
| GET | `/v1/purchases/import/:id` | Invoice + line items + match candidates. Each item also carries a read-only catalog snapshot: `productSku`, `productCategoryId`, `productSellingPricePaise`, `productIsActive`, `productIsPharmacy`, `productGstRatePercent`, `productHsnCode`, `productPackLabel`, `productCatalogName` (all `null` while the row is `UNMATCHED`/`SKIPPED`), plus `barcodeId` / `qrcodeId` — live FK ids into `product_barcodes` / `product_qrcodes`, not value snapshots (`qrcodeId` is always `null` today; nothing writes QR codes yet). |
| PUT | `/v1/purchases/import/:id/items` | Bulk edit while status is `REVIEW`. Body `{ items: updatePurchaseInvoiceItemSchema[] }`. The `product*` snapshot fields are **server-derived and rejected as input** — they are re-derived from `productId` on every write, and cleared when a row stops being matched. |
| POST | `/v1/purchases/import/:id/confirm` | One MySQL transaction: create NEW products, dedupe batches, `stock_movements` type `PURCHASE`, status `CONFIRMED`. Rejects if any item is still `UNMATCHED` or `REVIEW_REQUIRED`, or missing pack/unit/cost. |

Upload success data: `{ importId, billNo, billDate, supplierName, itemCount, validationWarnings, matchSummary }`.

Confirm success data: `{ productsCreated, batchesCreated, batchesUpdated, unitsAdded }`.

Product matching is exact after case-insensitive whitespace collapse. Zero matches stay `UNMATCHED`; multiple matches stay `UNMATCHED` with `matchCandidates` — never auto-created.

## Permission reference

See `BUSINESS_RULES.md` for the full permission catalog and role mapping.

## Error codes

See `BUSINESS_RULES.md` § Error Handling for the full code → HTTP status table (`VALIDATION_ERROR`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `INSUFFICIENT_STOCK`, `PRODUCT_EXPIRED`, `DUPLICATE_TRANSACTION`, `INTERNAL_ERROR`, etc.).
