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
| POST | `/v1/auth/login` | Public | `{ email, password }` (`emailLoginSchema`, tried first) **or** `{ tenantCode?, username, password }` (`loginSchema`, legacy fallback) | Returns `{ accessToken, refreshToken, expiresInSeconds, user, tenant, shop, terminal, licenseWarning?, license? }`. The email body is tried first — since it has no `tenantCode`/`username`, a legacy request body falls through to `loginSchema` automatically. `{ email, password }` resolves the account by `users.email` (globally unique) across every tenant via `AuthService.loginWithEmail()`, reading `tenant_id` off the matched row instead of a separately-typed Pharmacy Code; `{ tenantCode?, username, password }` resolves the tenant by code first, then the username inside it, via `AuthService.login()`. Every authorization check after that (license state, real password verification, terminal lookup, one-active-session) is identical for both. `license` (`{ planCode, planName, expiresAt }`) is present for a VALID license — it backs the web app's top-nav plan badge — and is omitted for the SYSTEM tenant or when `LICENSE_ENFORCEMENT_DISABLED` skips the license lookup entirely. The first instant after `expiresAt` is rejected with `403 LICENSE_EXPIRED`; there is no grace window, so an expired pharmacy does not receive `licenseWarning`. `409 ALREADY_LOGGED_IN` ("Already logged in on another device. Please log out there first.") when the account has a session active within the last 15 min (the vendor SYSTEM tenant is exempt); sessions idle longer are revoked and the login proceeds. |
| POST | `/v1/auth/login` (vendor-portal accounts) | Public | same bodies as above | **Second factor.** For an account in the SYSTEM tenant, or holding the literal `tenant.manage` permission (`'*'` does not count), a correct password returns `200 { mfaRequired: true, mfaToken, expiresInSeconds: 600, maskedEmail }` and **no session, no `accessToken`, no `refreshToken`**. An account with no `users.email` gets `403 FORBIDDEN` ("No email address is set…") and no token. Unless `ADMIN_OTP_DISABLED=true` (emergency, audited as `ADMIN_MFA_BYPASSED`), the only way on is the two routes below. A gated login from a caller that did not opt into the challenge flow is `403`. |
| POST | `/v1/auth/admin-otp/send` | `Authorization: Bearer <mfaToken>` | `{}` | Emails a fresh 6-digit code to the account's own `users.email` and supersedes any earlier code of that challenge. `200 { maskedEmail, resendAfterSeconds: 60 }`. `401 UNAUTHORIZED` for a missing/expired/forged token or a completed/expired challenge. `429 TOO_MANY_ATTEMPTS` (`details.retryAfterSeconds`) inside the 60 s cooldown or past 5 sends/hour/user (counted in the database, so it holds across instances and superseded rows). `503` when the mail could not be sent (production never falls back to logging the code). IP limit 10 / 15 min. |
| POST | `/v1/auth/admin-otp/verify` | `Authorization: Bearer <mfaToken>` | `{ code }` | Consumes the code and completes the challenge in one transaction (together with the `ADMIN_OTP_VERIFIED` audit row — if the audit cannot be written, nothing is consumed and no session is issued), then returns the normal login result (`accessToken`, `refreshToken`, …). `400 INVALID_CODE` for wrong / expired / superseded / consumed / exhausted (5 attempts per code, taken atomically). One challenge yields at most one session. IP limit 30 / 15 min. The MFA token is signed with its own key, so it is rejected by `/v1/auth/refresh`, `/logout` and every authenticated route. |
| GET | `/v1/auth/signup/config` | Public | — | `200 { verifyPhone }` — whether signup also requires a WhatsApp code for the mobile number (`SIGNUP_VERIFY_PHONE`, default `false`). The form uses it to show or hide the mobile Verify button; the server enforces it regardless. Rate-limited 30 / 15 min per IP. |
| POST | `/v1/auth/signup/send-code` | Public | `{ channel: 'email'\|'phone', target }` (`sendSignupCodeSchema`) | Issues a 6-digit one-time code (10 min expiry) to the email (platform SMTP) or WhatsApp number (platform Meta Cloud number). If the email/phone already belongs to a user: `409 CONFLICT` ("…already used by another account. Sign in instead, or use password reset.") and **no code is sent**. Otherwise `200 { sent: true, message }`. This deliberately reveals that an address is registered (product decision, matches the reference signup); the brakes are the IP limit and the per-target limits. Per-target limits: 60 s resend cooldown, 5/hour, 10/day (`429 TOO_MANY_ATTEMPTS`). Nothing leaves the server unless `NOTIFY_MODE=live`; in sandbox the code is logged. With `SIGNUP_VERIFY_PHONE=false`, `channel: 'phone'` is refused with `400` ("Mobile number verification is not enabled."). |
| POST | `/v1/auth/signup/check-availability` | Public | `{ email, phone }` (`checkSignupAvailabilitySchema`) | Used when the sign-up Account step is submitted, before the Shop step. Returns `{ emailTaken, phoneTaken }` using the same normalization as send-code (lower-cased email, E.164 phone); malformed values are `400`. Reveals registered addresses on purpose. With `SIGNUP_VERIFY_PHONE=false`, `phoneTaken` is always `false` (an unverified number must not block anyone). Rate-limited 20 / 15 min per IP. |
| POST | `/v1/auth/signup/verify-code` | Public | `{ channel, target, code }` (`verifySignupCodeSchema`) | Checks the code against the newest live row for exactly that target. `400 INVALID_CODE` for wrong/expired/superseded/exhausted (5 wrong attempts kill the code). Returns `{ verified: true }`. |
| POST | `/v1/auth/signup` | Public | `{ displayName, adminPassword, contactName, contactEmail, contactPhone }` (`signupTenantSchema`) | Self-service pharmacy signup. **No `tenantCode` — the server generates the Pharmacy Code** (`PH` + 6 chars; returned as `tenant.code`). **No `adminUsername`** — the admin account's `users.username` is set server-side to the verified `contactEmail`, since this account signs in with email + password. Email and phone must both have been verified (`400 VERIFICATION_REQUIRED` otherwise); verification is consumed in the same transaction as tenant + shop + admin user + 14-day `TRIAL` license, so a failed signup keeps the codes valid. Writes verified values to `users.email`/`users.phone` and `tenants.contact_*`. `409 CONFLICT` if the contact was registered meanwhile (generic wording). Logs the admin straight in via `AuthService.loginWithEmail()` (same response shape as `/v1/auth/login`), then sends a best-effort welcome email/WhatsApp. Rate-limited by **client IP alone**. See `docs/screens/signup.md`. |
| POST | `/v1/auth/refresh` | Public | `{ refreshToken }` | Looks up session by hashed token, rejects if revoked/expired, issues new access token. Rate-limited 60/15min per IP. |
| POST | `/v1/auth/logout` | Public (requires refresh token) | `{ refreshToken }` | Revokes the session; returns `{ loggedOut: true }`. Rate-limited 60/15min per IP. |

### Rate limiting

`@fastify/rate-limit` is registered with `global: false`, so only routes that opt in via
`config.rateLimit` are throttled:

| Route | Limit | Key |
|-------|-------|-----|
| `POST /v1/auth/login` | 5 **failed** attempts / 15 min (not `@fastify/rate-limit` — `LoginFailureLimiter`, see below) | SHA-256 of `ip:tenantCode:username` (legacy body), or `ip:'':email` (email body — same key function, empty tenant-code segment) |
| `POST /v1/auth/signup` | 5 / 15 min | `ip` |
| `POST /v1/auth/signup/send-code` | 10 / 15 min | `ip` (plus per-target limits in the service) |
| `POST /v1/auth/signup/verify-code` | 30 / 15 min | `ip` |
| `POST /v1/auth/signup/check-availability` | 20 / 15 min | `ip` |
| `GET /v1/auth/signup/config` | 30 / 15 min | `ip` |
| `POST /v1/auth/refresh` | 60 / 15 min | `ip` |
| `POST /v1/auth/logout` | 60 / 15 min | `ip` |

All of these exceed with `429` and `{ code: 'TOO_MANY_ATTEMPTS' }`.

**Login counts failures only** (`shared/security/login-failure-limiter.ts`). Each attempt
reserves a slot synchronously before the password check (so a parallel burst cannot slip past
the cap); a `UNAUTHORIZED` result keeps it, any other outcome (`ALREADY_LOGGED_IN`, licence,
disabled tenant) refunds it, and a successful login clears the key. The 429 carries
`Retry-After`. State is per API process — a multi-instance deployment needs a shared store
(DB table or Redis) behind the same class; compose runs one instance.

**Send-code** additionally serializes per channel + target with a MySQL named lock
(`withNamedLock`), and its hourly/daily caps count only codes a provider accepted
(`signup_verifications.sent_at`, migration `048`). The 60 s cooldown counts every issued code.

