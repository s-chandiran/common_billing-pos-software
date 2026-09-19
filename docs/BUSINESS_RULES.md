# Business Rules

Domain rules, validation, role/permission logic, and error handling per module. For request/response shapes see `API.md`; for schema/constraints see `DATABASE.md`.

## Authorization & Security

### Auth model

- Short-lived access tokens (JWT) in `Authorization: Bearer` header
- Long-lived refresh tokens stored **hashed** (SHA-256) in `sessions` — never JWT-only, never plaintext
- Argon2 password hashing via `@node-rs/argon2` (`memoryCost: 19456`)
- Session revocation checked on every authenticated request

### Login flow

```
POST /v1/auth/login
  → verify password (Argon2)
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
| `backups.create` | Backup create/list/verify |
| `backups.restore` | (reserved — restore not implemented) |
| `sales.return` | POST `/v1/sales/:id/return` |
| `sales.void` | POST `/v1/sales/:id/void` |
| `tenant.manage` | **Vendor-only.** `/v1/admin/*`, via `authorizeExact()` |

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
- Barcode search (`GET /v1/products/search?barcode=...`) requires `sales.create`, not `products.view` — it's a POS-time lookup, gated by the cashier permission
- Name search is prefix-first: `name LIKE 'q%'`, and only when that returns **nothing** does it retry as `name LIKE '%q%'`, reported back as `meta.matchMode`. A prefix hit is never diluted or reordered by the fallback, and never triggers the second query. A barcode lookup is an identity lookup and takes neither pass. Typed LIKE wildcards (`%`, `_`, `\`) are escaped and matched literally

`CatalogService` in `domain-core` holds business rules only; `SqliteCatalogRepository` handles SQL.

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
| Customer lookup / linking | `customers` table + fields exist; no UI, and `customerId` is ignored by `SalesService` even when supplied |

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

## Sales & Invoice

`customerId` in the sale schema is accepted but **ignored** in the MVP `SalesService` (no customer-linking logic wired despite the `customers` table existing).

### Error codes specific to sales

| Code | When |
|------|------|
| `INSUFFICIENT_STOCK` | Not enough product/batch quantity |
| `PRODUCT_EXPIRED` | Pharmacy — only expired batches remain |
| `VALIDATION_ERROR` | Payment mismatch, bad discount |
| `DUPLICATE_TRANSACTION` | Idempotency hash conflict |
| `NOT_FOUND` | Product missing/inactive |

See `DATABASE.md` §14 for the full sale-commit transaction sequence and `API.md` for the request/response shapes.

## Returns & Cancel

**Status:** Implemented (migration `018_sale_returns_voids.sql`). See `API.md` §Sales for request/response shapes and `tasks/task-013.md` for the design decisions below.

**Sale return** — `POST /v1/sales/:id/returns`, partial or full, restocks the **original batch** per line (FEFO reverse allocation resolved as same-batch, not a new/generic batch, for pharmacy expiry/batch traceability). Creates compensating `stock_movements` with `movement_type = 'SALE_RETURN'`, linked via `reference_id` to the new `sale_returns` row. `sales.status` moves to `CANCELLED` only once every line is fully returned; a partial return leaves the sale `COMPLETED` with a linked `sale_returns`/`sale_return_items` record.

**Void** — `POST /v1/sales/:id/void`, a separate endpoint from return: full-sale reversal only (no partial support), sets `sales.status = 'VOID'`, one void per sale. Reverses all line stock via `SALE_RETURN` movements tagged `reference_type = 'SALE_VOID'` (no dedicated `VOID` movement type exists in the enum). Not restricted to same business day — that constraint was considered but not implemented; revisit if needed.

Both endpoints require a manager-level permission (`sales.return` / `sales.void`) that the seeded `CASHIER` role does not have.

**Partial returns** — supported: a return request lists `{ saleItemId, quantity }` pairs; each line's tax/MRP refund is prorated from the original line's per-unit amounts. Over-return (requesting more than `quantity - already returned` on a line) is rejected with `VALIDATION_ERROR`. Payment-method-level refund tracking (e.g. which payment a cash vs. card refund came from) is out of scope — only the stock/status/amount side is implemented.

**Document numbering** — returns and voids each get their own number from a dedicated `return_sequences` table (keyed by shop + document type + date), separate from `invoice_sequences`, so the statutory sales invoice sequence is never disrupted by a return/void.

| Item | Ready |
|------|-------|
| `SaleStatus` type includes `CANCELLED`/`VOID` | Yes |
| `SALE_RETURN` movement type in enum | Yes |
| Return tables (`sale_returns`, `sale_return_items`, `sale_voids`, `return_sequences`) | Yes |
| Return/void API | Yes |
| UI for returns/void | No — API only, see `tasks/task-013.md` |

Dependencies once built: audit log (for return authorization trail), payment reversal logic.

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
| `LICENSE_EXPIRED` | 403 | Past `expires_at` **and** past the 7-day grace window |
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

## Multi-tenancy and licensing

- **Tenant hierarchy**: `tenants` → `shops` (via `shops.tenant_id`) → everything else (via `shop_id`, unchanged). No table other than `shops` carries `tenant_id` — tenant identity for any other row is always derived by joining through `shops.tenant_id`.
- **Isolation invariant**: every pharmacy business route must derive its operating `shopId` from `request.auth.shopId` (the authenticated user's own shop), never from a client-supplied query/body/path parameter. A route that must accept a shop id from the client has to explicitly compare it against `request.auth.shopId` and reject a mismatch.
- **`requireShopId(request)` is the only way to read the caller's shop** (`shared/middleware/auth.middleware.ts`). It throws `401 UNAUTHORIZED` when `request.auth` is absent. Route modules previously used `request.auth?.shopId ?? 'default'`; that fallback is banned, because on a multi-pharmacy database it silently serves the `default` pharmacy's rows to any request that reaches a handler without a token.
- **A client-supplied row id is not proof of ownership.** Any route taking an `:id` for a shop-scoped row must resolve it through a shop-filtered query, so an id belonging to another pharmacy returns `404 NOT_FOUND` rather than that pharmacy's data. Where a repository method is reached only through a parent already loaded `WHERE shop_id = ? AND id = ?` (sale items under a verified sale, invoice items under a verified purchase invoice, batches under a product verified by `getProduct(shopId, …)`), the child query may key on the parent id alone — the ownership check is the parent lookup, and it must stay in place.
- **The `InventoryRepository` contract is shop-scoped by signature**: `batchExists`, `getBalance`, `listMovements`, `sumMovements` and `hasOpeningStock` all take `shopId` as their first argument, and `InventoryService.listMovements`/`reconcileProduct` call `assertProduct(shopId, productId)` before reading. Do not add a method to this interface that accepts a bare `productId`.
- **SYSTEM tenant** (`tenant-system`, `is_system_tenant=1`) holds only vendor-admin accounts and is never subject to license checks. It can never be disabled, deleted, issued a license, have a license revoked, or converted to a normal tenant — `tenant-admin.service.ts` enforces this with a `SYSTEM_TENANT_PROTECTED` error on every mutating admin operation targeting it.
- **Vendor admin routes** (`/v1/admin/*`) are gated by the exact permission `tenant.manage` via `authorizeExact()`, which does **not** honor the `*` wildcard that `SUPER_ADMIN` carries — a pharmacy tenant's own SUPER_ADMIN must never be able to reach the cross-tenant admin API just because `*` matches every other permission check in the app.
- **License state** (`packages/domain-core/src/licensing/license-policy.ts`): the "current license" for a tenant is its most recently issued row, regardless of status — never "latest ACTIVE" — so revoking the newest license can't be masked by an older still-ACTIVE row. States: `VALID`, `GRACE` (7 days past `expires_at`, login succeeds with a warning), `BLOCKED` (`NO_LICENSE` / `LICENSE_REVOKED` / `LICENSE_EXPIRED` / `LICENSE_INVALID`, login rejected with a 403). Checked at login and at refresh (`AuthService`) **and per-request** on every POS-protected route via `license-guard.middleware.ts` — see the enforcement bullet below.
- **A license expiry must be a valid ISO-8601 instant.** `licenseExpiresAtSchema` (`packages/shared-validation`) gates `issueLicenseSchema.expiresAt` with `z.string().datetime({ offset: true })` plus an explicit parse check (`createTenantSchema` no longer takes an expiry at all — see the plan-catalogue bullet below). `evaluateLicense()` backs this up with a `Number.isNaN` guard that returns `BLOCKED / LICENSE_INVALID`. Both halves matter: without the guard an unparseable `expires_at` makes every date comparison false and a freshly issued license reads back as `LICENSE_EXPIRED`, locking every user of that tenant out of the POS with a message that points support at the wrong problem.
- **License plan catalogue** (`license_plans` table, migration `026_license_plans.sql`): five fixed plans — `TRIAL` (14 days, free), `MONTH_1` (₹699), `MONTH_3` (₹2000), `MONTH_6` (₹3500), `YEAR_1` (₹5000). Durations are plain calendar-day counts, not calendar months. `createTenant()` always issues the tenant's first license from the `TRIAL` row — server-computed (`now + trialPlan.duration_days`), never from a client-supplied expiry; `createTenantSchema` has no `licenseExpiresAt` field any more. TRIAL is a one-time grant: it is excluded from the renewal picker (`GET /v1/admin/plans` returns it with `renewable: false`) and `renewLicense()` rejects `planCode: 'TRIAL'` with `409 TRIAL_NOT_RENEWABLE`.
- **Renewal is manual UPI/cash, no payment gateway.** `POST /v1/admin/tenants/:tenantId/renew` (vendor-admin only, `renewLicense()` in `tenant-admin.service.ts`) extends the license from `max(now, currentExpiry)` by the chosen plan's `duration_days`, snapshotting `license_plans.price_paise` onto the new `licenses` row (`price_paise`) so a later price change never rewrites what a historical license actually charged. `payment_note` is optional free-text bookkeeping only (e.g. a UPI transaction id) — there is no payment-status field, no gateway integration, and no webhook anywhere in this codebase. Renewal is append-only, exactly like the pre-existing manual `issueLicense()` raw-date override, which is unchanged and still available for support use (it leaves `plan_code`/`price_paise` NULL).
- **Per-request expiry enforcement** (`apps/local-server/src/shared/middleware/license-guard.middleware.ts`): every POS-protected route (`sales`, `inventory`, `customers`, `catalog`, `purchases`, `reports`, `backup`, `qr` — wired via `createProtectedPreHandlers()` in `auth.middleware.ts`) re-checks the caller's tenant license on top of the login/refresh check, closing the gap where a 15-minute access token could otherwise keep working past expiry. Result is cached per tenant for 60 seconds (`VALID`, `GRACE`, and `BLOCKED` alike — no special-casing) in one shared module-level cache; a tenant whose license expires mid-window can therefore keep making requests for up to ~60s afterward, which is expected. `renewLicense()`'s and `revokeLicense()`'s route handlers call `invalidateLicenseCache(tenantId)` immediately after their DB transaction/update commits, so a renewal or revoke takes effect within about one request rather than waiting out the TTL. The guard reuses `evaluateLicense()` unchanged — it must never reimplement expiry/grace/status logic itself. Deliberately **not** applied to `/v1/admin/*` (the SYSTEM tenant already skips license checks) or `/v1/auth/*` (login/refresh already run the full check with a friendlier message).
- **Self-service signup grants the same one-time TRIAL as vendor-created tenants, and nothing more.** `POST /v1/auth/signup` (public, no auth) validates with `signupTenantSchema` and calls the same `createTenant()` the vendor-admin "New tenant" screen uses — a self-signed-up pharmacy is indistinguishable in the `tenants` table from a vendor-created one, gets the identical 14-day `TRIAL` license computed server-side, and is equally subject to the one-time-TRIAL and `TRIAL_NOT_RENEWABLE` rules above. It is rate-limited 5 attempts/15min keyed by `ip:tenantCode` (mirroring the login rate limit) and returns `409 CONFLICT` if the chosen Pharmacy Code is already in use.
- **Signup is intentionally unverified.** There is no email or SMS transport in this codebase, so `contactPhone`/`contactEmail` submitted at signup are unconfirmed bookkeeping, stored on the `tenants` row only — they are never written to `users.email`/`users.phone` (globally unique across tenants, migration `027_pharmacy_signup.sql`), which would otherwise let one unverified signup claim an email/phone another person owns. Real verification (email/OTP) is deferred to when a tenant tries to move off the trial, since renewal already requires manually contacting the vendor for UPI/cash payment — see the renewal bullet above. Anti-abuse for signup today is the rate limit alone.
- **Login** takes an optional `tenantCode` ("Pharmacy Code" in the UI); omitted, it defaults to the pre-existing single-tenant deployment's `DEFAULT` tenant.
- **Terminal identity is derived from the user's shop, never from a constant.** `AuthService.login()` resolves the shop's oldest active terminal through `TerminalRepository.findDefaultTerminalForShop()`, stores it on the `sessions` row, and carries it in the access token; `requireTerminalId(request)` is the only way a route may read it, and it raises `409 NO_ACTIVE_TERMINAL` rather than falling back. The banned pattern is the shop-id one repeated a level down: a shared `DEFAULT_TERMINAL_ID = 'counter-1'` constant stamped every tenant's `sales`, `idempotency_records` and `sessions` rows with the DEFAULT tenant's terminal, while the per-tenant terminal created by `createTenant()` went unused.
- **Vendor-admin tenant-detail queries (users, sales, purchase invoices, activity) must resolve tenant ownership through `shops.tenant_id`, and no admin endpoint other than `GET /v1/admin/tenants` may return cross-tenant rows.** `users`, `sales`, `purchase_invoices`, and `audit_logs` all carry only `shop_id` (no `tenant_id` column of their own — see the tenant-hierarchy bullet above), so every one of `listTenantUsers`/`createTenantUser`/`listTenantSales`/`listTenantPurchaseInvoices`/`listTenantActivity` (`tenant-admin-ops.service.ts`) joins `shops` and filters `shops.tenant_id = ?`. `createTenantUser`'s `shopId` input is re-verified server-side against `shops.tenant_id` before insert — a `shopId` belonging to another tenant is rejected with `404`, never trusted from the request body. These routes reuse `tenant.manage` (no new permission — see the vendor-admin-routes bullet above) and are always paginated (`pageSize` capped at 50 by `tenantListQuerySchema`), since the join has no dedicated `tenant_id` index on the child tables to page against.
- **A vendor admin creating a pharmacy user can only assign an explicitly allow-listed role**, not any row that exists in `roles`. `ALLOWED_TENANT_USER_ROLE_IDS` (`tenant-admin-ops.service.ts`) currently permits `role-cashier` and `role-inventory-manager` only; `role-super-admin` (each pharmacy's own full-access admin, created exactly once by `provisionTenant()`) and `role-vendor-admin` (the permission this whole router runs under) can never be granted through this endpoint. Trusting an arbitrary valid `roleId` would let a vendor admin mint an unexpectedly privileged pharmacy account the moment the `roles` table gained another entry.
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
- **Template contract is frozen.** `invoice_generated`, UTILITY category: one `document` header (the
  invoice PDF, omitted when `attach_pdf` is off) and three body variables in this order — **shop
  name, bill number, total**. The provider never sends free-form text: a business-initiated WhatsApp
  message outside an open 24-hour session must use a pre-approved template. Changing the parameter
  order means re-approving the template with Meta.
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
