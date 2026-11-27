# Business Rules

Domain rules, validation, role/permission logic, and error handling per module. For request/response shapes see `API.md`; for schema/constraints see `DATABASE.md`.

## Authorization & Security

### Auth model

- Short-lived access tokens (JWT) in `Authorization: Bearer` header
- Long-lived refresh tokens stored **hashed** (SHA-256) in `sessions` — never JWT-only, never plaintext
- Argon2 password hashing via `@node-rs/argon2` (`memoryCost: 19456`)
- Session revocation checked on every authenticated request; the same check records `sessions.last_used_at` (throttled to once a minute per session) — that timestamp is what the single-active-login rule below reads

### Login flow

```
POST /v1/auth/login
  → verify password (Argon2)
  → one active login per account: any non-revoked, unexpired session used within the last
    15 min → 409 ALREADY_LOGGED_IN; older ones are revoked first (vendor SYSTEM tenant exempt)
  → create session row (hashed refresh token)
  → return { accessToken, refreshToken, user, permissions }
```

### Token refresh

```
POST /v1/auth/refresh  { refreshToken }
  → lookup session by token hash
  → reject if revoked or expired
  → issue new accessToken
```

Logout revokes the session (`revoked_at = now`); a revoked refresh token must never produce a new access token.

### Middleware

```typescript
preHandler: [authenticate, authorize('sales.create')]
```

- `authenticate` — validates JWT, checks session not revoked, sets `request.auth`
- `authorize(permission)` — checks `hasPermission(auth.permissions, code)`, which **honours `'*'`**
- `authorizeExact(permission)` — raw `permissions.includes(permission)`, which **does not honour `'*'`**. Used only by `/v1/admin/*`, so a wildcard holder cannot reach the vendor portal.

### SUPER_ADMIN is the pharmacy administrator, not a platform administrator

`provisionTenant()` assigns `role-super-admin` to **every tenant's administrator**
(`TENANT_ADMIN_ROLE_ID`), including pharmacies created through the public
`POST /v1/auth/signup`. Two consequences that constrain every future permission:

- **Anything granted to SUPER_ADMIN is granted to every pharmacy admin.** So `'*'` in
  `seed.ts` expands to `SUPER_ADMIN_PERMISSIONS` = `ALL_PERMISSIONS` − `VENDOR_ONLY_PERMISSIONS`
  (currently `tenant.manage`). Vendor-only permissions stay in the catalogue — VENDOR_ADMIN
  needs them — they are simply excluded from the expansion. Migration `031` removes the grant
  from databases that already have it.
- **`toAuthUser()` substitutes the literal `['*']` for a SUPER_ADMIN's real grants**
  (`auth.repository.ts`). That is why `authorizeExact('tenant.manage')` rejects a pharmacy
  admin even on a database where the grant row exists. It is a single line standing between
  the pharmacy role and the vendor portal, so the underlying grants are kept correct too
  rather than relying on it.

### Permission catalog (as seeded, `apps/local-server/src/infrastructure/database/seed.ts`)

| Code | Used by |
|------|---------|
| `sales.create` | POST `/v1/sales`, product search at POS |
| `sales.view` | GET `/v1/sales/:id/invoice.pdf`, GET `/v1/sales/:id/invoice.html`, GET `/v1/sales/:id/receipt.html` |
| `customers.create` | (reserved — no customer-write API yet) |
| `customers.view` | (reserved — no customer-read API yet) |
| `products.create` | Catalog / batch write |
| `products.view` | Catalog read, QR generation |
| `products.update` | Product PATCH |
| `inventory.adjust` | Opening stock, adjustments |
| `inventory.view` | Stock list, movements, reconciliation |
| `purchases.create` | Purchase invoice upload, review, confirm |
| `reports.view` | All report endpoints |
| `settings.view` | GET `/v1/settings` |
| `settings.update` | PUT `/v1/settings` |
| `settings.integrations` | Integration config (WhatsApp) — also requires `roleName = 'SUPER_ADMIN'` via `requireRole()` |
| `backups.create` | **Vendor-only.** Backup create/list/verify, via `authorizeExact()` — the dump is platform-wide |
| `backups.restore` | **Vendor-only.** (reserved — restore not implemented) |
| `sales.return` | POST `/v1/sales/:id/return` |
| `sales.void` | POST `/v1/sales/:id/void` |
| `tenant.manage` | **Vendor-only.** `/v1/admin/*`, via `authorizeExact()` |

**Vendor-only means three things together**, and all three are required for the rule to hold:
the permission is excluded from `SUPER_ADMIN_PERMISSIONS` (what `'*'` expands to in `seed.ts`),
it is granted to `role-vendor-admin`, and the routes gate with `authorizeExact()` rather than
`authorize()`. Miss the third and SUPER_ADMIN's `'*'` wildcard re-opens the route regardless of
what the grant tables say; miss the first and every pharmacy administrator holds it, because
`provisionTenant()` assigns `role-super-admin` to every tenant admin and public signup mints
those freely. `backups.create` / `backups.restore` joined `tenant.manage` in this category in
migration `034`: `BackupService.createBackup()` shells out to `mysqldump <database>`, and one
database holds every pharmacy — the `shop_id` in the filename and in the `backups` row never
scoped the dump. Treat "is this vendor-only?" as a conscious decision every time a permission
is added.

### Seeded roles

| Role | Permissions |
|------|-------------|
| `SUPER_ADMIN` | `'*'` — every permission **except vendor-only ones** (see above). This is the pharmacy administrator role. |
| `CASHIER` | `sales.create`, `sales.view`, `customers.create`, `customers.view` |
| `INVENTORY_MANAGER` | `products.create`, `products.update`, `products.view`, `inventory.adjust`, `inventory.view`, `purchases.create` |
| `VENDOR_ADMIN` | `tenant.manage` only. Seeded against the SYSTEM tenant's shop; never assigned by `provisionTenant()`. |

Discount/price-override authorization: if a client supplies `unitPricePaise` on a sale item, that is an override of the server-computed price and — per the locked architecture rules — should require a dedicated permission (e.g. `sales.price_override`), checked server-side, never trusted from a `canOverrideDiscount`-style client flag. **TBD — needs confirmation:** no such permission is currently seeded or enforced in `sales.routes.ts` / `createSaleSchema` — price override is accepted from any caller with `sales.create` today. This is a known gap against the intended rule.

### Security posture

| Item | Status |
|------|--------|
| `JWT_SECRET` min 16 chars enforced at boot | Done |
| Password never logged | Done |
| Refresh token stored as SHA-256 hash | Done |
| CORS enabled in development only | Done |
| HTTPS / TLS | Production deployment concern — not handled by the app itself |
| Rate limiting (login brute force) | Planned |
| PIN-based cashier login | Planned |
| Electron `safeStorage` for tokens | Planned — renderer currently uses `sessionStorage` (cleared on window close) |

### Production security hardening checklist

**Secrets:** strong `JWT_SECRET` (32+ random bytes); never commit `.env`; rotate `JWT_SECRET` with a session-invalidation plan; change the default `admin` password immediately.

**Network:** bind to `127.0.0.1` unless LAN multi-counter is needed; if LAN, firewall to the pharmacy subnet only; TLS via reverse proxy if exposed beyond LAN.

**Desktop:** use Electron `safeStorage` for refresh tokens; disable DevTools in production; code-sign the Windows installer; signed auto-update channel.

**Database:** restrict `pos.db` file permissions to owner read/write; regular verified backups off-machine; optional encryption at rest.

**Application:** rate-limit `/v1/auth/login`; account lockout after N failed attempts; audit log for security events (see `ARCHITECTURE.md` § Audit Logging).

### Threat model (standalone pharmacy)

| Threat | Mitigation |
|--------|------------|
| Stolen laptop | OS login + app login + encrypted disk |
| Malicious LAN client | JWT + permissions + bind address |
| SQL file theft | File permissions + encryption |
| Replay sale | Idempotency keys |
| Price tampering | Server-side price resolution (subject to the price-override gap noted above) |

## Product Catalog

Generic product catalog with an optional pharmacy extension (`isPharmacy` flag).

```typescript
Product {
  id, shopId, categoryId, name, sku,
  sellingPricePaise,      // integer paise
  gstRatePercent,         // GST slab, default 5
  isActive, isPharmacy,
  barcodes: string[],
  medicine?: { genericName, manufacturer, composition, prescriptionRequired, drugSchedule }
}
```