nginx in front of the API adds two per-IP zones: `api_per_ip` 50 r/s (burst 100) for `/api/`
and `/v1/`, and `public_per_ip` 10 r/s (burst 20) for `/v1/auth/*` and `/v1/scanner/*` (with
or without the `/api` prefix).

**Every one of these depends on `request.ip` being the real client.** Fastify only reads
`X-Forwarded-For` when `trustProxy` is set, which comes from the `TRUST_PROXY` env var
(`config/index.ts`) and is **off by default**. Behind a reverse proxy with it off, every
request carries the proxy's address: the login key collapses to `:tenantCode:username` in
practice, so anyone can lock out a known account, and the IP-keyed limits become global
counters. With it on while the API is directly exposed, a client can forge the header and
skip the limits entirely. It must match the deployment's real topology — `docker-compose.yml`
sets `TRUST_PROXY=true` because nginx fronts the API there.
| GET | `/v1/settings` | Bearer + `settings.view` | — | Returns shop settings for the authenticated user's shop (includes `logoPath` and the complete `receiptHeader` print config) |
| PUT | `/v1/settings` | Bearer + `settings.update` | `updateShopSettingsSchema` (see below) | Updates shop settings; `404` if shop not found |
| POST | `/v1/settings/logo` | Bearer + `settings.update` | Multipart field `file` (PNG/JPEG/WEBP/SVG, ≤10MB) | Stores the shop logo to disk, records it in `shop_logo_history` (previous file is **kept**, previous row demoted to non-current), returns updated shop settings. PNG/JPEG/WEBP only (SVG answers `400`) |
| GET | `/v1/settings/logo/history` | Bearer + `settings.view` | — | Up to 50 logo changes for the caller's shop, newest first: `id, fileName, originalName, uploadedBy, uploadedByName, uploadedAt, isCurrent` |
| GET | `/v1/settings/logo/history/:id` | Bearer + `settings.view` | — | Streams one past logo's bytes; `404` for an id that belongs to another shop |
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

Login/session model: short-lived JWT access token in `Authorization: Bearer` (15 minutes, `ACCESS_TOKEN_TTL_SECONDS`); long-lived refresh token (7 days) stored **hashed** (SHA-256) in `sessions`, not JWT-only. Argon2 password hashing (`@node-rs/argon2`). Session revocation checked on every authenticated request via `isSessionRevoked()`.

