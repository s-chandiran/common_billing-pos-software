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
- `authorize(permission)` — checks `hasPermission(auth.permissions, code)`

`SUPER_ADMIN` role receives `*`, expanded to all permissions at seed time.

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
| `backups.create` | Backup create/list/verify |
| `backups.restore` | (reserved — restore not implemented) |

### Seeded roles

| Role | Permissions |
|------|-------------|
| `SUPER_ADMIN` | All (`*`) |
| `CASHIER` | `sales.create`, `sales.view`, `customers.create`, `customers.view` |
| `INVENTORY_MANAGER` | `products.create`, `products.update`, `products.view`, `inventory.adjust`, `inventory.view`, `purchases.create` |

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

`CatalogService` in `domain-core` holds business rules only; `SqliteCatalogRepository` handles SQL.

## Inventory Ledger

> **Core principle:** `stock_movements` = source of truth. `inventory_balances` = projection. Never update `inventory_balances` without a corresponding movement row.

- **One opening stock per product** — a second attempt returns `409 CONFLICT`
- Opening stock accepts an optional `batchId` for pharmacy products — updates `product_batches.quantity` atomically in the same transaction
- Adjustments (`direction: IN | OUT`) — `OUT` rejects if the result would be negative (`422 INSUFFICIENT_STOCK`)
- Sales write `movement_type = 'SALE'` with `reference_type = 'SALE'`, `reference_id = saleId`, negative `quantity_change`
- Shared helper `recordStockMovementSync()` (`stock-movement.ts`) is used by both inventory and sales repositories within the same transaction, guaranteeing the movement+projection pair is atomic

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
throw new DomainError('INSUFFICIENT_STOCK', 'Insufficient stock for this operation');
```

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
- **License state** (`packages/domain-core/src/licensing/license-policy.ts`): the "current license" for a tenant is its most recently issued row, regardless of status — never "latest ACTIVE" — so revoking the newest license can't be masked by an older still-ACTIVE row. States: `VALID`, `GRACE` (7 days past `expires_at`, login succeeds with a warning), `BLOCKED` (`NO_LICENSE` / `LICENSE_REVOKED` / `LICENSE_EXPIRED` / `LICENSE_INVALID`, login rejected with a 403). Checked at login and at refresh, not on every request.
- **A license expiry must be a valid ISO-8601 instant.** `licenseExpiresAtSchema` (`packages/shared-validation`) gates both `createTenantSchema.licenseExpiresAt` and `issueLicenseSchema.expiresAt` with `z.string().datetime({ offset: true })` plus an explicit parse check. `evaluateLicense()` backs this up with a `Number.isNaN` guard that returns `BLOCKED / LICENSE_INVALID`. Both halves matter: without the guard an unparseable `expires_at` makes every date comparison false and a freshly issued license reads back as `LICENSE_EXPIRED`, locking every user of that tenant out of the POS with a message that points support at the wrong problem.
- **Login** takes an optional `tenantCode` ("Pharmacy Code" in the UI); omitted, it defaults to the pre-existing single-tenant deployment's `DEFAULT` tenant.
- **Terminal identity is derived from the user's shop, never from a constant.** `AuthService.login()` resolves the shop's oldest active terminal through `TerminalRepository.findDefaultTerminalForShop()`, stores it on the `sessions` row, and carries it in the access token; `requireTerminalId(request)` is the only way a route may read it, and it raises `409 NO_ACTIVE_TERMINAL` rather than falling back. The banned pattern is the shop-id one repeated a level down: a shared `DEFAULT_TERMINAL_ID = 'counter-1'` constant stamped every tenant's `sales`, `idempotency_records` and `sessions` rows with the DEFAULT tenant's terminal, while the per-tenant terminal created by `createTenant()` went unused.