- `createProductSchema` rejects float paise at the API boundary (`paiseSchema` = non-negative integer)
- `createBatchSchema` requires `expiryDate` in `YYYY-MM-DD` and `sellingPricePaise <= mrpPaise`
- `productSearchSchema` requires `q` or `barcode`
- Products use `is_active` for soft delete — no hard delete in MVP
- When `isPharmacy: true`, a `medicine_details` row is created; batch management with expiry becomes required for stock, and sales use FEFO allocation (see Pharmacy Module below)
- Barcode search (`GET /v1/products/search?barcode=...`) requires `sales.create`, not `products.view` — it's a POS-time lookup, gated by the cashier permission. A `label_barcode` hit pins that batch (see FEFO below); a product barcode or QR does not
- Name search is prefix-first: `name LIKE 'q%'`, and only when that returns **nothing** does it retry as `name LIKE '%q%'`, reported back as `meta.matchMode`. A prefix hit is never diluted or reordered by the fallback, and never triggers the second query. A barcode lookup is an identity lookup and takes neither pass. Typed LIKE wildcards (`%`, `_`, `\`) are escaped and matched literally

`CatalogService` in `domain-core` holds business rules only; `SqliteCatalogRepository` handles SQL.

## Purchase Invoice Import — line amounts are derived on edit

On Purchase Review, a line's purchase amounts are **computed from the edited inputs**, not typed:
`amount = quantity × purchase cost` (cost is the ex-GST per-strip/per-unit rate), GST computed **once**
on the amount at the combined rate and then split (CGST takes the odd paisa, SGST the remainder, so
CGST + SGST equals the invoice's single GST figure), `total = amount + GST`, in integer paise
(`recalcLineAmounts()` → engine `purchaseLine()` in `packages/shared-utils/src/pricing.ts`; rule R8 in
`docs/domain/pricing-engine.md`). The Sales total / Profit / Margin preview uses the same engine
(`priceSaleLine()`): whole strips at the exact strip price, MRP cap on the line, GST once on the line.
Triggered by a change to quantity,
purchase cost, CGST % or SGST %; untouched rows keep their parsed invoice amounts. Confirm sends these
amounts and, for a STRIP + TABLET line, the server prices stock from `amountPaise ÷ (quantity ×
packSize)`, so stale amounts would import the wrong cost. **Known limitation:** the amounts are
client-supplied and the server does not re-derive them; server-side re-validation is a future
production-hardening item. Disc % / Scheme / Free are record-only and not part of the maths.

## Purchase Invoice Import — file formats and required fields

Purchase invoices can be uploaded as **PDF, CSV or Excel (.xlsx)**. The server picks the parser from
the file's bytes (`detectInvoiceFormat`: `%PDF-` → PDF, ZIP signature → xlsx, anything else text → CSV);
filename and MIME type are never grounds to reject. Every parser returns the same `ParsedInvoice`
(`pdf-to-text-parser.ts`), so matching, Review and Confirm are shared.

**CSV / Excel layout** (`invoice-columns.ts`, one row per medicine, supplier/bill columns repeated and
read from the first non-blank row): S No, Supplier Name, Supplier GSTIN, Bill No, Bill Date, Medicine
Name, HSN Code, Batch No, Expiry Date, Quantity, MRP, Purchase Rate, CGST %, SGST %, IGST %. Headers are
matched case/space-insensitively with aliases (e.g. Qty, Batch, PTR, Invoice No); a single `GST %`
column is split evenly into CGST and SGST. The header row may be any of the first 20 rows. Delimiter
(`,` `;` tab) is sniffed from the first lines; encodings are UTF-8, UTF-16 with BOM, or Windows-1252.
A missing `S No` column numbers rows 1..n, which keeps the confirm-time re-parse deterministic.

**Dates.** Bill date: `DD-MM-YYYY`, `DD/MM/YYYY`, `YYYY-MM-DD`, Excel serial. Expiry: those plus `MM/YY`,
`MM/YYYY`, `Aug-27`, read as the **last day of that month**. Day/month order is Indian (05/04/2026 is
5 April). An ambiguous or unreadable date becomes blank and the row goes to review — never guessed.

**Required fields (one definition, `packages/shared-utils/src/purchase-required-fields.ts`):**
- Header: supplier name, bill number, bill date (entered on Review when the file lacks them).
- Line: medicine name, **HSN code**, batch number, expiry date, quantity, MRP, purchase rate, and a
  **GST rate** (CGST+SGST or IGST; an explicit `0` is accepted, a blank is not).
- Supplier/buyer GSTIN are optional (composition/unregistered suppliers exist); Drug License number,
  free qty, scheme, discount % and manufacturer are not captured.
- The Indian GST / Drugs & Cosmetics basis for this list is from general knowledge, not verified
  against an external source — `TBD — needs confirmation` before it is cited as a compliance rule.

**Blank vs zero.** CSV/Excel parsers check required fields on the raw cell text (`missingRequiredFieldsRaw`)
before numbers are coerced; a blank HSN/GST/etc. sets the row `REVIEW_REQUIRED` with a warning, and
only the Accept checkbox (or editing then accepting) clears it. A manually added "+ New medicine" row
starts `REVIEW_REQUIRED` for the same reason (a typed GST of 0 and an untouched 0 are identical once
stored). **HSN is blocking everywhere:** Review's `rowReady()` and the server's `buildConfirmItems()`
reject a blank HSN for PDF, CSV, Excel and manual rows alike.

**What fails the upload** (`400 VALIDATION_ERROR`): empty or over-10MB file, content that is not PDF/
CSV/xlsx, legacy `.xls`, a ZIP that is not a workbook, no recognisable header row (needs Medicine Name
plus one other known column), no data rows, or more than 500 rows. Everything else reaches Review.

## Purchase Invoice Import — GST e-invoice QR (header only)

A supplier PDF's GST e-invoice QR carries only the header (seller/buyer GSTIN, bill no, date, total, item
count, IRN) — no lines, batch or expiry — so it never replaces a file import. The browser decodes it
(`apps/web/src/lib/invoice-qr.ts`, PDF only, best effort) and sends the text as `qr`; the API parses it with
`parseEInvoiceQr()` and merges with `compareQrWithParsed()` (`infrastructure/invoice-file/einvoice-qr.ts`).
Rules: (1) additional header source only; (2) fills **blank** fields only — never overwrites a parsed or
reviewer-entered value; (3) mismatches (bill no, date, supplier GSTIN, total, item count, buyer GSTIN vs the
shop's `gst_number`) are warnings and never block Confirm; (4) a repeat of the same supplier GSTIN + bill no is
also a duplicate (`409`), in addition to supplier name + bill no; (5) a missing/invalid/unsupported QR changes
nothing; (6) the signature is **not verified** (needs the NIC certificate — out of scope), so values are shown
as unverified. See `docs/domain/purchase-qr-import.md`.

## Purchase Invoice Import — product matching

When a purchase invoice line is parsed or reviewed, the imported product name is matched against
the shop's own catalog (`normalizeProductName()` in `purchases-matching.ts`: trim, collapse
whitespace, lowercase — no punctuation stripping).

- **Exactly one** existing product with that normalized name → `MATCHED`, and Confirm adds stock to
  that product (new batch, or an existing batch's quantity increases if the batch number also
  matches). No new product is created.
- **Zero** existing products with that name → `UNMATCHED` with no candidates, which the review
  screen defaults to `NEW` — Confirm creates a product.
- **Two or more** existing products share that name (an ambiguous/already-duplicated name) →
  `UNMATCHED` with candidates. **Automatic matching never applies here** — the reviewer must
  explicitly resolve the row in the Purchase Import Review screen's Match column, either picking
  one of the existing products or explicitly choosing "Add as new product". A raw `UNMATCHED`
  submission is rejected by the API (`buildConfirmItems`), so an ambiguous row can never be
  silently treated as either a match or a new product.
- The server never trusts a client-submitted `productId` for a `MATCHED` row without checking it —
  `updateItems()` and `confirm()`/`confirmUpload()` in `purchases.service.ts` all verify the id is
  actually one of the requesting shop's own products before writing it.
- **Historical limitation of any later cleanup:** if duplicate products are consolidated after the
  fact (see `scripts/merge-duplicate-products.ts`), sales and purchases made *before* the merge keep
  referencing the pre-merge (now-inactive) product id — only current stock and everything from the
  merge onward is unified under the surviving product. Purchase-item catalog snapshot columns
  (`purchase_invoice_items.product_*`) are never rewritten by a later merge, consistent with them
  being a point-in-time copy elsewhere in this document.

### Manual line entry (migration `039`)

A reviewer can add a line by hand on the Review import screen ("+ New medicine") instead of only
editing PDF-parsed rows — the row starts `matchStatus: 'NEW'` and goes through the exact same
matching/confirm rules above once the reviewer types a product name (or picks one from the
typeahead, which resolves it to `MATCHED`).

- **Scheme, Scheme %, Discount %, and Free Qty are recorded, never computed.** They save to
  `purchase_invoice_items.scheme`/`scheme_percent`/`discount_percent`/`free_qty` but do **not**
  adjust `purchase_cost_paise` or `selling_price_paise` — the reviewer still sets Purchase Rate
  directly. This is a deliberate scope boundary: a real scheme/discount pricing engine
  (redistributing cost across quantity, "Free qty extra" vs "Less on amount") is a separate, larger
  feature and is not implemented.
- **Barcode override, `NEW`-match rows only.** A manually-added row creating a new product may
  specify its own barcode (`purchase_invoice_items.barcode_value`) instead of the usual
  server-generated EAN13. `confirmWithin()` (`purchases.repository.ts`) rejects it with a named
  validation error if it collides with any barcode already in the shop
  (`product_barcodes` joined to `products` by `shop_id`). Ignored for a `MATCHED` row, which always
  keeps its existing product's barcode.
- **The pending-upload sNo check is "every parsed line present," not "only parsed lines."**
  `confirmUpload()` used to reject unless the submitted `sNo` set exactly equalled the PDF-parsed
  set. It now only requires every parsed `sNo` to still be present — extra `sNo` values (a manually
  added line on an upload still in browser memory, not yet saved) are permitted.
- **A saved `REVIEW` draft accepts new items on `PUT .../items`.** Previously any submitted `id` not
  already on the invoice was rejected as `Unknown item <id>`. `updateItems()` now inserts it instead
  (server-assigns the next `sNo`), in the same transaction as the existing patches
  (`addAndUpdateItems()`).

### Whole-invoice bill discount (migration `040`)

`purchase_invoices.bill_discount_paise` and `net_amount_paise` back the Review import screen's
totals footer. `net_amount_paise` ("Total printed on the bill") defaults to
`grand_total_paise − bill_discount_paise` rounded to the nearest rupee, but the reviewer can type a
different value directly — round-off is always `net_amount_paise − (grand_total_paise −
bill_discount_paise)`, computed for display and never stored as its own column.

## Inventory Ledger

> **Core principle:** `stock_movements` = source of truth. `inventory_balances` = projection. Never update `inventory_balances` without a corresponding movement row.

- **One opening stock per product** — a second attempt returns `409 CONFLICT`
- Opening stock accepts an optional `batchId` for pharmacy products — updates `product_batches.quantity` atomically in the same transaction
- Adjustments (`direction: IN | OUT`) — `OUT` rejects if the result would be negative (`422 INSUFFICIENT_STOCK`)
- Sales write `movement_type = 'SALE'` with `reference_type = 'SALE'`, `reference_id = saleId`, negative `quantity_change`
- Shared helper `recordStockMovementSync()` (`stock-movement.ts`) is used by both inventory and sales repositories within the same transaction, guaranteeing the movement+projection pair is atomic

### Reporting periods and the shop-local day

All in `SqliteReportsRepository` (`reports.repository.ts`). Reporting-only: nothing here gates a sale.

- **A report day is a shop-local calendar day, not a UTC one.** `sales.created_at` is an ISO-UTC
  `VARCHAR`; grouping it by its raw date string put a bill rung at 01:00 IST on the previous day.
  `dayWindow()` is the single definition, used by `getDailySales`, `getSalesSummary` and the
  dashboard alike, so the three can never disagree about what "18 Sept" means.
- **Timezone is one constant with a documented seam.** The schema has no per-shop timezone column
  and the product is India-only today, so "the shop's timezone" is `SHOP_TIME_ZONE`
  (`Asia/Kolkata`) — the same zone the receipt renderers print in. No `'+05:30'` literal appears in
  any query string: the offset is derived from the constant and bound as a parameter. Adding
  `shops.timezone` later means teaching that one helper to read it.
- **Indexed range, converted grouping.** The `WHERE` clause stays a plain range on `created_at`
  between exact UTC instants for the local day boundaries, so `idx_sales_created_at` is still
  usable. The UTC→local conversion appears only in the `SELECT`/`GROUP BY` expression. Never
  filter with `WHERE DATE(CONVERT_TZ(created_at, …)) BETWEEN …`.
- **The dashboard period** is `days` shop-local days ending today, inclusive: `days=1` is today,
  `days=7` is today plus the previous six. `trend[]` always has exactly `days` points, zero-filled.
- **Period totals are sums over `trend`.** Revenue, bill count, items sold and the average bill are
  derived by the caller; the API returns no parallel aggregate, because two aggregates over one
  window eventually disagree.
- **GST summary** (`getGstSummary`, `GET /v1/reports/gst-summary`) groups `sale_items` by
  `cgst_rate_percent + sgst_rate_percent` — the rate *stamped on the line at sale time*, so a later
  change to a product's `gst_rate_percent` never rewrites history. Sale prices are tax-inclusive
  (`splitGst()`), so taxable value is `line_total − cgst − sgst`. Only `COMPLETED` bills count; a
  *partial* return leaves its bill `COMPLETED` and is **not netted** (known gap — `sale_returns`
  carries its own cgst/sgst). The total row's bill count is distinct bills, not the sum of the
  per-slab counts. Intra-state only: no IGST exists in the schema.
- **Product-wise sales** (`getProductSales`, `GET /v1/reports/product-sales`) sums `sale_items` of
  `COMPLETED` bills by product over the same shop-local day window. Quantity is the base-unit count;
  amount is `SUM(line_total_paise)`. A partial return is not netted, same gap as GST summary.
- **Purchase lines** (`getPurchaseLines`, `GET /v1/reports/purchase-lines`) lists lines of
  `CONFIRMED` invoices whose `bill_date` (`YYYY-MM-DD`) falls in the inclusive range. Amount is
  `amount_paise`. The product name is the catalog snapshot (`product_catalog_name`) when present,
  otherwise the vendor text on the line.
- **Current stock** (`getStockReport`, `GET /v1/reports/stock`) is quantity on hand now: every
  `product_batches` row for the shop with `quantity > 0`, including batches past their expiry.
  It does not take a date range.
- All three cap at `REPORT_ROW_CAP` (2,000) and set `truncated` when more rows matched. CSV and PDF
  (`format=csv|pdf`) are the same rows, not a second query.
- **Payment share is a share of tender value** — `method amount / total tender amount` over the same
  `COMPLETED` population (returns and voids excluded) — never a share of bill count.

### Dashboard stock and expiry alerts

Point-in-time classifications. These do **not** move with the reporting period above: they describe
stock as it is right now.

- **Low stock is one definition with two statuses.** `lowStock()` is the single source for
  `lowStockCount`, `criticalStockCount` and `lowStockItems[]`: everything with
  `inventory_balances.quantity <= lowStockThreshold`, of which `CRITICAL` is
  `quantity <= floor(lowStockThreshold / 2)` and the rest is `LOW`. `criticalStockCount` is always
  a subset of `lowStockCount`. There is **no per-product reorder level** in the schema — the split
  is derived from the shop-wide threshold, so adding one is a migration, not a config change.
- **Expiry buckets share one eligibility condition**, `product_batches.shop_id = ? AND quantity > 0`,
  with date ranges layered on top against "today" in `Asia/Kolkata` (no per-shop timezone column
  exists; this matches the zone the receipt renderers print in):
  `expired` = `expiry_date < today`; `within7` = `today <= expiry_date <= today+7`;
  `within30` = `today <= expiry_date <= today+30`. `within7` is therefore a subset of `within30`.
- **Expiry counts are distinct products; expiry rows are batches.** A product with five expired
  batches is one product needing attention but can occupy several rows of the nearest-8 batch list,
  which is what an operator actually pulls off the shelf.
- **A bill's dashboard payment label is `SPLIT` when it used more than one distinct tender**, never
  an arbitrarily picked one of them; `null` when the sale has no payment rows.

## Pharmacy Module

Package: `packages/domain-pharmacy` — pharmacy-specific logic isolated from generic retail.

### FEFO (First Expire, First Out)

```typescript
allocateFefo(batches, requestedQty, today): FefoAllocation[]
```

1. Filter batches where `quantity > 0` and `expiryDate >= today`
2. Sort by `expiryDate` ascending
3. Greedily allocate until `requestedQty` is satisfied
4. Return `[]` if insufficient — caller throws `INSUFFICIENT_STOCK` (not enough total quantity) or `PRODUCT_EXPIRED` (stock exists but all batches with quantity are expired)

`allocateFefo` returns `[]` for *both* "nothing sellable" and "not enough sellable", so the
caller (`buildPharmacyLines` in `build-sale-commit.ts`) must distinguish them by summing the
**non-expired** quantity, not by asking whether any batch has stock. `PRODUCT_EXPIRED` is
correct only when stock is on hand and *none* of it is sellable; a shortage on a product that
still has good stock is `INSUFFICIENT_STOCK`, even when expired batches also exist.

**A pharmacy sale must clear two gates, so availability is the lower of the two.** FEFO allocates
out of `product_batches`; `recordStockMovement` then decrements `inventory_balances`. A product
where those two disagree passes the first gate and fails the second — mid-bill, at Charge. The
search/scan payload's `availableQuantity` is therefore `min(unexpired batch sum, ledger balance)`
(`findProduct()` in `catalog.repository.ts`), which makes "available" mean *sellable* and moves the
error to scan time where it is cheap. Reporting either term alone reopens the bug.

**A shelf sticker pins one batch.** `product_batches.label_barcode` (migration `041`) is a
code for that batch, separate from `product_barcodes`. It stays null until the operator prints
that batch: `POST /v1/products/label-batches` assigns `NXB` + 6 digits only to the batch ids in
the request, and only when the code is still null. Opening the Barcode Labels screen
(`GET /v1/products/label-batches`) does not write codes. Scanning that code
(`GET /v1/products/search?barcode=`) returns the product with `pinnedBatchId` set, and
`POST /v1/sales` must send that id on the line. `buildSaleCommit` then allocates **only**
that batch: a short or expired batch fails even when another batch of the same product has
stock, and the line's MRP is that batch's. The charged price still follows `resolveUnitPrice`
(the batch's permitted selling price, not the MRP). Pinned lines reserve their quantity
before FEFO runs, so a normal line on the same bill cannot take those units. A line with
no `batchId` — including a scan of the product's own barcode — still uses FEFO.

### Expiry validation

```typescript
validateBatchExpiryDate(expiryDate, today)
```

Called at batch **creation** time — rejects past expiry dates (`400 VALIDATION_ERROR`). At **sale** time, FEFO excludes expired batches automatically; there is no separate expiry-tolerance rule.

### Sales integration

`buildSaleCommit()` in `domain-core`:

- Pharmacy lines call the injected `allocateFefo`
- One `sale_items` row is created per batch allocation (the same product may appear multiple times if split across batches)
- Line price defaults to `batch.sellingPricePaise` unless `unitPricePaise` is explicitly overridden
- FEFO is **re-evaluated inside `BEGIN IMMEDIATE`** at sale commit time to handle concurrent stock changes

### Prescription flag

`medicine_details.prescriptionRequired` is stored but **not enforced** in the MVP billing flow. Future: block sale or require a pharmacist override. `drugSchedule` (`NONE`/`H`/`H1`/`X`, migration `011`) is likewise stored but not enforced at sale time — **TBD — needs confirmation** on intended enforcement rules for scheduled drugs.

### Strip/tablet pricing (migration `035`)

A medicine bought as a strip of N tablets can be sold either as a whole strip or as loose
tablets. The till charges the same per-tablet price either way: `round(strip price ÷ tablets per
strip)`. Changing tablets per strip does not change the strip price. Strip size varies by
medicine, so it is set per product/batch, not globally.

**Fields.** `selling_price_paise` keeps its existing meaning — the whole-strip/pack price — on
both `products` and `product_batches`. `units_per_pack` (numeric tablets-per-strip, distinct
from the display-only `products.pack_size` label like `"10 TAB"`) and `unit_selling_price_paise`
(the per-tablet price) are new, nullable columns on both tables. A product/batch that never sets
strip pricing behaves exactly as before everywhere: no toggle shown, single price used.

**Strip purchase lines.** On Review Import, a row with Purchase Unit `STRIP` and Base Unit
`TABLET` has a **Tablets / strip** field the reviewer types (10, 12, 20, or any whole number of
1 or more), defaulting to 10. Purchase quantity 10 with 12 typed there receives `10 × 12 = 120`
tablets of stock. The imported purchase amount is not changed. Per-tablet purchase cost is that
line amount divided by 120, stored only as `cost_per_base_unit_paise`. Confirm rejects the row
until tablets per strip is entered; the load-time pack size of 1 does not count. Switching the row
to STRIP / TABLET resets pack size to the default.

**"Sale Rate is per: Strip / Tablet"** — a per-row reviewer choice, since a vendor PDF never
states which convention it used and this app has seen both. Defaults to **Strip** (matches every
real invoice seen so far). Picking **Strip** means the Sale Rate the reviewer sees on the invoice
(e.g. ₹5.90) is for the *whole strip*; Tablet Price (`unit_selling_price_paise`) is derived as
`Sale Rate ÷ Tablets per strip` (₹0.59 for a 10-tablet strip), and the whole-strip price stored is
the Sale Rate itself (clamped to MRP). Picking **Tablet** means the Sale Rate is already the price
of one tablet and is not divided — the whole-strip price stored is `Sale Rate × Tablets per strip`.
Either way, Tablet Price stays directly editable and a manual edit always wins over the derivation.
A bill line total is always tablet count × Tablet Price, regardless of which unit Sale Rate was
quoted in.

**Default, then independent.** On rows that are not STRIP / TABLET, the Tablet Price field still
defaults to `Sale Rate ÷ Pack Size` as a live-computed display value only — nothing is written
until the reviewer actually edits it. A purchase row's `unit_selling_price_paise` may still differ
from `selling_price_paise / units_per_pack` when the reviewer typed a tablet price. The till and
Edit Batch do not sell or save that difference: both use `round(strip price ÷ tablets per strip)`,
and changing tablets per strip does not change the strip price.

**Coherent-set resolution — never mix fields across levels.** A batch's strip/tablet pricing is
only used when the batch itself carries the **complete set** — `units_per_pack` +
`selling_price_paise` + `unit_selling_price_paise` all present together. If any one is missing,
callers fall back to the **product-level** complete set instead of combining a batch's price with
the product's pack size (or vice versa):

```
batch.unitsPerPack + batch.sellingPricePaise + batch.unitSellingPricePaise   (if all present)
        ↓ else
product.unitsPerPack + product.sellingPricePaise + product.unitSellingPricePaise
```

**A batch's strip/tablet fields are correctable after import, without a re-import.** Products →
Inventory's per-batch ✎ **Edit batch** action (`PATCH /v1/products/:productId/batches/:batchId`,
`docs/screens/inventory-products.md`) can update `unitsPerPack`/`unitSellingPricePaise` (plus
`batchNumber`/`expiryDate`/`purchasePricePaise`/`sellingPricePaise`/`mrpPaise`) directly on an
existing batch. This is the only way to fix a batch that was imported with the wrong
tablets-per-strip count — editing the product's own **Pack** field (`products.pack_size`, a
free-text display label like `"10 TAB"`) does **not** touch `units_per_pack` and has no effect on
strip math; the two are unrelated columns. The route deliberately never accepts `quantity` —
correcting a batch's stock count goes through `POST /v1/inventory/adjustments` instead
(`inventory.adjust`), so every quantity change is a `recordStockMovement` entry in
`stock_movements`/`audit_logs`, never a silent overwrite.

The route (and the Edit batch modal that calls it) never lets `unitsPerPack`/`unitSellingPricePaise`
be written as a **half-set** — setting one without the other used to save successfully but then
vanish from every read, per the coherent-set rule above. Whenever `unitsPerPack` is set, both the
modal and the route store `unitSellingPricePaise` as `Math.round(sellingPricePaise / unitsPerPack)`,
including when the client still sends an older per-tablet price (a ÷10 figure after the pack was
changed to 12). That write does not change `sellingPricePaise`. Clearing `unitsPerPack` clears
`unitSellingPricePaise` too. A product imported through the plain
bulk importer (`POST /v1/products/import`, Products → "Add product in JSON"/PDF drop) never sets
strip pricing at all — unlike Purchase Import Review, it has no Tablets/strip field — so a batch
from that path starts with both columns `NULL` until corrected here.

**Quantity stays base units, always.** POS Checkout's Strip/Tablet toggle (`apps/web/src/lib/cart.ts`)
only changes how a cart line is *displayed and stepped* — `CartLine.quantity` is always the base
tablet count, matching every downstream consumer (FEFO, stock decrement, `sale_items`). Both
modes charge `round(strip price ÷ unitsPerPack)` per tablet (`setUnitMode()`), so switching
Tablet/Strip does not change the amount for the same tablets. A stored `unitSellingPricePaise`
left over from an older pack size is not the price the till uses. Switching to Strip when the
quantity is not already a whole number of strips rounds **up** to the next full strip (never
down).

**The API carries no strip/tablet flag.** `POST /v1/sales` line items send only `quantity` (base
tablets) and an optional `unitPricePaise` (the chosen per-tablet price) — a 2-strip sale at
₹150/strip, 10 tablets/strip, is submitted identically in shape to a genuine 20-tablet sale at
₹15/tablet (`quantity: 20, unitPricePaise: 1500`). The server does not need to know which UI mode
produced the number.

**Server-side price validation is authoritative, not client-trusted.** `resolveUnitPrice()` /
`resolvePermittedUnitPrices()` in `build-sale-commit.ts` never validate against whatever price the
browser last displayed — they re-resolve pricing from the FEFO-allocated batch (or product) at
commit time, following the coherent-set rule above, and compute the two prices a client is
permitted to submit: the strip-equivalent per-tablet price (`Math.round(sellingPricePaise /
unitsPerPack)`) and the explicit `unitSellingPricePaise`. The till always submits the first of
those — both the Tablet and Strip buttons — so a stale stored per-tablet price is not charged.
A submitted `unitPricePaise` that
matches neither is rejected with `VALIDATION_ERROR`. When the request omits `unitPricePaise`
and `unitsPerPack` is set, the charged price is the per-tablet price (`unitSellingPricePaise`,
otherwise `round(sellingPricePaise / unitsPerPack)`), so a line total stays tablet count times
that price and is never the whole-strip price times the tablet count. When `unitsPerPack` is
unset for that product/batch, the only permitted value is `sellingPricePaise` itself — unchanged
from pre-existing behaviour. This closes the arbitrary-discount vector a client-trusted override would
otherwise open (browser manipulation, stale POS data, manually modified requests).

**Known, accepted limitation — FEFO can split a line across batches with different pricing.**
A single validated `unitPricePaise` is applied to every allocation chunk of a line, even when FEFO
spreads it across two batches whose strip/tablet pricing differs. This is a pre-existing
characteristic of the `unitPricePaise` override mechanism, not something strip/tablet pricing
introduces — it is documented here deliberately rather than implied away, and is not solved in
this slice.

**Strip is the default wherever the coherent set exists.** A product/batch with the complete
`units_per_pack` + `selling_price_paise` + `unit_selling_price_paise` set defaults to Strip
everywhere, instead of requiring the operator to switch modes manually:

- **POS Checkout** — adding such a product to the cart starts the line in `unitMode: 'STRIP'` at
  `quantity: unitsPerPack` (one full strip), not one loose tablet. Re-scanning an already-added
  line, and the cart row's +/- stepper, both move by the line's current step (a full strip in
  Strip mode, one tablet in Tablet mode) via the shared `unitStep()` helper, and the available-stock
  check is sized to that same step so a strip can't be added or stepped past what's actually in
  stock. A product with no strip pricing (`unitsPerPack` null) is unaffected — still Tablet mode,
  quantity 1.
- **Purchase Import Review** — every parsed row now defaults its Purchase Unit/Base Unit to
  `STRIP`/`TABLET` (previously `UNIT`/`UNIT`), so the reviewer's main input per row is
  **Tablets / strip**; a row can still be switched to a different unit pair manually.

**The derived strip price is capped at MRP.** The whole-strip price a strip/tablet row derives
(`tablet price × tablets per strip`) is clamped down to `mrpPaise` in the review UI if it would
exceed it — only the strip amount is capped, never the tablet price the reviewer typed. The same
ceiling is enforced server-side: `updatePurchaseInvoiceItemSchema` (used by both the update-items
and Confirm routes) rejects any submitted `sellingPricePaise > mrpPaise`, mirroring the ceiling
`createBatchSchema` already enforced for the direct batch-create API.

## POS Billing (Web UI)

App: `apps/web` — React 19 + Vite. Pages live in `src/pages/`; API client in `src/api/`.

### User flow

```
Login → Scan barcode → Cart → Cash checkout → Invoice confirmation
```

- **Login:** `POST /v1/auth/login`; tokens stored in `sessionStorage`; default `admin` / `admin123`
- **Scan:** barcode input (keyboard-wedge scanner sends Enter) → `GET /v1/products/search?barcode=...` → adds to cart, increments qty on duplicate
- **Cart:** pure functions in `lib/cart.ts` (integer paise arithmetic); `formatPaise()` from `@retail-pos/shared-utils` for display; quantity +/- controls
- **Checkout:** `POST /v1/sales` with `clientTransactionId: crypto.randomUUID()` (idempotency key — see the regeneration gap noted in `DATABASE.md` §14), `items: [{ productId, quantity }]`, `payments: [{ method: 'CASH', amountPaise: total }]`. Exact payment match required — no change calculation in MVP

### Server lifecycle

The browser talks to `apps/local-server` over HTTP. Locally that is Vite on `:5173` proxying `/api` to `:3000`. In Docker, nginx on `:3080` proxies `/api` to the API container.

### Not yet in the web UI

| Feature | Status |
|---------|--------|
| CARD / UPI payment selection | API supports it; UI hardcodes CASH |
| Line discounts | API supports it; UI not exposed |
| Receipt print | See `ARCHITECTURE.md` § Printing & Hardware |
| Offline queue | Requires local-server always running |
| Customer search-and-pick at POS | Customers are linked by name + phone quick-add only; there is no picker for an existing customer |

### Electron security

`contextIsolation: true`, `nodeIntegration: false`. Renderer talks to the API over HTTP only — no direct DB access.

## Payment & Cash

```typescript
type PaymentMethod = 'CASH' | 'CARD' | 'UPI';
```

Stored in `payments.method` with `amount_paise INTEGER`.

| Rule | Implementation |
|------|-----------------|
| Exact match only | `sum(payments.amountPaise) === sale.totalPaise` |
| Integer paise | Zod `paiseSchema` + domain validation |
| Multi-tender allowed | Multiple `payments` rows per sale |
| No change field | Client must send the exact total; change handling is offline/manual |

Validation flow: `createSaleSchema` (Zod) → `buildSaleCommit()` sums line totals → `validatePayments()` compares to the payment array → `400 VALIDATION_ERROR` on mismatch.

Desktop POS currently hardcodes a single `CASH` payment equal to the cart total. The API already supports split tender:

```json
{ "payments": [
  { "method": "UPI", "amountPaise": 50000 },
  { "method": "CASH", "amountPaise": 25000 }
]}
```

Future: cash-drawer pulse on CASH completion (hardware integration, see `ARCHITECTURE.md` § Printing & Hardware). Payment breakdown by method is available via `GET /v1/reports/daily-sales` and `GET /v1/reports/sales-summary`.

## Shift & Cash-Drawer Management

A shift is an optional record of one terminal's drawer. It does not gate `POST /v1/sales`. At most one row per terminal has `status = 'OPEN'`. That rule is a `SELECT ... FOR UPDATE` on the `terminals` row followed by a check, not a database unique index — MySQL cannot express `WHERE status = 'OPEN'`.

Expected cash is recomputed whenever a shift is read or closed. It is not stored on `shifts`. The window is `[opened_at, windowEnd)`, where `windowEnd` is `closed_at` for a closed shift and the current UTC time while it is open.

```
expected = opening float + Σ CASH_IN − Σ CASH_OUT + cash sales − cash refunds
```

Cash sales are `CASH` payments on this terminal's sales created inside the window (`COMPLETED`, `VOID`, or `CANCELLED`). A sale that was voided or fully returned inside the window is left out (its net cash is zero). A void or full return after `closed_at` does not change that closed shift. Cash refunds are the cash share of partial returns inside the window, returns of sales rung before the shift, and cash from voids of those earlier sales. The cash share is `refund × cash paid / sale total`, integer paise; a refund equal to the sale total uses the cash tender exactly. A pure UPI or card refund subtracts nothing. The summary still lists every payment method; only cash changes the expected figure.

`variance = counted cash − expected cash`. It is stored in the close audit row and never blocks the close. Force-close with no counted cash leaves the variance null.

A cashier's open, movement, and close reuse `sales.create` and the terminal on the access token. `shifts.view` (SUPER_ADMIN) lists every terminal and force-closes a stuck shift. Without that permission, history is limited to shifts the caller opened (`?mine=1` does the same even for an admin).

## Sales & Invoice

**Customer linking.** A sale may carry `customerId`; it is stored in `sales.customer_id` and forms that customer's purchase history. Rules: (1) the id must be an **active** customer of the **same shop** — checked inside the sale transaction, `404 Customer not found` otherwise, so a client-supplied id never links to another pharmacy's record; (2) the customer is optional — walk-in bills keep `customer_id = NULL`; (3) the bill's `patient_name`/`patient_phone` are what the operator typed at the till and are a per-bill snapshot, not a live join — editing the customer later does not rewrite past bills; (4) a phone on the bill enqueues the WhatsApp invoice notification (see notification outbox). Bills created before linking existed carry no customer and cannot be backfilled.

### Error codes specific to sales

| Code | When |
|------|------|
| `INSUFFICIENT_STOCK` | Not enough product/batch quantity |
| `PRODUCT_EXPIRED` | Pharmacy — only expired batches remain |
| `VALIDATION_ERROR` | Payment mismatch, bad discount |
| `DUPLICATE_TRANSACTION` | Idempotency hash conflict |
| `NOT_FOUND` | Product missing/inactive |

See `DATABASE.md` §14 for the full sale-commit transaction sequence and `API.md` for the request/response shapes.

## Adding items to an existing bill

**Status:** Implemented. Supersedes the earlier "add-on = new linked bill" design (`docs/domain/sale-add-on-bill.md`).

On a same-day `COMPLETED` bill the cashier clicks **+ Add items**, scans the extra items and charges. The items are **appended to the same bill** (same invoice number): totals/GST/discount increase, the extra amount is recorded as an additional `payments` row, stock is deducted per item, and a `SALE_ITEMS_ADDED` audit row is written — all in one transaction. Only the new items' amount is collected. Rules: same shop, `COMPLETED` (not void / fully returned), same shop-local day, same customer as the bill. Loyalty points for the added amount are earned on the same bill. Existing lines are never changed or removed (use a return for that). Printed bills show all items and all payments.

**Before Charge** there is nothing to add-on to: the POS cart stays editable and the invoice number is issued only inside the sale transaction (`nextInvoiceSequence()`), so every item added before Charge lands on one invoice. The number is deliberately not reserved earlier — an abandoned or parked cart would leave a gap in the per-shop daily sequence. POS shows "Invoice no. assigned on Charge" while the cart has items.

## Reorder (repeat purchase)

**Status:** Implemented, no migration. Domain doc: `docs/domain/sale-reorder.md` (RO-1…RO-4 approved as proposed 2026-11-12; RO-5 is for the client's GST accountant).

A reorder starts a **new sale** from an earlier bill's medicines. Only product identity and a suggested quantity (sold − returned) are copied — never a batch, price, discount, GST amount or payment. Today's price, GST and FEFO batches apply at Charge, and stock is re-checked inside the sale transaction. The preview flags `INACTIVE` (deactivated/missing) and `OUT_OF_STOCK` (no sellable stock, which includes expired-only) lines as not addable; a `PARTIAL_STOCK` line is loaded at the available quantity. Any bill (including `VOID`/`CANCELLED`) may be a source; the source is never written. The link is an audit row only (`SALE_REORDER_CREATED`), verified shop-scoped. The customer snapshot is pre-filled but not enforced. Draft cart edits are not audited (they never reach the server).

## Returns & Cancel

**Status:** Implemented (migration `018_sale_returns_voids.sql`). See `API.md` §Sales for request/response shapes and `tasks/task-013.md` for the design decisions below.

**Sale return** — `POST /v1/sales/:id/returns`, partial or full, restocks the **original batch** per line (FEFO reverse allocation resolved as same-batch, not a new/generic batch, for pharmacy expiry/batch traceability). Creates compensating `stock_movements` with `movement_type = 'SALE_RETURN'`, linked via `reference_id` to the new `sale_returns` row. `sales.status` moves to `CANCELLED` only once every line is fully returned; a partial return leaves the sale `COMPLETED` with a linked `sale_returns`/`sale_return_items` record.

**Void** — `POST /v1/sales/:id/void`, a separate endpoint from return: full-sale reversal only (no partial support), sets `sales.status = 'VOID'`, one void per sale. Reverses all line stock via `SALE_RETURN` movements tagged `reference_type = 'SALE_VOID'` (no dedicated `VOID` movement type exists in the enum). Not restricted to same business day — that constraint was considered but not implemented; revisit if needed. **Void is refused once the sale has any return** — `voidSaleAtomic` checks `EXISTS (SELECT 1 FROM sale_returns WHERE sale_id = ?)` right after its `sales` row lock and throws `409 CONFLICT` ("Sale already has a return and cannot be voided"); without this a partial return (which leaves `sales.status = 'COMPLETED'`, not `CANCELLED`) could still be voided afterward, reversing the *full* original quantity on top of what the return already restocked/refunded — double-counting both. Both `returnSaleAtomic` and `voidSaleAtomic` lock the `sales` row `FOR UPDATE` as their first statement, so a concurrent return and void on the same sale always serialize — the check never races against a return that's still mid-transaction.

`CASHIER` holds both `sales.return`/`sales.void` as of migration `051_cashier_return_void_permissions.sql` (idempotent `role_permissions` backfill, since `seed.ts`'s permission lists only apply to a brand-new database — see the "New roles/permissions need a migration *and* a seed.ts edit" gotcha). Enforcement is server-side via `authorize()` preHandlers on both routes regardless of role, so this is additive, not the only gate.

**Partial returns** — supported: a return request lists `{ saleItemId, quantity }` pairs; each line's tax/MRP refund is prorated from the original line's per-unit amounts. Several lines in one request targeting the *same* `saleItemId` are summed before the over-return check runs, not validated independently — a request like `[{saleItemId, quantity: 4}, {saleItemId, quantity: 4}]` against a line with only 7 remaining is rejected as one combined request of 8, not as two individually-valid requests of 4. Over-return (requesting more than `quantity - already returned - already requested in this same call` on a line) is rejected with `VALIDATION_ERROR`, and nothing is written — the whole request is validated before any DB write. **Proration is exact, not merely rounded**: every chunk except the one that completes the line uses `Math.floor((field * takeQty) / totalQty)`; the completing chunk (the return that brings `alreadyReturned + takeQty` to the full line quantity) instead gets the exact remainder (`fieldTotal - alreadyRefunded`), so several partial returns on one line always sum back to the original line's `lineTotalPaise`/`cgstPaise`/`sgstPaise`/`mrpPaise` exactly, to the paisa — never short or over from compounding floor/round error (see `proratedShare()` in `build-return-commit.ts`). Payment-method-level refund tracking (e.g. which payment a cash vs. card refund came from) is out of scope — only the stock/status/amount side is implemented, and no payment gateway exists in this codebase, so a return only records the refund *owed*; it never moves money.

**Document numbering** — returns and voids each get their own number from a dedicated `return_sequences` table (keyed by shop + document type + date), separate from `invoice_sequences`, so the statutory sales invoice sequence is never disrupted by a return/void.

| Item | Ready |
|------|-------|
| `SaleStatus` type includes `CANCELLED`/`VOID` | Yes |
| `SALE_RETURN` movement type in enum | Yes |
| Return tables (`sale_returns`, `sale_return_items`, `sale_voids`, `return_sequences`) | Yes |
| Return/void API | Yes |
| UI for returns/void | Yes — Sales screen row actions + `ReturnModal`, see `docs/screens/sales.md` |

Dependencies still open: payment reversal logic (no payment gateway exists; a return/void only records the refund owed or restocks, never moves money).

## Error Handling

### API response envelope

Success: `{ "success": true, "data": {...}, "requestId": "uuid" }`
Error: `{ "success": false, "error": { "code": "...", "message": "..." }, "requestId": "uuid" }`

Every response includes `requestId` (from `X-Request-ID` / Fastify `genReqId`).

### Error code → HTTP status

| Code | HTTP | When |
|------|------|------|
| `VALIDATION_ERROR` | 400 | Zod parse fail, business validation |
| `UNAUTHORIZED` | 401 | Missing/invalid token, revoked session |
| `FORBIDDEN` | 403 | Missing permission |
| `NOT_FOUND` | 404 | Entity not found |
| `CONFLICT` | 409 | Duplicate opening stock, in-progress idempotency |
| `INSUFFICIENT_STOCK` | 422 | Stock would go negative |
| `PRODUCT_EXPIRED` | 422 | Pharmacy — no valid batches |
| `DUPLICATE_TRANSACTION` | 409 | Idempotency hash mismatch |
| `TENANT_DISABLED` | 403 | Login/refresh against a tenant with `is_active = 0` |
| `NO_LICENSE` | 403 | Tenant has no license row at all |
| `LICENSE_REVOKED` | 403 | Current license `status = 'REVOKED'` |
| `LICENSE_EXPIRED` | 403 | `now` is after `expires_at` — there is no grace window |
| `LICENSE_INVALID` | 403 | Stored `expires_at` does not parse as a date — a data problem, not an expiry |
| `NO_ACTIVE_TERMINAL` | 409 | `requireTerminalId()` — the caller's shop has no active terminal |
| `SYSTEM_TENANT_PROTECTED` | 409 | Mutating admin operation targeting the SYSTEM tenant |
| `AMBIGUOUS_USER_SHOP` | 500 | One username exists on two shops within a tenant (data integrity) |
| `ENCRYPTION_NOT_CONFIGURED` | 503 | Writing an integration secret with `SETTINGS_ENCRYPTION_KEY` unset |
| `UNKNOWN_SETTING_GROUP` | 400 | `/v1/settings/integrations/:group` with a group outside `whatsapp`/`notifications` |
| `UNKNOWN_SETTING` | 400 | A setting key not declared in `settings-registry.ts` |
| `INCOMPLETE_CONFIG` | 422 | WhatsApp test send with credentials or template missing |
| `INTERNAL_ERROR` | 500 | Unhandled exception |

### Handler chain

```
Route handler
  → Zod parse (throws ZodError → 400)
  → DomainService (throws DomainError → mapped status)
  → AppError (explicit HTTP errors)
  → Unknown → 500 + Pino error log
```

Central handler: `apps/local-server/src/shared/middleware/error-handler.ts`. Domain layer never knows HTTP — status mapping happens in the error handler.

```typescript
throw new DomainError(
  'INSUFFICIENT_STOCK',
  `Insufficient stock for "${product.name}": ${requested} requested, ${available} available.`,
);
```

**Stock error messages are specific by contract.** `INSUFFICIENT_STOCK` covers three distinct
situations with three distinct fixes, and the message must say which one occurred:

| Situation | Message shape | What the operator does |
|-----------|---------------|------------------------|
| Product balance short | `Insufficient stock for "X": 3 requested, 1 available.` | Reduce the quantity |
| Batch short | `Insufficient stock in batch B of "X": 3 requested, 0 available.` | Re-scan / pick another batch |
| No ledger entry at all | `"X" has no stock ledger entry … its batches show N unit(s) that were never received …` | Record opening stock (`npm run fix:stock-ledger` for legacy rows) |

`describeStockFailure()` in `stock-movement.ts` builds these, and runs its lookups only on the
throw path. The third row is not a shortage: the stock is physically there, it just never entered
the movement ledger, so telling the operator to count shelves would be actively wrong.

### Client (desktop) handling

```typescript
class ApiError extends Error {
  constructor(message: string, readonly code?: string) {}
}
```

UI displays `error.message` to the cashier.

| Code | UX |
|------|-----|
| `INSUFFICIENT_STOCK` | Show stock error, remove item |
| `DUPLICATE_TRANSACTION` | Safe to ignore if retry — investigate if unexpected |
| `UNAUTHORIZED` | Redirect to login |

Zod errors include `details: error.flatten()` in 400 responses for form debugging. Never expose stack traces, raw SQL, password data, or filesystem paths in production API responses; use stable machine-readable codes (`error.code`), not parsed human-readable messages, in frontend logic.

## Vendor portal second factor

**Who:** every account that can reach `/v1/admin/*` — the SYSTEM tenant, or any account holding the literal `tenant.manage` permission. The `'*'` wildcard is not `tenant.manage`, so a pharmacy SUPER_ADMIN is not gated (and cannot reach the portal anyway, see `authorizeExact`).

**Rule:** a correct password is not enough. The server issues a 10-minute challenge token and emails a 6-digit code to that account's own registered email; a session (access + refresh token) exists only after the code is verified. No session row is created before that.

**Code rules:** single-use; 10-minute expiry; 5 attempts per code (every check, right or wrong, spends one); a newer code supersedes the older one; resend cooldown 60 s and at most 5 codes per hour per user; bound to its challenge so it cannot verify another; one challenge yields at most one session even under simultaneous submissions.

**Failure rules (fail closed):** no email on the account → no token; mail not delivered → no session (production never logs the code; development may); the success audit row (`ADMIN_OTP_VERIFIED`) is written in the same transaction as consuming the code, so if it cannot be written the login does not complete; the emergency switch `ADMIN_OTP_DISABLED` needs a stated reason, is loudly logged at boot and audits every bypassed login (`ADMIN_MFA_BYPASSED`). **The email address is never editable through the API or UI**, so access to the portal cannot be used to redirect its own codes.

**Audit:** `ADMIN_OTP_SENT`, `ADMIN_OTP_SEND_FAILED`, `ADMIN_OTP_FAILED`, `ADMIN_OTP_VERIFIED`, `ADMIN_MFA_BYPASSED` — metadata is challenge id / reason only, never the code, token or password. **Retention:** code/challenge rows older than 24 h are deleted when a new challenge starts; rows are kept at least 1 h for the send cap.

## Multi-tenancy and licensing

### Subscription renewal requests (slices 1-2)
Full rules in `docs/domain/subscription-renewal.md`. As built: a request is `PENDING` until the vendor approves, rejects, or the pharmacy cancels it. A submitted UPI reference is not proof of payment; the vendor must confirm it in the bank statement. Approve extends via `extendLicenseWithin()` (from `max(now, expiry)`) in the same transaction that closes the request. Known gap: the license row snapshots the plan's price at approval time, while the request snapshots it at submission; if the catalogue price changes in between, they differ (TBD, needs decision whether to block approval).

- **Tenant hierarchy**: `tenants` → `shops` (via `shops.tenant_id`) → everything else (via `shop_id`, unchanged). No table other than `shops` carries `tenant_id` — tenant identity for any other row is always derived by joining through `shops.tenant_id`.
- **Isolation invariant**: every pharmacy business route must derive its operating `shopId` from `request.auth.shopId` (the authenticated user's own shop), never from a client-supplied query/body/path parameter. A route that must accept a shop id from the client has to explicitly compare it against `request.auth.shopId` and reject a mismatch.
- **`requireShopId(request)` is the only way to read the caller's shop** (`shared/middleware/auth.middleware.ts`). It throws `401 UNAUTHORIZED` when `request.auth` is absent. Route modules previously used `request.auth?.shopId ?? 'default'`; that fallback is banned, because on a multi-pharmacy database it silently serves the `default` pharmacy's rows to any request that reaches a handler without a token.
- **A client-supplied row id is not proof of ownership.** Any route taking an `:id` for a shop-scoped row must resolve it through a shop-filtered query, so an id belonging to another pharmacy returns `404 NOT_FOUND` rather than that pharmacy's data. Where a repository method is reached only through a parent already loaded `WHERE shop_id = ? AND id = ?` (sale items under a verified sale, invoice items under a verified purchase invoice, batches under a product verified by `getProduct(shopId, …)`), the child query may key on the parent id alone — the ownership check is the parent lookup, and it must stay in place.
- **The `InventoryRepository` contract is shop-scoped by signature**: `batchExists`, `getBalance`, `listMovements`, `sumMovements` and `hasOpeningStock` all take `shopId` as their first argument, and `InventoryService.listMovements`/`reconcileProduct` call `assertProduct(shopId, productId)` before reading. Do not add a method to this interface that accepts a bare `productId`.
- **SYSTEM tenant** (`tenant-system`, `is_system_tenant=1`) holds only vendor-admin accounts and is never subject to license checks. It can never be disabled, deleted, issued a license, have a license revoked, or converted to a normal tenant — `tenant-admin.service.ts` enforces this with a `SYSTEM_TENANT_PROTECTED` error on every mutating admin operation targeting it.
- **Vendor admin routes** (`/v1/admin/*`) are gated by the exact permission `tenant.manage` via `authorizeExact()`, which does **not** honor the `*` wildcard that `SUPER_ADMIN` carries — a pharmacy tenant's own SUPER_ADMIN must never be able to reach the cross-tenant admin API just because `*` matches every other permission check in the app.
- **License state** (`packages/domain-core/src/licensing/license-policy.ts`): the "current license" for a tenant is its most recently issued row, regardless of status — never "latest ACTIVE" — so revoking the newest license can't be masked by an older still-ACTIVE row. States: `VALID` while `now` is at or before `expires_at`, then immediately `BLOCKED` (`NO_LICENSE` / `LICENSE_REVOKED` / `LICENSE_EXPIRED` / `LICENSE_INVALID`, login rejected with a 403). There is no grace window after expiry. The `GRACE` result type remains in the policy union but `evaluateLicense()` does not return it. Checked at login and at refresh (`AuthService`) **and per-request** on every POS-protected route via `license-guard.middleware.ts` — see the enforcement bullet below.
- **A license expiry must be a valid ISO-8601 instant.** `licenseExpiresAtSchema` (`packages/shared-validation`) gates `issueLicenseSchema.expiresAt` with `z.string().datetime({ offset: true })` plus an explicit parse check (`createTenantSchema` no longer takes an expiry at all — see the plan-catalogue bullet below). `evaluateLicense()` backs this up with a `Number.isNaN` guard that returns `BLOCKED / LICENSE_INVALID`. Both halves matter: without the guard an unparseable `expires_at` makes every date comparison false and a freshly issued license reads back as `LICENSE_EXPIRED`, locking every user of that tenant out of the POS with a message that points support at the wrong problem.
- **License plan catalogue** (`license_plans` table, migration `026_license_plans.sql`): five fixed plans — `TRIAL` (14 days, free), `MONTH_1` (₹699), `MONTH_3` (₹2000), `MONTH_6` (₹3500), `YEAR_1` (₹5000). Durations are plain calendar-day counts, not calendar months. `createTenant()` always issues the tenant's first license from the `TRIAL` row — server-computed (`now + trialPlan.duration_days`), never from a client-supplied expiry; `createTenantSchema` has no `licenseExpiresAt` field any more. TRIAL is a one-time grant: it is excluded from the renewal picker (`GET /v1/admin/plans` returns it with `renewable: false`) and `renewLicense()` rejects `planCode: 'TRIAL'` with `409 TRIAL_NOT_RENEWABLE`.
- **Renewal is manual UPI/cash, no payment gateway.** `POST /v1/admin/tenants/:tenantId/renew` (vendor-admin only, `renewLicense()` in `tenant-admin.service.ts`) extends the license from `max(now, currentExpiry)` by the chosen plan's `duration_days`, snapshotting `license_plans.price_paise` onto the new `licenses` row (`price_paise`) so a later price change never rewrites what a historical license actually charged. `payment_note` is optional free-text bookkeeping only (e.g. a UPI transaction id) — there is no payment-status field, no gateway integration, and no webhook anywhere in this codebase. Renewal is append-only, exactly like the pre-existing manual `issueLicense()` raw-date override, which is unchanged and still available for support use (it leaves `plan_code`/`price_paise` NULL).
- **Per-request expiry enforcement** (`apps/local-server/src/shared/middleware/license-guard.middleware.ts`): every POS-protected route (`sales`, `inventory`, `customers`, `catalog`, `purchases`, `reports`, `backup`, `qr` — wired via `createProtectedPreHandlers()` in `auth.middleware.ts`) re-checks the caller's tenant license on top of the login/refresh check, closing the gap where a 15-minute access token could otherwise keep working past expiry. Result is cached per tenant for 60 seconds (`VALID`, `GRACE`, and `BLOCKED` alike — no special-casing) in one shared module-level cache; a tenant whose license expires mid-window can therefore keep making requests for up to ~60s afterward, which is expected. `renewLicense()`'s and `revokeLicense()`'s route handlers call `invalidateLicenseCache(tenantId)` immediately after their DB transaction/update commits, so a renewal or revoke takes effect within about one request rather than waiting out the TTL. The guard reuses `evaluateLicense()` unchanged — it must never reimplement expiry or status logic itself. Deliberately **not** applied to `/v1/admin/*` (the SYSTEM tenant already skips license checks) or `/v1/auth/*` (login/refresh already run the full check with a friendlier message).
- **Self-service signup grants the same one-time TRIAL as vendor-created tenants, and nothing more.** `POST /v1/auth/signup` (public, no auth) validates with `signupTenantSchema` and calls the same `createTenant()` the vendor-admin "New tenant" screen uses — a self-signed-up pharmacy is indistinguishable in the `tenants` table from a vendor-created one, gets the identical 14-day `TRIAL` license computed server-side, and is equally subject to the one-time-TRIAL and `TRIAL_NOT_RENEWABLE` rules above. It is rate-limited 5 attempts/15min keyed by `ip:tenantCode` (mirroring the login rate limit) and returns `409 CONFLICT` if the chosen Pharmacy Code is already in use.
- **Signup is intentionally unverified.** There is no email or SMS transport in this codebase, so `contactPhone`/`contactEmail` submitted at signup are unconfirmed bookkeeping, stored on the `tenants` row only — they are never written to `users.email`/`users.phone` (globally unique across tenants, migration `027_pharmacy_signup.sql`), which would otherwise let one unverified signup claim an email/phone another person owns. Real verification (email/OTP) is deferred to when a tenant tries to move off the trial, since renewal already requires manually contacting the vendor for UPI/cash payment — see the renewal bullet above. Anti-abuse for signup today is the rate limit alone.
- **Login** takes an optional `tenantCode` ("Pharmacy Code" in the UI); omitted, it defaults to the pre-existing single-tenant deployment's `DEFAULT` tenant.
- **Email-first login resolves tenant identity from the matched account, not a separately-typed code.** `POST /v1/auth/login` tries `emailLoginSchema` (`{ email, password }`) first; since `users.email` is globally unique (migration 027), `AuthService.loginWithEmail()` finds the user across every tenant and reads `shop_id → tenant_id` straight off that row, then resolves the tenant by id (`resolveActiveTenant(id, { byId: true })` — the same tenant-state check `refresh()` already uses) instead of by code. Every authorization check downstream (`is_active`, license VALID/GRACE/BLOCKED, real password verification, terminal lookup, one-active-session) is identical to the legacy Pharmacy-Code-first path — only the lookup order differs, and per-request `shop_id` scoping on every later API call is unaffected either way. Self-service signup (`POST /v1/auth/signup`) no longer takes `adminUsername`: the admin account's `users.username` is server-set to the verified `contactEmail`, and the post-signup auto-login uses this email path. Accounts with no email (seeded `admin`/`vendor-admin`, any pharmacy that signed up before this) keep using the legacy `{ tenantCode?, username, password }` body, which the login route still accepts unchanged.
- **Terminal identity is derived from a verified device key, never from a constant or the request.** The sale's `terminal_id` comes only from `request.terminal`, set by `requireRegisteredTerminal` (`terminal-key.middleware.ts`) after: JWT, `shop_id`, SHA-256(`X-Terminal-Key`), then a terminal that is `ACTIVE` **and** `terminal.shop_id == JWT.shop_id`. A body/header `terminalId` is never consulted. The login-time default terminal (`findDefaultTerminalForShop`, token `terminalId`) no longer feeds sales. The banned pattern is unchanged: a shared `'counter-1'` constant once stamped every tenant's rows with the DEFAULT tenant's terminal.
- **POS terminal licensing.** `entitlement = license_plans.included_terminals + tenants.extra_terminals`; **invariant `active + unexpired_pending <= entitlement`**, counted across the tenant's shops and enforced server-side under a `FOR UPDATE` lock on the tenant row (`terminal.service.ts`). License = terminals, not roles: sale/return/void need a licensed terminal; dashboard, products, customers, reports, settings and users do not, so an owner on a laptop consumes no slot. New tenants get **no** terminal row; the first device's `POST /v1/terminals/register` creates `POS-01` as `ACTIVE`. Additional devices use "Add POS": a `PENDING` row with a 15-minute single-use pairing code, exchanged for a **new** random device key on claim (`pairing_code` is never the `device_key`, and never authenticates). Only the vendor raises `extra_terminals` (manual UPI/cash, like renewal); lowering it below usage gives `409 TERMINAL_ENTITLEMENT_BELOW_USAGE`, and existing terminals keep working until revoked. Revoking frees the slot immediately. Multiple tabs on one key are allowed (the licence is the device, not the tab). The device key is a browser/device-installation credential in `localStorage`, **not hardware DRM**: someone who copies it can impersonate that terminal; stronger binding would need a native wrapper or device attestation.
- **Paid user-seat licensing (migration `038_user_seats.sql`), independent of POS terminal licensing above.** `entitlement = license_plans.included_user_seats + tenants.extra_user_seats`; **invariant `active users <= entitlement`**, counted across the tenant's shops and enforced server-side under a `FOR UPDATE` lock on the tenant row (`user-seats.service.ts`, function-for-function mirror of `terminal.service.ts`). The subscription's included seat is consumed by whichever user occupies it first — in practice the SUPER_ADMIN created at signup — with no per-role carve-out: "used" is every active `users` row for the tenant, full stop. A pharmacy's own SUPER_ADMIN can create additional Cashier/Inventory-Manager logins for their own shop via the self-service `POST /v1/users` (`users.manage`, `users.routes.ts`), and the vendor's existing `POST /v1/admin/tenants/:id/users` enforces the identical entitlement — neither path can bypass it. Only the vendor raises `extra_user_seats` (`PATCH /v1/admin/tenants/:id/user-seats`, manual, like `extra_terminals`); lowering it below current active usage gives `409 USER_SEAT_ENTITLEMENT_BELOW_USAGE`. Exceeding the entitlement on create gives `409 USER_SEAT_LIMIT_REACHED`. `LICENSE_ENFORCEMENT_DISABLED` (the self-hosted license kill switch, see `.claude/CLAUDE.md`) does **not** lift this — seat limits keep enforcing even with licensing itself fully disabled.
- **Vendor-admin tenant-detail queries (users, sales, purchase invoices, activity) must resolve tenant ownership through `shops.tenant_id`, and no admin endpoint other than `GET /v1/admin/tenants` may return cross-tenant rows.** `users`, `sales`, `purchase_invoices`, and `audit_logs` all carry only `shop_id` (no `tenant_id` column of their own — see the tenant-hierarchy bullet above), so every one of `listTenantUsers`/`createTenantUser`/`listTenantSales`/`listTenantPurchaseInvoices`/`listTenantActivity` (`tenant-admin-ops.service.ts`) joins `shops` and filters `shops.tenant_id = ?`. `createTenantUser`'s `shopId` input is re-verified server-side against `shops.tenant_id` before insert — a `shopId` belonging to another tenant is rejected with `404`, never trusted from the request body. These routes reuse `tenant.manage` (no new permission — see the vendor-admin-routes bullet above) and are always paginated (`pageSize` capped at 50 by `tenantListQuerySchema`), since the join has no dedicated `tenant_id` index on the child tables to page against.
- **Both the vendor's and the pharmacy's own user-creation paths can only assign an explicitly allow-listed role**, not any row that exists in `roles`. `ASSIGNABLE_SHOP_ROLE_IDS` (`assignable-roles.ts`, imported by both `tenant-admin-ops.service.ts` and `user-seats.service.ts` so the two paths can't drift) currently permits `role-cashier` and `role-inventory-manager` only; `role-super-admin` (each pharmacy's own full-access admin, created exactly once by `provisionTenant()`) and `role-vendor-admin` (the vendor's own cross-tenant role) can never be granted through either endpoint. Trusting an arbitrary valid `roleId` would let either path mint an unexpectedly privileged pharmacy account the moment the `roles` table gained another entry.
- **Phone Scanner's public routes derive `shopId` from the session row, never from the request, same rule as `requireShopId()` above — just enforced by a token hash instead of a JWT.** `POST /v1/scanner/sessions/:id/scan` and `GET .../phone-info` (`phone-scan.routes.ts`) take no `Authorization` header at all (the `t` query token is the credential, validated against `phone_scan_sessions.token_hash`), so there is no `request.auth` to read a shop from. `loadLiveSession()` (`phone-scan.service.ts`) looks the shop up from the session row itself and every downstream call (`searchProducts(shopId, ...)`) uses that value — a forged/guessed session id can therefore only ever resolve within whichever shop actually created it, and a wrong id or wrong token both return the same generic `404` so the two failure modes are indistinguishable to a caller. Session creation itself (`POST /v1/scanner/sessions`) is the only JWT-gated route in this group, gated `sales.create` like barcode search.
- **A vendor-admin password reset sets the new password directly and revokes the user's existing sessions.** There is no email/SMS transport in this codebase (see the signup-unverified bullet above), so there is no reset-link flow — `resetTenantUserPassword()` hashes and writes the new password, then sets `sessions.revoked_at` for every unrevoked session belonging to that user, so a reset takes effect immediately rather than leaving an old access/refresh token valid until it naturally expires. The plaintext password is returned to the vendor-admin caller exactly once, in that response, and is never logged or persisted anywhere else.

## WhatsApp invoice notifications

Added with migrations `029`–`030`. Source of truth:
`apps/local-server/src/application/notification-dispatcher.ts`,
`.../integration-settings.service.ts`, `.../infrastructure/notifications/`.
Screen doc: `docs/screens/shop-settings-whatsapp.md`.

### The two invariants

- **A notification failure can never change the result of `POST /v1/sales`.** The outbox row is
  written inside the sale transaction (so a rolled-back sale leaves no message), and the send
  happens afterwards, post-commit, through `kick()` — which is fire-and-forget, never awaited, and
  swallows its own errors. Provider down, timeout, 4xx, missing encryption key, bad configuration:
  the bill still completes, prints and returns `201`. This is covered by an explicit test matrix in
  `apps/local-server/src/notifications.test.ts`.
- **Every setting and every message is scoped to exactly one `shop_id`.** Pharmacy A's
  configuration must never be read, decrypted, sent, updated or used for Pharmacy B. Three
  mechanisms enforce it, each with its own test: `shop_id` on both tables and in every query;
  `requireShopId(request)` as the only source of the caller's shop (no route accepts a shop id from
  the client, and the request schemas are `.strict()`); and AES-GCM AAD binding each ciphertext to
  `shopId:setting_group:setting_key`, so a row copied across shops decrypts to `null` rather than to
  the other pharmacy's token. **There is deliberately no global Meta credential and no environment
  fallback for one.**

### Delivery rules

- **Recipient** is `sales.patient_phone`, normalized to E.164 by `normalizePhone()`. A number that
  cannot be trusted yields `null`, and then **no outbox row is written at all** — a walk-in with no
  phone simply gets no message. The country code is a constant (`+91`), not a setting, precisely so
  the sale transaction never has to read configuration.
- **Idempotency:** `UNIQUE (event_key, channel, recipient)` with
  `event_key = sale.completed:<saleId>:customer`. The invariant this states is:
  **one completed sale generates at most one WhatsApp event per recipient number.** The recipient is
  part of the identity on purpose — if the same sale were ever replayed with a corrected phone
  number, the corrected number gets its own message and the original keeps the one it already had.
  Making this "one message per sale regardless of number" is a schema change (drop `recipient` from
  the key), not a code tweak.
- **Template contract: two fixed formats, chosen per pharmacy (`whatsapp.message_format`).** UTILITY
  category, one `document` header (the invoice PDF, omitted when `attach_pdf` is off) and three body
  variables. `bill_number` (default, the original contract): **shop name, bill number, total**.
  `savings`: **amount saved, shop name, total**, where amount saved = bill MRP total − bill total
  (floored at 0, the same figure the printed bill shows as Discount / Savings), e.g. "You have saved
  {{1}} on your Bill at {{2}} and now your transaction value is {{3}}". Amounts are sent with `₹`.
  The setting must match the approved template — Meta rejects a variable count mismatch and a wrong
  order silently prints the wrong values. The parameters are built in one place,
  `invoiceTemplateParams()` (`whatsapp-meta-cloud.ts`), used by both the dispatcher and the test send.
  The provider never sends free-form text: a business-initiated WhatsApp message outside an open
  24-hour session must use a pre-approved template.
- **`NOTIFY_MODE` is a global kill switch that outranks everything**, including a fully configured
  and enabled pharmacy. It defaults to `sandbox`; only `live` sends. The server logs
  `WhatsApp notifications: SANDBOX|LIVE` once at startup so a silently-skipping deployment is never
  a mystery.
- **Event policy is enforced by the dispatcher, not at enqueue.** `notifications.on_sale_completed`
  and `notifications.min_total_paise` are checked when the row is claimed, because the sale
  transaction may not read configuration. Turning notifications off therefore stops messages being
  *sent*, not rows being *written*; suppressed rows settle to `skipped: event_disabled` or
  `skipped: below_min_total:<n>`.
- **Retry policy:** backoff `[60, 300, 1800, 7200]`s, at most 5 attempts, `attempts` incremented at
  claim time. Any 4xx is permanent and fails immediately; 5xx, 429 and timeouts are retried.
- **Delivery is at-least-once.** A process killed between the provider's 200 and `markSent` re-sends
  once after the 5-minute stale reclaim. Accepted and documented. The narrower case — a *bookkeeping*
  failure after a successful send — is **not** accepted and is handled: once the provider has
  accepted the message, the row never re-enters the retry path, even if `markSent` or the audit
  write fails. Every terminal audit row carries `outboxId` and `attempt` so a duplicate on a
  customer's phone can be traced to the reclaim that caused it.
- **`sent` means Meta accepted the message, not that the customer received it.** There are no
  delivery webhooks (they need a public HTTPS callback this LAN-deployed API does not have);
  `provider_message_id` is stored so a future callback can be correlated.

### Consent — an accepted risk, not a solved problem

**This implementation treats the presence of a phone number on a bill as consent to receive that
bill over WhatsApp.** That is an assumption, not a consent record. "The customer gave us a phone
number" and "the customer opted in to WhatsApp invoice communications" are different things, and
India's TRAI/DLT regime and Meta's own WhatsApp Business policy expect explicit opt-in for
business-initiated messaging. There is no opt-in checkbox, no consent timestamp and no
do-not-contact list in this codebase. This must be replaced with explicit, recorded
transactional-message consent before deployment anywhere applicable law or platform policy requires
it, and **before any MARKETING-category template is ever used**. Pharmacy billing data raises the
exposure here, it does not lower it. The Shop Settings section states the pharmacy's responsibility
on screen; that notice is not a substitute for a consent record.

### Configuration access

`settings.integrations` is granted to SUPER_ADMIN only (migration `029`), **and** the routes
additionally require `roleName = 'SUPER_ADMIN'` via `requireRole()`. Both are deliberate: the
permission makes the gate read like every other gate, and the role check keeps the rule true if the
permission is ever granted to another role. `settings.view`/`settings.update` — which reach the
print-header fields — do not reach integration credentials.

Secrets are AES-256-GCM in `app_settings.value_encrypted`, never returned by any route in any shape
(only `isSet` plus a four-character hint), and never written to an audit row. `SETTINGS_ENCRYPTION_KEY`
absent means secrets cannot be stored (`503`) and nothing sends; malformed means the server refuses
to start. **Losing that key makes every stored credential across every tenant unrecoverable** — it
belongs in the same backup and escrow process as the database, and rotation must add a key id rather
than replace the key (see `secret-box.ts`).

### Daily sales email to the MD

Shop Settings → **Email report** uses the same SUPER_ADMIN + `settings.integrations` gate.
The message is that shop's daily sales report (bill count, total, payment split) for one
shop-local day. It goes out at or after `email.report_hour` (default 21, Asia/Kolkata). Yesterday
is caught up if that day has no sent row. `UNIQUE (shop_id, report_date)` stops a second copy.

The schedule runs only when the report is enabled, `email.smtp_verified` and `email.md_verified`
are both true, and `NOTIFY_MODE=live`. **Test connection** logs in and sends one message from the
saved From address to the saved MD address, then sets both flags. The body never names a different
recipient. Neither flag is on the save schema. Changing host, port, TLS, username, password, or
from address clears both; changing the MD address clears `md_verified` only. A timeout or a 4xx/5xx
greeting retries up to 5 times (`[60, 300, 900, 3600]` seconds). A bad login, an unknown host, or a
rejected mailbox fails once. A failed run is shown on the Email report tab; it is not reported by
another email. This mailbox is not used for password reset or signup.

## Customer loyalty points

Full analysis: `docs/domain/customer-loyalty.md`. Earn `floor((total − loyalty discount) × pointsPer100 / 10 000)` on bills with a customer; redeem at `pointValuePaise` per point, capped by balance and amount still due; redemption is a payment-method substitute (GST unchanged). Void / full return take back earned points and restore redeemed ones; a partial return reverses a proportional rounded-down share and the completing return takes the exact remainder. The balance never goes negative (clamped). Rates are per-shop settings, off by default.

**Slice 2 as built:** a pharmacy owner requests a renewal from Settings → Subscription, or, after expiry, from the renewal-only screen reached by signing in (domain doc R10). The UPI payee comes from the server environment (`SUBSCRIPTION_UPI_VPA` + `SUBSCRIPTION_UPI_PAYEE`); the domain doc's "editable in the vendor portal" is deferred. Proof is validated by magic bytes, stored under a server-generated name, and removed again if the request insert fails. Requests need the payee configured (`409` otherwise). Reminders and the in-app expiry banner are slice 3.

**Slice 3 as built (reminders, banner, notifications):**
- *Reminders:* an hourly pass (first run 1 minute after boot, started from `startServer()` only) emails each active, non-system pharmacy's `tenants.contact_email` once per (licence, kind): `D7` (<=7 days left), `D3`, `D1`, and `EXPIRED` (only within 14 days of lapsing). Only the single most urgent applicable kind is due, so a pharmacy first seen at 2 days gets `D3`, not `D7` + `D3`. Skipped: revoked licences, pharmacies with no contact email, and pharmacies with a `PENDING` renewal request (they have already paid).
- *Gate:* subscription mail uses the platform email gate (`NOTIFY_MODE=live`, email channel enabled + live, credentials resolved) with the per-event toggle skipped; there is no separate subscription toggle. While the gate is closed the pass logs and records nothing, so reminders flow once email is switched on.
- *Notifications:* a new request emails `SUBSCRIPTION_NOTIFY_EMAIL` (if set); approve and reject email the pharmacy's contact email. All fire-and-forget after commit; a mail failure never changes a renewal.
- *Banner:* in the last 7 days an in-app banner shows on every screen; only a user with `subscription.manage` gets the Renew button, and it hides itself when a request is waiting.
- Known gaps: email only (no WhatsApp); no vendor-portal editor for the notify address or UPI payee (environment variables); reminders go to the pharmacy contact email, not to every admin user.

## Monthly WhatsApp refill reminders

Separate from the bill message above, and independently switchable (`notifications.refill_enabled`, default off).

- **Consent:** only customers with `customers.refill_opt_in = 1` (migration 064) are messaged. Default is off. Staff set it in the Customers add/edit form or the POS Checkout customer box; unticking opts out. Opting out keeps `refill_opt_in_at` as history and stamps `refill_opt_out_at`. There is **no inbound "STOP" webhook**: opt-out is staff-toggled, so tell customers to ask the counter.
- **Schedule:** `refillDue()` — before the send day: nothing; on the send day: from the send time hour:minute; after it: immediately (catch-up after downtime). Send day is 1–28 (default 25), hour 0–23 (default 10), minute 0–59 (default 0, `notifications.refill_send_minute`), shop-local (`Asia/Kolkata`). Once per calendar month per customer: outbox `event_key = refill:<customerId>:<YYYY-MM>` under the unique key `(event_key, channel, recipient)`. Customers added after the 25th are picked up on the next minute tick of that month.
- **Medicines:** distinct pharmacy product names with positive net quantity (sold minus returned) from the customer's COMPLETED sales in the last 90 days, first five then "and more"; none → "your regular medicines". It is a reminder estimate from purchase history, never a dosage or prescription statement.
- **Delivery:** the scheduler only enqueues (live and sandbox). The dispatcher decides: `NOTIFY_MODE` gate, then re-checks refill still enabled, customer still active, still opted in, phone unchanged — otherwise the row settles `skipped`. Retries and failure handling are the same as the bill message.
- **Template contract (pharmacy creates and gets it approved in Meta; the invoice template is never reused):** body only, no header, exactly two numbered variables: `{{1}}` shop name, `{{2}}` customer name (blank name → "Customer"). The medicine list is no longer sent (changed 2026-11-25 at the pharmacy's request; it is still computed for the payload and the manual click-to-chat text). A template with a third variable now fails at Meta with a parameter-count mismatch. Recommended body: "Dear {{2}}, This is a friendly monthly refill reminder from {{1}}. Please visit us or call the pharmacy to keep your medicines ready. Thank you." Meta bills each business-initiated message and requires opt-in; confirm pricing and policy before production.
- **Required settings to enable:** WhatsApp enabled, phone number ID, access token, template language, refill template name. `PUT .../notifications` with `refill_enabled: true` is refused (400) until the refill template name is stored.
- **Record:** `GET /v1/settings/integrations/refill-reminders` returns counts by status and the latest 50 rows (pending / sent / failed / skipped) for the caller's shop.
- **Not built:** SMS channel (no provider exists in this repo), inbound STOP handling, per-product days' supply.

### Refill reminder rules (frozen)
- **One reminder per customer per calendar month**, however many times the scheduler runs, whether it restarts, whether several API instances run, and even if the customer's phone number or purchases change mid-month. Enforced by `event_key = refill:<customerId>:<YYYY-MM>`: the outbox unique key covers concurrent duplicate enqueues for the same number, and the scheduler also checks by `event_key` alone before inserting, so a changed phone cannot trigger a second message. If the phone changes after enqueue but before delivery, the dispatcher skips the row (`phone_changed_or_invalid`) and the customer is not re-queued until next month.
- **Template language:** refill reminders reuse the shop's existing `whatsapp.template_lang`; there is no separate refill language setting. The refill template must be approved in that language.
- **Medicine list:** at most 5 names and at most 150 characters in total, then "and more"; a single over-long name is cut with an ellipsis.
- **Timezone:** the schedule is evaluated in `Asia/Kolkata` for every pharmacy (`shopLocalClock()`), never the server's zone.
- **Monitoring:** the status endpoint returns counts, the latest 50 rows, `configIssues` and `lastRun` (time, outcome, number queued of the last scheduler pass; in memory, per API process, cleared on restart).

### Manual refill reminders (click-to-chat)
Staff can also remind customers by hand from **Customers → Refill reminders**. This is a separate path from the automatic Cloud API send:
- **Not the API.** The Cloud API only delivers free text inside a 24-hour customer-initiated window, so the manual path builds a `https://wa.me/<digits>?text=...` link. WhatsApp (web/app) opens with the text pre-filled, from the pharmacy's own account; staff review it and press Send. It avoids Cloud API template charges only: data charges, WhatsApp Business anti-spam rules and customer consent still apply, and it does not bypass the rules for automated messaging. Never describe it as free.
- **"Opened", never "Sent".** The POS cannot know whether Send was pressed. The row badge says *Opened* and the audit action is `REFILL_REMINDER_MANUAL_OPENED` (metadata: customer id only, never the phone or message text). If the log call fails the row shows *Opened (not logged)*. `window.open()` runs synchronously from the click, before any request, so popup blockers allow it.
- **Independence from the automatic path:**

| Condition | Automatic | Manual |
|---|---|---|
| Shop `refill_enabled` | required | not required |
| Customer opted in | required | required |
| Valid phone (E.164, 8–15 digits) | required | required |
| Approved template | required | not required |
| Cloud API credentials | required | not required |
| Runs on the send day | yes | no |

- **Same medicine text** as the automatic send (`listRefillCandidates()`: 90 days, completed, net of returns, distinct, ≤150 characters, fallback "your regular medicines"). Reminder only, never a prescription or dosage recommendation.
- The list marks customers the automatic run already reached this month ("Auto-sent this month"). Manual opens never touch the outbox, so they cannot affect the once-per-month automatic rule.

### Sale pricing through the pricing engine (pricing-engine Slice 3)

`POST /v1/sales` and the POS cart now price every line with the shared engine
(`packages/shared-utils/src/pricing.ts`, spec `docs/domain/pricing-engine.md`), in this order:

1. **Ex-GST amount** — whole strips at the exact strip price, loose tablets at strip ÷ tablets (R2).
   A line charged at a typed tablet price that differs from the derived one stays tablet × quantity.
2. **MRP cap first** — the line ceiling is built from the batch's exact strip MRP (`mrp_pack_paise`,
   migration 065) or per-tablet × tablets on older batches; if price + GST would exceed it, the
   line's list value becomes the ceiling's taxable part (R4). A price under MRP is never raised.
3. **Discount before GST** — the line's discount (Dis% plus its share of Bill Discount ₹) reduces the
   ex-GST value (R3). Retail products keep the old order: discount off the GST-inclusive price (R5).
4. **GST once on the line**, CGST takes the odd paisa, SGST the remainder (R1). ₹12.38 × 10 strips at
   5% is ₹129.99 (it was ₹130.00 when GST was added per strip).

**FEFO split:** chunks of one line with identical pricing are priced on their combined quantity, and
the line's discount, taxable value and GST are shared out to the `sale_items` rows by ex-GST weight,
so the rows always sum to exactly the line the cashier saw. A split across batches with *different*
prices is still priced per batch and can differ from the cart preview (existing limitation below);
the payment-total check then rejects the bill.

**Unchanged:** `unitPricePaise` is still the per-tablet GST-inclusive figure the till shows and is
still validated against the permitted values; it now only selects which ex-GST rate applies.
`sale_items.unit_price_paise` is a display average (line total ÷ quantity) — the A4 bill's
"Price/Strip" column prints it as-is (a pre-existing label gap, not a recalculation). Printed bills,
returns and the GST Summary read stored figures only.

**Deploy web and API together.** The discount meaning changed (now ex-GST for pharmacy) and some
line totals moved by a paisa, so an old web build talking to the new API (or the reverse) will fail
the payment-total check on affected bills. On Hostinger the web and API are separate apps: push both
before pharmacies resume billing.

## Batch integrity — approved rules (Phase 1 implemented)

Approved 2026-11-05 (`docs/domain/batch-integrity.md`). **Phase 1 is implemented:** purchase Confirm refuses (422, whole invoice rolled back) a line whose batch number already exists for that product with a different expiry, checked inside the Confirm transaction with the batch row locked; one invoice may not give one product's batch two expiries; a same product + batch + expiry line only adds stock — the batch keeps its existing prices, MRP and tablets per strip (BI-1), and the product's catalog price is re-synced only when a new batch is created. Purchase Review shows the conflict on Batch No./Exp. Date and blocks Confirm. Phase 3 (write-off: reasons EXPIRED/BROKEN/LEAKED/STORAGE_FAULT/OTHER, `EXPIRED` only for a passed expiry, quantity <= batch stock, idempotent by `clientRequestId`) is approved and being built; Phase 4 supplier returns (Draft -> Sent -> Credit received, stock leaves when Sent, locked after Sent) is approved but not built. POS picker modal still pending.

1. A batch number identifies a batch within a product (`product_batches` unique on shop + product + batch number — already enforced).
2. Each batch has its own expiry, MRP, purchase price and selling price (already true).
3. Different expiry dates are never merged into one batch.
4. The till defaults to FEFO (already true).
5. Expired stock is never sold (already true).
6. Every stock reduction is a traceable, atomic stock movement with audit; never negative; never deducted twice for one request.

Purchase import: same product + batch + expiry → add stock; same product + batch + different expiry → block Confirm (server, inside the transaction); same product + new batch → new batch; different product + same batch number → separate batch. Open decisions BI-1 to BI-4 are in `docs/domain/OPEN_QUESTIONS.md`.