The POS web client uses `POST /v1/auth/refresh` transparently: any `401` triggers one silent refresh
and one retry of the original request (`fetchWithAuthRetry()` in `apps/web/src/api/client.ts`). The
endpoint returns a **new access token only** — there is no refresh-token rotation, so the refresh
token issued at login stays valid for its full 7 days and the client keeps reusing it. A failed
refresh ends the session client-side and returns the operator to the Login screen. The vendor-admin
portal does not use this path.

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
| GET | `/v1/products/search` | `sales.create` | Query `{ q?, barcode?, limit? }` (`productSearchSchema`) — requires `q` or `barcode`, else `400 VALIDATION_ERROR`. `q` is **two-pass**: a case-insensitive prefix match on `products.name` (`LIKE '<q>%'`) and, **only when that returns zero rows**, a retry as a substring match (`LIKE '%<q>%'`). The response reports which pass produced the rows as `meta.matchMode` (`'PREFIX' \| 'CONTAINS' \| 'BARCODE'`); `data` is still the plain product array. LIKE wildcards in `q` (`%`, `_`, `\`) are escaped, so they match literally. `barcode` is an identity lookup — it never takes either name pass. It checks `product_batches.label_barcode` for this shop **first**; a hit returns the product with `pinnedBatchId` set to that batch (batch number, expiry, MRP and strip pricing are that batch's, and `availableQuantity` is `min` of that batch's quantity and the product ledger). Otherwise it is an exact match against **either** `product_barcodes.barcode` or `product_qrcodes.qrcode`, with no `pinnedBatchId` (earliest-expiry still applies). See `docs/screens/barcode-labels.md` and `docs/screens/pos-checkout.md` |
| GET | `/v1/products/label-batches` | `products.view` | In-stock batches (`quantity > 0`, active product) for the caller's shop: product id and name, batch id, batch number, expiry, per-tablet `mrpPaise`, `unitsPerPack`, quantity, `labelBarcode` (`null` until that batch is printed). Read-only — opening the screen does not assign codes |
| POST | `/v1/products/label-batches` | `products.view` | Body `{ batchIds: uuid[] }` (`assignLabelBarcodesSchema`, 1–500). Assigns an `NXB` + 6-digit code only to those batches, and only when `label_barcode` is still null (retried on collision with `product_batches.label_barcode`, `product_barcodes`, or `product_qrcodes`). A batch that already has a code is returned unchanged. Every id must belong to the caller's shop — `404` otherwise. Returns `{ batchId, labelBarcode }[]` |
| GET | `/v1/products/:id` | `products.view` | Single product |
| POST | `/v1/products` | `products.create` | See `createProductSchema` below. `201` |
| PATCH | `/v1/products/:id` | `products.update` | Partial update (`updateProductSchema` = `createProductSchema.partial()`) — only `name`, `sku`, `categoryId`, `sellingPricePaise`, `gstRatePercent` are currently wired to the repository patch |
| GET | `/v1/products/:productId/batches` | `products.view` | List batches for a product |
| POST | `/v1/products/:productId/batches` | `products.create` | See `createBatchSchema` below. `201` |
| PATCH | `/v1/products/:productId/batches/:batchId` | `products.update` | Partial update of a batch's descriptive/pricing fields (`updateBatchSchema`): `batchNumber`, `expiryDate`, `purchasePricePaise`, `sellingPricePaise`, `mrpPaise`, `mrpPackPaise`, `unitsPerPack`, `unitSellingPricePaise`. `mrpPackPaise` (exact strip MRP, migration 065) wins over `mrpPaise`: the server stores it and derives the per-tablet `mrp_paise`; a `mrpPaise`-only edit clears the stored strip MRP; a `unitsPerPack`-only change re-derives `mrp_paise` from the stored strip MRP. `unitSellingPricePaise` is always derived server-side as strip ÷ units. A changed `purchasePricePaise` clears `purchase_price_pack_paise` and the 054 original-amount columns. No MRP ceiling is enforced here (ex-GST price; GST is capped at MRP at sale time). Response `ProductBatch` includes `mrpPackPaise` / `purchasePricePackPaise` (null on older batches). **Never accepts `quantity`** — correct a batch's quantity via `POST /v1/inventory/adjustments` instead, so the change is audit-tracked through `recordStockMovement` |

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

`updateBatchSchema` (all fields optional, PATCH semantics):

```typescript
{
  batchNumber?: string,
  expiryDate?: string,             // YYYY-MM-DD
  purchasePricePaise?: number,
  sellingPricePaise?: number,
  mrpPaise?: number,
  unitsPerPack?: number | null,    // tablets per strip
  unitSellingPricePaise?: number | null, // per-tablet price
  // no `quantity` field — see the route table above
}
// refine: sellingPricePaise <= mrpPaise when both are given in the same request;
// the route additionally re-checks against the batch's existing stored value when
// only one of the two is sent
```

**Not documented in the old per-module docs but present in code:** `GET /v1/products` (list all), `PATCH` field-level whitelist, `gstRatePercent` on products/batches.

Every product returned by `GET /v1/products`, `GET /v1/products/search` and `GET /v1/products/:id` also carries two server-computed stock fields (`hydrateProduct()` in `catalog.repository.ts`): `availableQuantity` (units sellable right now — non-expired batch stock for pharmacy products, `inventory_balances.quantity` otherwise) and `totalReceivedQuantity` (lifetime units ever added via `stock_movements` with a positive `quantity_change` — opening stock, purchases, adjustments in, transfers in, sale returns). Neither is accepted on write. A pharmacy product with an in-stock, unexpired batch also carries `catalogBatch` (`expiryDate`, per-tablet `mrpPaise`, `unitsPerPack`, whole-strip ex-GST `sellingPricePaise`, `quantity`) for the Inventory row. A label-barcode search replaces that snapshot with the pinned batch. Checkout does not read `catalogBatch`; the coherent-set fields (`batchSellingPricePaise`, `batchUnitsPerPack`, `batchUnitSellingPricePaise`) are unchanged.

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
| POST | `/v1/inventory/batches/:batchId/write-off` | `inventory.adjust` | Expiry/damage write-off (`writeOffSchema`: `quantity`, `reasonCode` `EXPIRED\|BROKEN\|LEAKED\|STORAGE_FAULT\|OTHER`, `notes?`, `clientRequestId`). One transaction: batch row locked `FOR UPDATE` (shop-scoped, foreign id `404`), `EXPIRED` only when the batch expiry is before the shop-local day, `OTHER` needs a note, quantity <= batch stock (`INSUFFICIENT_STOCK`); movement type `EXPIRED` (reason EXPIRED) or `DAMAGE`, `reference_type STOCK_WRITE_OFF`. The batch row is kept. `201` with the record; a repeated `clientRequestId` answers `200` with the first record and deducts nothing (`409` if that id was used for another batch) |
| GET | `/v1/inventory/write-offs` | `inventory.view` | Shop-scoped, paginated (`page`, `pageSize` <= 100), optional `batchId` / `productId`; `meta: { page, pageSize, total }` |
| GET | `/v1/inventory/products/:productId/reconcile` | `inventory.view` | Ledger vs. projection reconciliation for a product. `404 NOT_FOUND` if the product is not in the caller's shop |

`openingStockSchema`: `{ productId: uuid, quantity: int > 0, batchId?: uuid|null, notes?: string|null }`

`adjustmentSchema`: `{ productId: uuid, direction: 'IN'|'OUT', quantity: int > 0, batchId?: uuid|null, notes?: string|null }`

Both `createdBy` on the movement come from the authenticated user (`request.auth.sub`), not the request body.

## Sales (`sales.routes.ts`)

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/v1/sales` | `sales.view` | Paginated bill list for the Sales screen. Query per `saleSearchSchema` below |
| POST | `/v1/sales` | `sales.create` | See `createSaleSchema` below. `201` |
| GET | `/v1/sales/:id` | `sales.view` | One bill as JSON for the read-only detail view: `{ id, invoiceNumber, status, createdAt, subtotalPaise, discountPaise, taxPaise, totalPaise, patient/doctor fields, items[{ productName, batchNumber, expiryDate, quantity, unitPricePaise, lineTotalPaise, cgst/sgst rate+paise, … }], payments[{ method, amountPaise }] }`. Shop-scoped (`findSaleDetail`): unknown **or another pharmacy's** id → `404`. |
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
  customerId?: string, // uuid — only bills linked to this customer (s.customer_id); used by Customers → History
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
  customerId?: string,           // uuid — written to sales.customer_id; must be an ACTIVE customer of the caller's shop, else 404 "Customer not found" (checked inside the sale transaction)
  items: [{
    productId: string,           // uuid
    quantity: number,            // integer, > 0
    unitPricePaise?: number,     // integer, >= 0 — the web POS sends this only for products with strip/tablet pricing set (quantity is always the base tablet count regardless). Server re-resolves permitted prices from the FEFO-allocated batch/product at commit time and rejects any value that isn't one of them — see BUSINESS_RULES.md § Strip/tablet pricing.
    discountPaise?: number,      // integer, >= 0 — pharmacy: EX-GST discount, taken before GST (pricing-engine.md R3); retail: off the GST-inclusive price. The POS sends line Dis% + its share of the bill discount combined. Must not exceed the line's value after the MRP cap (422).
    batchId?: string,            // uuid — pin this line to one batch (a shelf sticker). Omitted lines stay on FEFO. See docs/screens/barcode-labels.md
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

`GET /v1/sales/:id` now exists (see the sales table). No UI exists yet for returns/void (API only — see `tasks/task-013.md`).

**Present in code but absent from the old docs:** `GET /v1/sales/:id/invoice.pdf` — a full GST invoice PDF generator (`buildInvoicePdf`, `apps/local-server/src/infrastructure/pdf/invoice-pdf.ts`) using shop GST/address/phone/drug-license settings, patient/doctor fields, and per-line MRP/CGST/SGST breakdown.

The PDF's item table prints the **full** medicine name: Medicine Name is the only flexible column, the nine fixed columns are trimmed to their widest realistic value (`widths: [13, '*', 38, 17, 38, 20, 33, 20, 33, 42]`), cell padding is 3pt rather than pdfmake's 4pt default, the table renders at 8pt, and `wrappableName()` seeds zero-width spaces into any unbroken token longer than 16 characters so pdfmake (which otherwise wraps only on whitespace) can break it inside the cell instead of overflowing into the next column. Long names wrap onto extra lines rather than being clipped or abbreviated.

**Fonts: the PDF embeds Roboto, not a built-in PDF font.** The 14 built-in fonts (Helvetica & co.) are WinAnsi-encoded and WinAnsi has no Indian Rupee Sign, so pdfkit encoded `₹` (U+20B9) by its low byte and every amount printed as `¹934.13`. `invoiceFonts()` (`infrastructure/pdf/pdf-fonts.ts`) loads the Roboto TTFs out of pdfmake's own `build/vfs_fonts.js` base64 map — no new dependency, no font file in the repo — and hands the Buffers to `PdfPrinter`. If a renderer ever needs another face, it must also carry U+20B9.

**Amounts in the item table and GST summary print without a currency symbol** (`360.60`, not `₹360.60`), matching the reference pharmacy bill; the symbol is kept only where an amount stands alone — the meta grid's `Total Amount`, the totals block's `Total`, and the savings line. Both A4 renderers do this through a local `amount()` helper (`formatPaise(paise, '')`) and must stay in step column for column.

**Page numbering.** The PDF prints `<invoice number>` bottom-left and `Page X of Y` bottom-right on every sheet, via pdfmake's `footer(currentPage, pageCount)` callback (the count is only known after layout, so it cannot be page content), and `headerRows: 1` repeats the item-table headings. The HTML twin declares the same two footers as `@page { @bottom-left / @bottom-right }` margin boxes — the only standards-compliant way to number a paged HTML document. **Known gap: Chromium does not implement `@page` margin boxes**, so a bill printed from Chrome via the Print button shows page numbers only if the operator ticks "Headers and footers" in the browser's print dialog; the PDF download is the format with guaranteed numbering. The invoice number is interpolated into that rule through `cssString()`, not `esc()` — `<style>` has no entity parsing, so HTML escaping would both print literally and fail to contain the value.

**An item and its Batch/Exp/Pack line are one visual block.** Each medicine occupies two body rows; the PDF's `hLineWidth` returns `0` for the rule above every batch row (even body indices) and the HTML drops `border-top` on `.batch-row` while adding one to each priced row, so a wrapped product name can no longer be misread as belonging to the item above. The HTML also sets `table-layout: fixed` with a `<colgroup>` in the PDF's proportions, repeats `<thead>` on each printed sheet, and keeps a pair together with `break-inside: avoid` / `break-after: avoid`.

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
| GET | `/v1/reports/gst-summary` | `reports.view` | `{ from: YYYY-MM-DD, to: YYYY-MM-DD }` | GST by rate slab over a range: `{ from, to, slabs: [{ ratePercent, billCount, grossPaise, taxableValuePaise, cgstPaise, sgstPaise, totalTaxPaise }], totals }`. `COMPLETED` bills only, shop-local days, tax-inclusive (`taxable = gross − cgst − sgst`); `totals.billCount` is distinct bills. `from > to` → `400`. Partial returns are not netted. |
| GET | `/v1/reports/inventory` | `reports.view` | — | Inventory report |
| GET | `/v1/reports/product-sales` | `reports.view` | `{ from, to, q?, format? }` | Product-wise sales. `COMPLETED` bills only, shop-local days via `dayWindow()`. Rows: `{ productName, quantity, amountPaise }` (`SUM(line_total_paise)`). `q` is a contains match on `products.name` (`%`, `_`, `\` escaped). `from > to` → `400`. At most 2,000 rows; `truncated: true` when more matched. `format=csv` or `format=pdf` returns the same rows as a file (`Content-Disposition: attachment`); omitted format is the JSON envelope. |
| GET | `/v1/reports/purchase-lines` | `reports.view` | `{ from, to, q?, format? }` | Confirmed purchase lines. `bill_date` (stored `YYYY-MM-DD`) is inclusive. Rows: `{ billDate, billNo, supplierName, productName, batchNo, quantity, amountPaise }`. Product name is `product_catalog_name`, else the vendor `product_name`. Same `q`, cap, and `format` rules as product-sales. |
| GET | `/v1/reports/stock` | `reports.view` | `{ q?, format? }` | Current stock: batches with `quantity > 0`, including expired. Rows: `{ productName, batchNumber, expiryDate, quantity }`. No date range. Same `q`, cap, and `format` rules. |
| GET | `/v1/reports/dashboard` | `reports.view` | `{ days?: 1–90, from?: YYYY-MM-DD, to?: YYYY-MM-DD, lowStockThreshold?: 0–1000 }` | Dashboard analytics; `days` defaults to 14, threshold to 5. `from`/`to` are given together (else `400`), inclusive shop-local days, at most 90, `from <= to`; they override `days`, may end in the past, and `trend[]` has one point per day in the range. |

> **All three sales-report endpoints bucket by shop-local calendar days** (`Asia/Kolkata` — see
> `SHOP_TIME_ZONE` in `reports.repository.ts`), not UTC days. A bill rung at 01:00 IST now belongs
> to that IST date rather than the previous UTC one, so `daily-sales?date=…` and `sales-summary`
> return different (correct) numbers than they did before for shops trading past midnight. `days`
> counts back from today inclusive: `days=1` is today, `days=7` is today plus the previous six.

### `GET /v1/reports/dashboard`

`DashboardAnalytics` (`packages/domain-core/src/reports/reports.types.ts`), built by
`SqliteReportsRepository.getDashboardAnalytics()`:

| Field | Shape | Notes |
|-------|-------|-------|
| `todaysSaleCount`, `todaysRevenuePaise` | number | Today's completed sales |
| `totalProducts` | number | Active products (returned, no longer displayed) |
| `lowStockCount` | number | `inventory_balances.quantity <= lowStockThreshold`, uncapped |
| `criticalStockCount` | number | Subset: `quantity <= floor(lowStockThreshold / 2)` |
| `lowStockThreshold` | number | Shop-wide threshold used for both counts |
| `inventoryValuePaise` | number | Cost basis; see the Dashboard screen doc |
| `trend[]` | `{ date, saleCount, revenuePaise, itemCount }` | Exactly `days` points, zero-filled; `itemCount` is units sold |
| `topProducts[]` | `{ name, quantity, revenuePaise }` | Top 10 over the window, ordered by revenue |
| `paymentMethods[]` | `{ method, transactionCount, revenuePaise }` | Over the trend window |
| `lowStockItems[]` | `{ productId, name, quantity, status }` | Worst 20; `status` is `CRITICAL` \| `LOW` |
| `expiry` | `{ expiredCount, within7Count, within30Count, items[] }` | Counts are **distinct products** |
| `expiry.items[]` | `{ productId, name, batchNumber, expiryDate, quantity, daysLeft }` | Nearest 8 **batches**, soonest first |
| `recentSales[]` | `{ id, invoiceNumber, totalPaise, createdAt, customerName, customerPhone, paymentMethod }` | Latest 8, newest first. `customerName`/`customerPhone` are the bill's `patient_name`/`patient_phone` snapshot (same as the Sales list), `null` for a walk-in |

`recentSales[].paymentMethod` is the sale's single tender, `'SPLIT'` when the bill used more than
one distinct method, or `null` when it has no payment rows. `expiry` buckets are computed against
"today" in `Asia/Kolkata` over batches with `quantity > 0`; `within7` ⊂ `within30`, and `daysLeft`
is a calendar-day difference (`-1` = expired yesterday, `0` = today, `1` = tomorrow).

There are **no period totals in the payload** — revenue, bill count, items sold and the average
bill for the window are sums over `trend[]`, computed by the caller. A second server-side aggregate
over the same window would be a second source of truth for the same number.

## Backup (`backup.routes.ts`)

**These are vendor-operated routes, not pharmacy ones (SEC-04).** `createBackup()` runs
`mysqldump` over the **entire database**, which holds every tenant — the `shop_id` in the
filename and in the `backups` row never scoped the dump itself. They are gated with
`authorizeExact('backups.create')`, which does **not** honour SUPER_ADMIN's `'*'`, and
migration `034` revokes `backups.create` / `backups.restore` from `role-super-admin` and
grants them to `role-vendor-admin`. Before that, every tenant admin — including anyone who
self-signed-up for a trial — could dump the platform.

They also run `authenticate` **without** the license guard, like `/v1/admin/*`: the vendor
tenant is `SYSTEM` and holds no license, so the guard would answer `NO_LICENSE` for the only
account allowed to call them.

| Method | Path | Permission (exact) | Notes |
|--------|------|--------------------|-------|
| GET | `/v1/backups` | `backups.create` | Lists backups recorded for the caller's shop (`toPublicBackup` shape — omits internal fields) |
| POST | `/v1/backups` | `backups.create` | Creates a backup: `mysqldump --single-transaction` of the whole database → SHA-256 checksum. `201`. A failure returns a generic message; the mysqldump stderr (which echoes host/port/user) goes to the server log only |
| POST | `/v1/backups/:id/verify` | `backups.create` | Verifies checksum + readability; updates `verified_at` |

Public backup shape: `{ id, filename, fileSizeBytes, checksumSha256, status, verifiedAt, createdBy, createdAt }`.

**Not implemented:** `POST /v1/backups/:id/restore` (`backups.restore` is catalogued, granted to VENDOR_ADMIN, and reserved for it).

## QR (`qr.routes.ts`)

Not present in the original docs set at all — discovered directly from route code.

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| GET | `/v1/products/:id/qr` | `products.view` | Generates a signed, time-scoped QR view token and returns `{ viewUrl, qrDataUrl }` (data-URL PNG) |
| GET | `/v1/products/qr-view/:id` | Public + `token` query param | Renders a minimal HTML stock-lookup page for the product (name, SKU, barcode, current quantity), guarded by `verifyQrViewToken` |

The `qr-view` page is intended for scanning a printed QR code (e.g. on a shelf label) to check live stock without authenticating — the token is shop/product-scoped and time-limited.

## Phone Scanner (`phone-scan.routes.ts`)

Pairs a desktop POS Checkout session with a phone via a QR code, then relays every barcode/QR the phone decodes into the desktop's bill. See migration `037_phone_scan_sessions.sql` and [docs/screens/phone-scan.md](screens/phone-scan.md). Token model mirrors POS terminal pairing (`terminals.routes.ts`): a raw token is returned once and only its SHA-256 is stored, but this token is not a standing device credential — it authenticates one 10-minute session and can never create a sale itself.

| Method | Path | Permission | Notes |
|--------|------|------------|-------|
| POST | `/v1/scanner/sessions` | `sales.create` | Creates a `PENDING` session (10-minute TTL). Returns `{ id, expiresAt, phoneUrl, qrDataUrl }`; `phoneUrl` is built from `PUBLIC_BASE_URL` (never `config.host` — same SEC-05 rule as `qr.routes.ts`'s `qrBaseUrl()`). `201`. |
| GET | `/v1/scanner/sessions/:id/phone-info` | Public + `t` query token | The phone's first call on loading `/scan/:id`. Flips `PENDING → ACTIVE`. Returns `{ shopId, shopName, status, expiresAt }`. Wrong id/token/expired/closed are all the same `404`. Rate-limited 30/min per `ip:sessionId`. |
| POST | `/v1/scanner/sessions/:id/scan` | Public + `t` query token | Body `{ code }`. Resolves the code against the session's own shop via the same `searchProducts({ barcode })` every scan path uses (matches `product_barcodes` and `product_qrcodes`), records a `phone_scan_events` row, and returns `{ accepted: true, matched, productName }`. Rate-limited 60/min per `ip:sessionId`. |
| GET | `/v1/scanner/sessions/:id/events` | `sales.create`, shop-scoped | Desktop poll, `?afterId=` cursor. Returns `{ status, paired, events[] }`. Polled every ~1.5s while the modal is open — this codebase has no websocket/SSE. |
| POST | `/v1/scanner/sessions/:id/close` | `sales.create`, shop-scoped | Sets the session `CLOSED`. |

## Purchases (`purchases.routes.ts`)

Credence Pharma PDF import. Permission: `purchases.create` on every route. A new upload is parse-only: no invoice row and no PDF on disk until confirm. Confirm stores the PDF under `PURCHASE_INVOICE_DIR` (default `./data/purchase-invoices`) in the same transaction as the invoice, its lines, products, batches, and stock. Leaving the review screen discards the parsed bill.

| Method | Path | Notes |
|--------|------|-------|
| POST | `/v1/purchases/import/upload` | `multipart/form-data` field `file` (PDF, CSV or Excel `.xlsx`, ≤ 10MB; format detected from the bytes, not the name — see BUSINESS_RULES § Purchase Invoice Import — file formats and required fields). Parses the invoice and exact-name matches products. Returns a `PurchaseInvoiceView` (`invoice`, `items`, `matchSummary`). Writes nothing. `201`. Duplicate `(supplier_name, bill_no)` already in the database → `409 CONFLICT`. A PDF that cannot be parsed → `400`, and no `FAILED` row is stored. Optional text field `qr` (any order; the raw text the browser decoded from a PDF's GST e-invoice QR, advisory, ≤ 4 KB else ignored): fills blank header fields only, adds mismatches to `invoice.validationWarnings`, sets `qrRead: true`, and a repeat of the same supplier GSTIN + bill no also returns `409`. A missing/invalid `qr` changes nothing. |
| GET | `/v1/purchases/import/samples/:format` | `:format` is `pdf`, `csv` or `xlsx` (else `404`). Returns a generated sample purchase invoice with 3 medicine lines as an attachment (`sample-purchase-invoice.<format>`). `purchases.create`. Nothing is stored. |
| POST | `/v1/purchases/import/confirm` | `multipart/form-data` fields `file` (the same invoice file — PDF, CSV or xlsx) and `payload` (JSON `confirmPurchaseUploadSchema`: reviewed `invoice` header + `items`). Re-reads the PDF and rejects it when the bill number, supplier, or line serials do not match the payload. Then one MySQL transaction inserts the invoice, its lines, NEW products, batches, and `stock_movements` type `PURCHASE`, and sets status `CONFIRMED`. A failed confirm leaves no invoice row and deletes the PDF. `201` data: `{ importId, productsCreated, batchesCreated, batchesUpdated }`. |
| GET | `/v1/purchases/import` | Paginated history of invoices already stored for the shop, newest first. Query `page` (default `1`), `pageSize` (default `10`, capped at `100`). Returns `{ items: PurchaseInvoiceSummary[], page, pageSize, total }`, where each summary is `id`, `billNo`, `billDate`, `supplierName`, `fileName`, `status`, `totalItems`, `grandTotalPaise`, `createdAt`, `confirmedAt`, `failedReason` — no line items. A bill that was only parsed and not confirmed is absent. |
| GET | `/v1/purchases/import/:id` | Invoice + line items + match candidates. Each item also carries a read-only catalog snapshot: `productSku`, `productCategoryId`, `productSellingPricePaise`, `productIsActive`, `productIsPharmacy`, `productGstRatePercent`, `productHsnCode`, `productPackLabel`, `productCatalogName` (all `null` while the row is `UNMATCHED`/`SKIPPED`), plus `barcodeId` / `qrcodeId` — live FK ids into `product_barcodes` / `product_qrcodes`, not value snapshots (`qrcodeId` is always `null` today; nothing writes QR codes yet). |
| PUT | `/v1/purchases/import/:id/items` | Bulk edit while status is `REVIEW`. Used for invoices already stored (older drafts). Body `{ items: updatePurchaseInvoiceItemSchema[] }`, which now includes `unitSellingPricePaise?: number \| null` — the "Tablet Price" set on the Review Import screen; `null`/omitted means the screen's `saleRatePaise / packSize` default is still in effect, not that a value of `0` was entered. The `product*` snapshot fields are **server-derived and rejected as input** — they are re-derived from `productId` on every write, and cleared when a row stops being matched. |
| POST | `/v1/purchases/import/:id/confirm` | Confirms an invoice already stored in `REVIEW`. One MySQL transaction: create NEW products, dedupe batches, `stock_movements` type `PURCHASE`, status `CONFIRMED`. Rejects if any item is still `UNMATCHED` or `REVIEW_REQUIRED`, or missing pack/unit/cost. Data: `{ productsCreated, batchesCreated, batchesUpdated }`. |

Upload success data is the review view: `{ invoice, items, matchSummary }`. `invoice.status` is `REVIEW` only in that response — the row does not exist yet.

Product matching is exact after case-insensitive whitespace collapse. Zero matches stay `UNMATCHED`; multiple matches stay `UNMATCHED` with `matchCandidates` — never auto-created.

## Vendor admin (`admin.routes.ts`)

Cross-tenant vendor administration, gated by the exact permission `tenant.manage` via
`authorizeExact()` on every route (does not honor the `*` wildcard — see `BUSINESS_RULES.md` §
Multi-tenancy and licensing). Only accounts on the `SYSTEM` tenant hold this permission.

| Method | Path | Notes |
|--------|------|-------|
| GET | `/v1/admin/tenants` | List all tenants with their current license. |
| POST | `/v1/admin/tenants` | Create a tenant + its first shop/admin user (no terminal row; the first POS device registers itself). The first license is always the `TRIAL` plan, computed server-side (`now + 14 days`) — there is no `licenseExpiresAt` field in the request body. |
| GET | `/v1/admin/tenants/:tenantId` | Tenant detail with current license. `404` if not found. |
| PATCH | `/v1/admin/tenants/:tenantId` | Body `{ isActive: boolean }`. Enable/disable a tenant. `409` on the SYSTEM tenant. |
| GET | `/v1/admin/plans` | List the license plan catalogue (`license_plans`, active only). Each entry carries a server-authoritative `renewable` flag — `false` only for `TRIAL`. |
| POST | `/v1/admin/tenants/:tenantId/renew` | Body `{ planCode: 'MONTH_1' \| 'MONTH_3' \| 'MONTH_6' \| 'YEAR_1', paymentNote?: string }`. Manual UPI/cash renewal — no payment gateway. Extends the license from `max(now, currentExpiry)` by the plan's duration, snapshotting the plan's current price onto the new `licenses` row. `409 TRIAL_NOT_RENEWABLE` if `planCode` is `TRIAL`. `201`. |
| GET | `/v1/admin/renewal-requests` | Renewal requests pharmacies submitted after paying by UPI. Optional `?status=PENDING\|APPROVED\|REJECTED\|CANCELLED`; newest first, max 200. `data: { items: RenewalRequest[], pendingCount }`. `tenant.manage`. |
| GET | `/v1/admin/renewal-requests/:requestId/proof` | The pharmacy's payment screenshot/PDF, streamed inline (`nosniff`, `no-store`). `404` when none was attached. `tenant.manage`. |
| POST | `/v1/admin/renewal-requests/:requestId/approve` | Vendor confirms the payment was received. In ONE transaction: locks the tenant then the request, requires `PENDING`, extends the license (same code as `.../renew`, `payment_note` = `UPI: <reference>`), marks the request `APPROVED`, writes a `LICENSE_RENEWED` audit row. License cache is invalidated after commit. `409 RENEWAL_REQUEST_NOT_PENDING` if already decided. `200 { tenantId, licenseId }`. |
| POST | `/v1/admin/renewal-requests/:requestId/reject` | Body `{ reason }` (3-255 chars). License untouched; the payment reference is released for resubmission. `409 RENEWAL_REQUEST_NOT_PENDING`. |
| POST | `/v1/admin/tenants/:tenantId/license` | Body `{ expiresAt: ISO-8601, notes?: string }`. **Manual override** — raw expiry date, no plan, no price recorded. Support use only; predates the plan catalogue. `201`. |
| POST | `/v1/admin/tenants/:tenantId/licenses/:licenseId/revoke` | Sets the given license row's status to `REVOKED`. |
| GET | `/v1/admin/tenants/:tenantId/users` | Lists every user across every shop belonging to this tenant (joins `shops.tenant_id`). |
| POST | `/v1/admin/tenants/:tenantId/users` | Body `{ shopId, username, displayName, password, roleId, email?, phone? }`. Creates an additional login for one of the tenant's shops. `roleId` must be one of `ASSIGNABLE_SHOP_ROLE_IDS` (`role-cashier`, `role-inventory-manager`) — `role-super-admin`/`role-vendor-admin` are rejected with `400 VALIDATION_ERROR`. `shopId` must belong to `tenantId` or `404`. Duplicate `(shop_id, username)` returns `409 CONFLICT`. Enforces the tenant's user-seat entitlement (see `/user-seats` below) — `409 USER_SEAT_LIMIT_REACHED` when full. `201`. |
| POST | `/v1/admin/tenants/:tenantId/users/:userId/reset-password` | Body `{ newPassword }` (`newPasswordSchema`, min 8 chars). Sets the user's password directly (no email/token flow — there is no email/SMS transport in this codebase) and revokes every active session for that user. Returns `{ newPassword }` **once** — never logged, never re-servable. `404` if the user doesn't belong to `tenantId`. |
| GET | `/v1/admin/tenants/:tenantId/sales?page=&pageSize=` | Tenant-wide sales, paginated (`pageSize` capped at 50), joined through `shops.tenant_id`. Response carries a top-level `meta: { page, pageSize, total }` alongside `data`. |
| GET | `/v1/admin/tenants/:tenantId/purchase-invoices?page=&pageSize=` | Same shape as `/sales`, over `purchase_invoices`. |
| GET | `/v1/admin/tenants/:tenantId/activity?page=&pageSize=` | Tenant-wide `audit_logs`, paginated, newest first. See `DATABASE.md` §14 for what's written and when. |
| GET | `/v1/admin/tenants/:tenantId/terminals` | POS terminal overview: `{ entitlement: { included, extra, total }, used, terminals[] }`. |
| PATCH | `/v1/admin/tenants/:tenantId/terminal-entitlement` | Body `{ extraTerminals: int >= 0 }`. Sets paid add-on terminals. `409 TERMINAL_ENTITLEMENT_BELOW_USAGE` if the new total is below terminals in use; `409` on the SYSTEM tenant. |
| POST | `/v1/admin/tenants/:tenantId/terminals/:terminalId/revoke` | Revokes a terminal of *this* tenant (`404` otherwise); frees its slot at once. |
| GET | `/v1/admin/tenants/:tenantId/user-seats` | User-seat overview across every shop of the tenant: `{ entitlement: { included, extra, total }, used, users[] }`. |
| PATCH | `/v1/admin/tenants/:tenantId/user-seats` | Body `{ extraUserSeats: int >= 0 }`. Sets paid add-on user seats — independent of POS terminals. `409 USER_SEAT_ENTITLEMENT_BELOW_USAGE` if the new total is below users currently active; `409` on the SYSTEM tenant. |

`TenantSummary.currentLicense` (returned by every tenant/license route above) is
`{ id, expiresAt, status, planCode, pricePaise, paymentNote } | null` — `planCode`/`pricePaise`/
`paymentNote` are `null` on a license issued through the manual override path.

The Users/Sales/Purchase-Invoices/Activity routes above reuse `tenant.manage` rather than a new
permission — see this file's opening note and `028_rbac_vendor_admin_backfill.sql`'s comments on why
`tenant.manage` is deliberately not granted via `role-super-admin`'s `*` wildcard.

### Platform notification settings (`admin.routes.ts`, `tenant.manage`)

Settings are state only. Provider connection details are the separate `notification-credentials` routes below: secrets are encrypted and never returned. See `docs/screens/admin-notifications.md`.

| Method | Path | Notes |
|--------|------|-------|
| GET | `/v1/admin/notification-settings` | `{ settings, status }`. `settings` maps the 8 allowed keys to booleans / `'sandbox'\|'live'` (defaults: all off, sandbox). `status` = `{ globalMode, email, whatsapp }`, each channel `{ configured, enabled, mode, state }`; `state` is `not_configured\|disabled\|sandbox\|live`. `configured` is a boolean — no credential is ever returned. |
| PATCH | `/v1/admin/notification-settings` | Body `{ settings: { <key>: value } }`. Keys: `email.enabled`, `whatsapp.enabled`, `email.mode`, `whatsapp.mode`, `event.signup_otp.email`, `event.signup_otp.whatsapp`, `event.welcome.email`, `event.welcome.whatsapp`. Unknown key → `400 INVALID_NOTIFICATION_SETTING`; wrong type / value → `400`. The whole patch is validated first and applied in one transaction. Audited as `PLATFORM_NOTIFICATION_SETTING_SET`. Returns `{ settings, status }`. |
| GET | `/v1/admin/notification-credentials` | `{ encryptionConfigured, email, whatsapp }`. Per provider `{ source, databaseComplete, fields }`; per field `{ secret, required, value, configured }`. **`value` is always `null` for a secret** (SMTP `password`, WhatsApp `access_token`) - only `configured` is reported. `source` = where the notifier reads from now: `database` (complete saved details) -> `environment` (`SMTP_*` / `WA_PLATFORM_*`) -> `none`. |
| PUT | `/v1/admin/notification-credentials/:provider` | `provider` = `email` or `whatsapp`. Body `{ fields: { <key>: string, number, boolean or null } }`. Secrets are AES-256-GCM encrypted before storage; an empty/omitted secret is kept, an empty plain field is cleared. Unknown field -> `400 INVALID_NOTIFICATION_SETTING`; secret with no `SETTINGS_ENCRYPTION_KEY` -> `503 ENCRYPTION_NOT_CONFIGURED`. One transaction; audited without values. Returns the same view as GET. |
| DELETE | `/v1/admin/notification-credentials/:provider` | Removes every saved value for the provider so it falls back to the environment. Returns the view. |
| POST | `/v1/admin/notification-settings/test` | Body `{ channel: 'email'\|'whatsapp', target }`. Sends one message through the same gate and provider path as a real signup (skips only the per-event toggle). Returns `{ sent, reason }`; `reason` is `global_mode_sandbox`, `channel_disabled`, `channel_mode_sandbox`, `not_configured`, or `delivery_failed: …`. Rate-limited 10 / 15 min per IP; the target is not stored. |

## Integration settings (`integration-settings.routes.ts`)

WhatsApp credentials and notification policy, **per shop**. A separate route module from
`/v1/settings` because the gate differs: every route here requires the SUPER_ADMIN **role**
(`requireRole('SUPER_ADMIN')`) **and** the `settings.integrations` permission. Holding
`settings.update` is not enough — a role that can edit the print header cannot see a WhatsApp token.

The shop is always taken from the access token via `requireShopId(request)`. There is **no**
`:shopId` parameter and **no** `shopId` body field, and every request body is validated by a
`.strict()` Zod schema, so an attempt to address another pharmacy is a `400`, not a silent ignore.

`:group` is `whatsapp`, `notifications`, or `email`; anything else is `400 UNKNOWN_SETTING_GROUP`.

| Method | Path | Permission | Notes |
|--------|------|-----------|-------|
| GET | `/v1/settings/integrations/:group` | role + `settings.integrations` | Masked. A secret returns `{ key, isSecret: true, isSet, hint }` — never a value |
| PUT | `/v1/settings/integrations/:group` | role + `settings.integrations` | Partial patch. An omitted key is untouched; an explicit `null` clears it |
| POST | `/v1/settings/integrations/whatsapp/test` | role + `settings.integrations` | Rate-limited 5 per 15 min, keyed `wa-test:<shopId>:<userId>`. On success also writes a `whatsapp_message_status` row (`source: 'test'`) |
| GET | `/v1/settings/integrations/whatsapp/delivery-status` | role + `settings.integrations` | `{ webhookPath, messages: [{ providerMessageId, source, recipient, status, errorCode, errorTitle, errorHint, statusAt, createdAt, updatedAt }] }` — last 20, caller's shop only |
| GET | `/v1/webhooks/whatsapp/:shopId` | **public** | Meta handshake: `hub.mode=subscribe` + `hub.verify_token` equal to the shop's token (constant-time) → `200 text/plain` echoing `hub.challenge`; otherwise `403`. Needs an App Secret saved |
| POST | `/v1/webhooks/whatsapp/:shopId` | **public** — `X-Hub-Signature-256` = HMAC-SHA256(raw body, shop's App Secret) | `401` bad signature, `404` unknown shop / no App Secret, otherwise always `200` (ignored events are logged, not rejected, so Meta doesn't retry). Updates only existing rows of that shop whose `phone_number_id` matches; status never moves backwards. Raw-body parser scoped to these two routes, body ≤ 256 KB, 600/min per IP. See `docs/domain/whatsapp-delivery-status.md` |
| GET | `/v1/settings/integrations/email/report` | role + `settings.integrations` | Latest `email_report_runs` row for this shop, or `null` |
| POST | `/v1/settings/integrations/email/test-connection` | role + `settings.integrations` | Logs in, then sends one message from the saved From address to the saved MD address. Rate-limited 5 per 15 min, keyed `email-test:<shopId>:<userId>` |

### `GET /v1/settings/integrations/whatsapp`

```json
{ "success": true, "data": [
  { "key": "enabled", "isSecret": false, "value": true },
  { "key": "phone_number_id", "isSecret": false, "value": "123456789" },
  { "key": "access_token", "isSecret": true, "isSet": true, "hint": "••••f3a1" },
  { "key": "template_name", "isSecret": false, "value": "invoice_generated" },
  { "key": "template_lang", "isSecret": false, "value": "en" },
  { "key": "attach_pdf", "isSecret": false, "value": true },
  { "key": "graph_version", "isSecret": false, "value": "v21.0" }
] }
```

### `PUT /v1/settings/integrations/whatsapp`

Body (all fields optional): `enabled`, `provider` (`'meta_cloud'`), `phone_number_id`,
`access_token`, `template_name`, `template_lang`, `attach_pdf`, `graph_version` (must match
`v<major>.<minor>`). Returns the same masked array as the GET.

Omitting `access_token` keeps the stored value — that is how the UI submits without re-typing it.
Sending `null` clears it. Writing a secret requires `SETTINGS_ENCRYPTION_KEY`; without it the route
returns `503 ENCRYPTION_NOT_CONFIGURED`.

### `PUT /v1/settings/integrations/notifications`

Body: `on_sale_completed` (bool), `min_total_paise` (int). Both are enforced by the **dispatcher**,
not at enqueue time — the sale transaction may not read configuration — so a suppressed bill still
writes an outbox row, which then settles to `skipped: event_disabled` or
`skipped: below_min_total:<n>`. No UI exists for this group yet.

### `POST /v1/settings/integrations/whatsapp/test`

Body: `{ "recipient": "9876543210" }` — an **explicit** operator-supplied number, normalized to
E.164. The endpoint reads no sale, no customer and no invoice; when `attach_pdf` is on it generates
a synthetic one-line PDF so the send exercises the same template contract as a real bill.
`provider.verify()` runs before any network call.

```json
{ "success": true, "data": { "ok": true, "providerMessageId": "wamid.XXXX" } }
```

`ok: false` with a `reason` is a *successful request* reporting why nothing was sent —
`sandbox_mode` (the server-wide `NOTIFY_MODE` kill switch), `channel_disabled`, or `send_failed`
with a `detail`. Errors that are the caller's fault are status codes instead: `400` for an
unusable recipient or an unknown field, `422 INCOMPLETE_CONFIG` for missing credentials.

### `PUT /v1/settings/integrations/email`

Body fields, all optional: `report_enabled`, `report_hour` (0–23), `smtp_host`, `smtp_port`,
`smtp_secure`, `smtp_user`, `smtp_password`, `from_address`, `from_name`, `md_recipient`.
`smtp_verified` and `md_verified` are rejected if a client sends them. Changing the SMTP
identity or from address clears both flags; changing `md_recipient` clears `md_verified` only.

### `POST /v1/settings/integrations/email/test-connection`

Empty body. Uses the saved From address and the saved MD address. It does not accept a recipient
in the body. `422 INCOMPLETE_CONFIG` when host, username, password, from email, or the MD address
is missing, or when login or the test send fails. Success returns `{ "ok": true, "detail": "…" }`
and sets both `smtp_verified` and `md_verified`. Success and failure are written to `audit_logs`
as `EMAIL_CONNECTION_TESTED` with the two addresses and the error text, never the password.

## POS terminals (`terminals.routes.ts`)

Per-pharmacy terminal licensing. Guard: `authenticate` + license guard, then `terminals.manage`
(SUPER_ADMIN only) unless noted. None needs `X-Terminal-Key`. Everything is scoped to the token's shop.

| Method | Path | Notes |
|--------|------|-------|
| GET | `/v1/terminals` | `{ entitlement, used, terminals[] }` for the caller's shop. Expired pairings are hidden. |
| POST | `/v1/terminals/register` | Body `{ name?, pairingCode? }`. Without a code: takes a free slot (needs `terminals.manage`) and creates an `ACTIVE` terminal. With a code (any authenticated user): claims the PENDING row. Returns `{ terminal, deviceKey }`; **`deviceKey` is shown once**, only its SHA-256 is stored. `409 TERMINAL_LIMIT_REACHED`, `400 INVALID_PAIRING_CODE` (wrong, used, expired, or another pharmacy's). Rate-limited 10/15 min per `ip:userId`. `201`. |
| POST | `/v1/terminals/pairing` | Reserves a slot as `PENDING` with a single-use code valid 15 minutes. `409 TERMINAL_LIMIT_REACHED` when full. `201`. |
| POST | `/v1/terminals/:id/revoke` | Revokes a terminal of the caller's shop (`404` otherwise). |

**`X-Terminal-Key` header:** `POST /v1/sales`, `POST /v1/sales/:id/returns` and `POST /v1/sales/:id/void`
require it. Missing/unknown/revoked/other-shop key gives `403 TERMINAL_NOT_REGISTERED`. The sale's
`terminal_id` is derived from the key; the request body never names a terminal.

## Shifts (`shifts.routes.ts`)

Optional cash-drawer tracking for the terminal on the access token. Guard: `authenticate` + license
guard, then `sales.create`, except force-close which requires `shifts.view`. Nothing on these routes
reads `X-Terminal-Key` or a client-supplied terminal id. A sale does not call them.

| Method | Path | Notes |
|--------|------|-------|
| POST | `/v1/shifts/open` | Body `{ openingFloatPaise }` (`openShiftSchema`, integer paise ≥ 0). `201` `ShiftView`. `409` when this terminal already has an `OPEN` shift. `404` if the token's terminal is not in the shop. |
| GET | `/v1/shifts/current` | `ShiftSummaryView` or `null`. Expected cash, movements, and every payment method are computed, not stored. |
| POST | `/v1/shifts/current/movements` | Body `{ type: 'CASH_IN' \| 'CASH_OUT', amountPaise, reason }` (reason 1–200). `201`. `409` message `NO_OPEN_SHIFT` when none is open. |
| POST | `/v1/shifts/current/close` | Body `{ countedCashPaise, closingNote? }`. Returns the closed summary including signed `variancePaise`. Variance never rejects the call. |
| GET | `/v1/shifts/history` | `{ items, page, pageSize, total }`. `page` default 1, `pageSize` default 20, max 100. Without `shifts.view`, `terminalId` / `from` / `to` are ignored and rows are `opened_by` = the caller. `mine=1` applies that same limit even for an admin. `from` is inclusive, `to` is exclusive, compared to `opened_at`. |
| GET | `/v1/shifts/:id` | `ShiftSummaryView`. `404` unless the shift is in the caller's shop and (they opened it or they have `shifts.view`). |
| POST | `/v1/shifts/:id/force-close` | `shifts.view`. Body `{ countedCashPaise?, closingNote? }`, both optional. No counted cash leaves `variancePaise` null. `404` for another shop. `409` if the shift is already closed. Audit action `SHIFT_FORCE_CLOSED` with `{ by: 'admin-force-close', expectedCashPaise, countedCashPaise, variancePaise }`. |

## Users (`users.routes.ts`)

Self-service login management for a pharmacy's own SUPER_ADMIN, capped by the tenant's paid
**user-seat** entitlement (`user-seats.service.ts`) — a separate, independent entitlement from POS
terminals above. Guard: `authenticate` + license guard, then `users.manage` (SUPER_ADMIN only).
Everything is scoped to the token's shop — there is no `shopId` field in any request body.

| Method | Path | Notes |
|--------|------|-------|
| GET | `/v1/users` | `{ entitlement: { included, extra, total }, used, users[] }` for the caller's shop. |
| POST | `/v1/users` | Body `{ username, displayName, password, roleId, email?, phone? }` (`createShopUserSchema`). `roleId` must be `role-cashier` or `role-inventory-manager` (`ASSIGNABLE_SHOP_ROLE_IDS`) — `400` otherwise. `409 USER_SEAT_LIMIT_REACHED` when the shop's plan seats are full; `409 CONFLICT` on a duplicate username. `201`. |
| POST | `/v1/users/:userId/reset-password` | Body `{ newPassword }`. `404` if the user isn't in the caller's shop. Revokes the user's active sessions. Returns `{ newPassword }` once. |
| POST | `/v1/users/:userId/force-logout` | No body. `users.manage` (POS-protected, licence-guarded like the rest of `/v1/users`). Revokes every live session of a user **in the caller's own shop** — the recovery for `409 ALREADY_LOGGED_IN` after a crashed till or a tab closed without Log out. Returns `200 { revokedSessions: number }` (0 when the user had none). Errors: `404 NOT_FOUND` user not in the caller's shop (a foreign id, including another pharmacy's); `409 CONFLICT` the target is the caller (use Log out); `403` without `users.manage`; `401` unauthenticated. Revocation and an `audit_logs` row (`USER_FORCE_LOGOUT`, actor = caller, entity = target, metadata `{ revokedSessions, at }`) commit in one transaction. |
| PATCH | `/v1/users/:userId` | `users.manage`. Body: any of `displayName`, `username`, `email` (`null` removes it), `roleId` (`role-cashier` or `role-inventory-manager` only); at least one. Caller's own shop only (foreign id → `404`). Username/email/role changes also end the user's sessions. Returns `{ user, sessionsEnded }`. `409` for a taken email ("This email address is already registered.") or username ("This username is already in use."), the admin account, or the caller; `400` for an unassignable role or an empty body. Audit `USER_UPDATED`. |
| POST | `/v1/users/:userId/deactivate` | `users.manage`. Blocks sign-in, ends all sessions, frees the seat; nothing is deleted. Idempotent. Returns `{ user, sessionsEnded }`. `409` for the admin account or the caller. Audit `USER_DEACTIVATED`. |
| POST | `/v1/users/:userId/reactivate` | `users.manage`. Takes a seat again; `409 USER_SEAT_LIMIT_REACHED` when none is free. Audit `USER_REACTIVATED`. |

Vendor-side (`admin.routes.ts`, `tenant.manage`): `GET`/`PATCH /v1/admin/tenants/:tenantId/user-seats`
(body `{ extraUserSeats: int >= 0 }`) read/raise the entitlement across every shop of the tenant,
mirroring `.../terminal-entitlement` above — `409 USER_SEAT_ENTITLEMENT_BELOW_USAGE` if the new
total is below users currently active. The existing `POST /v1/admin/tenants/:tenantId/users`
(vendor-created users) now also enforces this entitlement before inserting — `409
USER_SEAT_LIMIT_REACHED` if the tenant's seats are already full.

## Permission reference

See `BUSINESS_RULES.md` for the full permission catalog and role mapping.

## Error codes

See `BUSINESS_RULES.md` § Error Handling for the full code → HTTP status table (`VALIDATION_ERROR`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `INSUFFICIENT_STOCK`, `PRODUCT_EXPIRED`, `DUPLICATE_TRANSACTION`, `INTERNAL_ERROR`, etc.).

## Customer loyalty points (migrations 055–058)

See `docs/domain/customer-loyalty.md`. Source of truth: `routes/sales.routes.ts`, `routes/customers.routes.ts`, `routes/auth.routes.ts` (`/v1/settings`).

- `GET /v1/settings` / `PUT /v1/settings` (`settings.update`) — now carry `loyalty: { enabled, pointsPer100, pointValuePaise }`. `PUT` is partial (only the keys sent change); enabling requires both rates > 0 (`400` otherwise).
- `POST /v1/sales` — optional `loyaltyPointsRedeemed` (whole points). The server derives the rupee value from the shop's `pointValuePaise`; the body never carries an amount. Requires `customerId`; `400` if the programme is off, the customer lacks the points, or `payments + storeCreditAppliedPaise + loyalty discount ≠ total`. Response adds `loyaltyPointsRedeemed`, `loyaltyDiscountPaise`, `loyaltyPointsEarned`.
- `Customer` objects now include `loyaltyPoints`.
- `GET /v1/customers/:id/loyalty-ledger?page=&pageSize=` (`customers.view`) — `{ items: [{ id, entryType, pointsChange, balanceAfter, saleId, invoiceNumber, createdAt }], total }`, newest first; `404` for a foreign customer.
- `POST /v1/sales/:id/returns` and `POST /v1/sales/:id/void` — also reverse earned points / restore redeemed points (no API shape change).

## Add items to an existing bill

Replaces the earlier new-bill "add-on" flow (migration `067`'s `parent_sale_id` column is now unused). Source of truth: `routes/sales.routes.ts`, `sales.repository.ts`.

- `POST /v1/sales` — optional `appendToSaleId` (uuid). The items are **appended to that bill** (same invoice number) instead of creating a new sale. `payments` (plus store credit / loyalty) must cover only the new items. Inside the sale transaction the target is locked `FOR UPDATE` and checked: same shop (`404` otherwise), `COMPLETED` (`409` if void / fully returned), created today shop-local (`409` otherwise), and `customerId` equal to the bill's (`409`). Then: new `sale_items` rows, new `payments` rows, `SALE` stock movements, and `sales.subtotal/tax/discount/total/mrp_total/store_credit/loyalty_*` increased by the new figures; audit `SALE_ITEMS_ADDED`. No invoice number is consumed and no WhatsApp message is sent. Response: `id`/`invoiceNumber` of the bill, `appendedToExisting: true`, while `items`/`totalPaise`/`payments` describe only what was added.
- `GET /v1/sales/:id` — `canAppendItems: boolean` (`COMPLETED` and created today, shop-local; UI gate only).

## Reorder / repeat purchase (no migration)

See `docs/domain/sale-reorder.md`. Source of truth: `routes/sales.routes.ts`, `application/sale-reorder.service.ts`, `sales.repository.ts`.

- `GET /v1/sales/:id/reorder-preview` (`sales.create` — a CASHIER has no `products.view`) — read-only. `404` for an unknown/foreign bill. Returns `{ source: { id, invoiceNumber, createdAt, customerId, patientName, patientPhone, patientAge, patientAddress, doctorName }, lines: [{ productId, productName, product: Product | null, previousQuantity, suggestedQuantity, issue: 'INACTIVE' | 'OUT_OF_STOCK' | 'PARTIAL_STOCK' | null }] }`. Lines are grouped by product (FEFO splits merged); `suggestedQuantity` = sold − returned; `product` is today's shop-scoped product (same shape as product search, sellable `availableQuantity`). Any source status is accepted.
- `POST /v1/sales` — optional `reorderSourceSaleId` (uuid). Verified `shop_id = ? AND id = ?` inside the sale transaction (`404 NOT_FOUND` otherwise); writes a `SALE_REORDER_CREATED` audit row `{ invoiceNumber, sourceSaleId, sourceInvoiceNumber }`. Nothing else changes: prices, FEFO, GST, payments are today's. Part of the request hash, so it is covered by `clientTransactionId` idempotency.
- `GET /v1/sales/:id` — each `items[]` entry adds `productId`.
- `GET /v1/sales?q=` — now also matches `patient_phone`; `%`, `_` and `\` in `q` are literal (escaped via `buildNameLikePattern()`).

## Customer loyalty — earned/balance columns (migrations 059–060)

`Customer` objects (`GET /v1/customers`, `GET /v1/customers/:id`) now also include `loyaltyEarnedNet` — points earned net of returns/voids, floored at 0, computed from `sales`/`sale_returns`/`sale_voids` directly (see `docs/DATABASE.md`). Unaffected by redemption; only `loyaltyPoints` (the balance) drops when points are spent. `POST /v1/sales` response already carried `loyaltyPointsEarned` — now also shown in the POS payment-confirmation panel.

## Subscription (pharmacy self-service renewal)

Routes live in `routes/subscription.routes.ts`. **They are not behind the licence guard** (an expired pharmacy must be able to pay) and accept either a normal access token holding `subscription.manage`, or a **renewal-only token**. Tenant, shop and user always come from the token.

| Method | Path | Notes |
|---|---|---|
| GET | `/v1/subscription` | Licence state (`expired`, `daysRemaining`), renewable plans, `upi` payee (null when `SUBSCRIPTION_UPI_*` unset), the open request and history. `403 LICENSE_REVOKED` for a revoked licence. |
| POST | `/v1/subscription/renewal-requests` | `multipart/form-data`: `planCode`, `paymentReference` (6-64 chars, normalised upper-case), optional `file` (PNG/JPEG/WEBP/PDF by magic bytes, max 5MB). Rate-limited 10/hour per tenant. `201` request view; `409 RENEWAL_REQUEST_PENDING`, `409 PAYMENT_REFERENCE_IN_USE`, `409 TRIAL_NOT_RENEWABLE`; `409 CONFLICT` when the UPI payee is not configured. |
| POST | `/v1/subscription/renewal-requests/:requestId/cancel` | Cancels the caller's own `PENDING` request; another tenant's id is `404`. |

### Renewal-only login
`POST /v1/auth/login` (both the email and the Pharmacy Code body): when the password is correct, the licence is **expired** (not revoked/missing/invalid) and the user holds `subscription.manage`, the response is `{ renewalOnly: true, renewalToken, expiresInSeconds: 1800, user, tenant, shop, license?, message }` instead of a session: no `accessToken`, no `refreshToken`, no `sessions` row. The token is signed with a key derived from the JWT secret but different from the access-token key, so every other route answers `401`. Users without the permission get the usual `403 LICENSE_EXPIRED`. An expired licence is only acted on after the password is verified. Audit action `RENEWAL_ONLY_SESSION_ISSUED`.

### Refill reminders
| Method | Path | Notes |
|---|---|---|
| GET | `/v1/settings/integrations/refill-reminders` | SUPER_ADMIN + `settings.integrations`. `{ counts: {pending,sending,sent,failed,skipped}, recent: [...50], configIssues: string[] }`, caller's shop only. |

`POST /v1/customers` and `PATCH /v1/customers/:id` accept `refillOptIn` (boolean); customer responses include `refillOptIn`, `refillOptInAt`, `refillOptOutAt`. Group `notifications` accepts `refill_enabled`, `refill_send_day` (1–28), `refill_send_hour` (0–23), `refill_send_minute` (0–59, default 0); group `whatsapp` accepts `refill_template_name`. Enabling refill without a stored refill template name is `400`.

### Manual refill reminders
| Method | Path | Notes |
|---|---|---|
| GET | `/v1/customers/refill-reminders` | `customers.view`. `{ shopName, items: [{ id, name, phone (E.164), medicines, autoSentThisMonth }] }` — active, opted-in customers with a valid phone, caller's shop only. Registered before `/v1/customers/:id`. Needs no Cloud API configuration. |
| POST | `/v1/customers/:id/refill-reminders/manual` | `customers.view`. Writes audit `REFILL_REMINDER_MANUAL_OPENED` (customer id only). `404` for a missing or other pharmacy's customer. |

> **Batch integrity (Phase 1):** `POST /v1/purchases/import/confirm` and `POST /v1/purchases/import/:id/confirm` return `422 VALIDATION_ERROR` when a line's batch number already exists for the product with a different expiry, or when two lines give one product's batch two expiries. The upload / get-invoice view includes `existingBatches: Record<productId, { batchNumber, expiryDate }[]>`. A same-batch, same-expiry line adds stock without changing the batch's prices.
