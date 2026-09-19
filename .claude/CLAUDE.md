# Retail POS — Claude Context

Pharmacy-first Generic Retail POS. React web UI → Fastify → domain-core/domain-pharmacy → MySQL. Full docs: `docs/ARCHITECTURE.md`, `docs/DATABASE.md`, `docs/API.md`, `docs/BUSINESS_RULES.md`, `docs/CODING_STANDARDS.md`.

## Documentation rule (applies to every change)

When new logic is planned or implemented, updating the docs is **part of the change**, not a follow-up:

- Update this file (`.claude/CLAUDE.md`) whenever commands, ports, gotchas, or architectural facts change.
- For anything screen-shaped, create or update `docs/screens/<screen-name>.md` with that screen's information: purpose, route/URL, required permissions, data flow, API endpoints used, business rules, and edge cases. Start from `docs/screens/README.md` — it indexes every existing screen and documents the shared navigation/session model (no router; screens are React state in `App.tsx` / `AdminApp.tsx`). Add a row to its table when you add a screen.
- Update the relevant `docs/*.md` (`API.md` for route changes, `DATABASE.md` for migrations, `BUSINESS_RULES.md` for domain rules).
- Docs must be derived from the source. If a fact can't be established from the code, write `TBD — needs confirmation` instead of guessing.

## Install / setup

```bash
npm install
cp apps/local-server/.env.example apps/local-server/.env
```

`.env.example` defaults: `PORT=3000`, `HOST=0.0.0.0`, `DB_HOST=127.0.0.1`, `DB_PORT=3306`, `DB_USER=pos_app`, `DB_PASSWORD=change-me`, `DB_NAME=pos_hospital`, `BACKUP_DIR=./data/backups`, `PURCHASE_INVOICE_DIR=./data/purchase-invoices`, `LOG_LEVEL=info`, `NODE_ENV=development`, `JWT_SECRET=dev-secret-change-in-production-min-16-chars`, `SEED_ADMIN_PASSWORD=admin123`, `SEED_VENDOR_ADMIN_PASSWORD=vendor123`, `FRONTEND_ORIGIN=http://localhost:5173`.

MySQL itself isn't bundled by these commands — run `npm run docker:up` to bring up the DB (and anything else in `docker-compose.yml`), or point `DB_HOST`/`DB_PORT`/etc. at an existing MySQL instance.

## Dev commands (root `package.json`, npm workspaces)

```bash
npm run dev          # API only — http://127.0.0.1:3000
npm run dev:web       # POS UI — http://localhost:5173 (proxies /api to the API)
npm run dev:all       # API + web in parallel
npm run build         # builds shared-*, domain-*, web, local-server in dependency order
npm test              # npm test --workspaces --if-present (Vitest per package)
npm run lint          # npm run lint --workspaces --if-present — NOTE: every package's lint script is just `echo ok`, no real linter is wired up yet
npm run typecheck     # npm run typecheck --workspaces --if-present
npm run db:generate   # -w @retail-pos/local-server db:generate  (drizzle-kit generate)
npm run db:migrate    # -w @retail-pos/local-server db:migrate  (runs migrate.ts)
npm run docker:up     # docker compose up --build -d
npm run docker:down   # docker compose down
```

Package-local extras (run inside `apps/local-server`): `npm run db:seed`, `npm run import:invoice`, `npm run reset:invoice -- <bill-no|invoice-id> [--apply]` (reopens a CONFIRMED purchase invoice back to `REVIEW` and rewrites its `NEW` items to `MATCHED` so a re-confirm applies the stock without minting duplicate products; dry run without `--apply`, and it refuses if any `stock_movements` row already references the invoice).

## Gotchas

- **Package manager: npm workspaces, not pnpm.** Root `package.json` has no `packageManager` field and a `package-lock.json` is checked in — use `npm`, not `pnpm`/`npx pnpm`.
- **`package-lock.json` must be regenerated after every dependency change, before building or committing.** Both Dockerfiles (`apps/local-server/Dockerfile`, `apps/web/Dockerfile`) run `npm ci`, which hard-fails (`EUSAGE`) if the lock file doesn't exactly match every workspace `package.json` — this bit the `api` image build when `@fastify/rate-limit` was added to `apps/local-server/package.json` without a `npm install` to update the root lock file. Rule: any time a workspace `package.json` gains/removes/bumps a dependency, run `npm install` (or `npm install --package-lock-only` if you don't want `node_modules` touched) from the repo root and commit the updated `package-lock.json` in the same change — never edit a `package.json` `dependencies`/`devDependencies` block without this follow-up, and never "fix" a broken Docker build by swapping `npm ci` for `npm install` in the Dockerfile (that reintroduces drift instead of catching it).
- **Database: MySQL via `mysql2/promise`**, connection pool in `apps/local-server/src/infrastructure/database/connection.ts`. There is no `node:sqlite` usage in the app code — the only mention is a comment on the `DbClient` interface in `connection.ts` noting its shape mirrors `node:sqlite`'s `prepare().get/.all/.run()` API for easier porting, not an actual dependency. No special Node 22.5+ requirement follows from this; `engines` in root `package.json` (`>=20.0.0`) is the real constraint — TBD, verify against your installed Node if issues come up.
- **Default port:** API on `3000`, bound to `0.0.0.0` per `.env.example` (`HOST=0.0.0.0`) — be aware this is LAN-reachable by default; set `HOST=127.0.0.1` if you want it local-only.
- **Seed admin:** `admin` / `admin123` (default shop `default`, terminal `counter-1`, tenant `DEFAULT`/`tenant-0`). Override password via `SEED_ADMIN_PASSWORD` env var.
- **Multi-tenant + licensing:** `tenants`/`licenses` tables added in migrations `019`/`020`. `shops.tenant_id` is the only new tenant-scoping column — everything else still scopes by `shop_id` only, joined through `shops.tenant_id` when tenant identity is needed. Login accepts an optional `tenantCode` ("Pharmacy Code" in the UI); omitted, it resolves to `DEFAULT`. A separate vendor-only admin portal lives at `apps/web/admin.html` (`/v1/admin/*` routes, gated by the exact permission `tenant.manage` via `authorizeExact()` — deliberately does not honor `SUPER_ADMIN`'s `*` wildcard). Vendor-admin seed login: `vendor-admin` / `vendor123` (tenant `SYSTEM`/`tenant-system`, never license-checked). Override via `SEED_VENDOR_ADMIN_PASSWORD`. See `docs/BUSINESS_RULES.md` § Multi-tenancy and licensing for the isolation/license invariants.
- **Repo is not a git repo yet** (no `.git`) as of this consolidation.
- **`JWT_SECRET` is now rejected in production if it's still the shipped dev default.** `loadConfig()` (`apps/local-server/src/config/index.ts`) throws at startup when `NODE_ENV=production` and `JWT_SECRET` equals the `.env.example`/`docker-compose.yml` default (`dev-secret-change-in-production-min-16-chars`) — previously only a `length >= 16` check ran, which the default itself passes. **This means `docker-compose.yml`'s `api` service (which hardcodes `NODE_ENV: production` and defaults `JWT_SECRET` to the dev value) now fails to start unless a real `JWT_SECRET` env var is exported before `docker compose up`.** A root-level `.env` (gitignored, next to `docker-compose.yml`) is what Compose reads for its `${JWT_SECRET}` substitution — create one with a real generated secret (e.g. `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) before running `docker compose up`; there is no root `.env.example` shipped for this, only `apps/local-server/.env.example` (used by `npm run dev`, not by Compose).
- **`NODE_ENV` is validated against a fixed set.** `loadConfig()` throws unless it's `development`, `test`, or `production` (the `NodeEnv` union type in `config/index.ts`) — a misspelled value (`producton`, `prod`) now fails startup instead of silently landing in app.ts's non-development CORS branch (still strict — `frontendOrigin` allowlist or `false`, not open). Residual gap this doesn't close: `NODE_ENV` still **defaults to `'development'`** (permissive `origin: true` CORS) if the env var is entirely unset — intentional for local dev without a `.env` file, but it means a bare-metal/custom deployment must explicitly export `NODE_ENV=production`; `docker-compose.yml`'s `api` service already does.
- **Login is rate-limited.** `POST /v1/auth/login` is capped at 5 attempts per 15 minutes via `@fastify/rate-limit`, keyed by `ip:tenantCode:username` (`auth.routes.ts`) so one flooded account doesn't lock out other logins behind the same NAT'd IP (e.g. multiple terminals in one pharmacy). The plugin is registered with `global: false` in `app.ts` — only routes that opt in via `config.rateLimit` are throttled; add the same block to any other route that needs it (e.g. `/v1/auth/refresh` isn't currently covered).
- **Monorepo layout:** `apps/web`, `apps/local-server`, `packages/domain-core`, `packages/domain-pharmacy`, `packages/shared-types`, `packages/shared-validation`, `packages/shared-utils`. Dependency direction is one-way: `web → shared-utils` (display only), `local-server → domain-core, domain-pharmacy, shared-*`, `domain-pharmacy → domain-core, shared-*`, `domain-core → shared-*` only. Never let `domain-core`/`domain-pharmacy` import Fastify, MySQL, or React.
- **Money is integer paise everywhere** — never float. Sales are one atomic transaction (`runInTransaction` in `connection.ts`, MySQL `beginTransaction`/`commit`/`rollback`). Idempotency key is `clientTransactionId`. See `docs/CODING_STANDARDS.md` for the full rule set — it's a locked engineering contract, not a suggestion.
- **Migrations are ahead of the old docs:** schema currently at `028_rbac_vendor_admin_backfill.sql` (GST/CGST/SGST, MRP, drug schedule, patient/doctor fields, sale returns/voids, multi-tenancy, customer soft delete, customer gender, purchase-item catalog snapshot, `product_qrcodes` + purchase-item barcode/QR links, shop print-header config, license plans, signup identity columns + password-reset tokens, RBAC backfill). See `docs/DATABASE.md` for the reconciled as-built schema.
- **New roles/permissions need a migration *and* a `seed.ts` edit — and `seed.ts` is now per-row idempotent.** `seed.ts` used to wrap its whole roles/permissions block in `IF (SELECT COUNT(*) FROM roles) = 0`. That assumed the seed was the only writer of `roles`, which stopped being true once `028` backfilled `role-vendor-admin` and `029` a permission row: **migrations run before the seed**, so on a brand-new database the count was no longer zero, the entire block was skipped, and `role-super-admin`, `role-cashier`, `role-inventory-manager` and every permission were never created. Because `users.role_id` has **no real foreign key** (early migrations use inline column-level `REFERENCES`, which MySQL parses and silently ignores), nothing complained until login, where `findByUsernameInTenant` INNER JOINs `roles`, drops the row, and reports "Invalid pharmacy code, username, or password" for a perfectly correct password — **every fresh install was unbootable**. `seedRbac()` now inserts permissions, roles and grants row by row, each behind its own existence check, so the seed is safe to re-run and one pre-existing row can never switch it off again. `031_rbac_base_roles_and_privilege_fix.sql` repairs databases already in that state. A migration is still required for anything already deployed (the seed only runs on demand via `npm run db:seed`), so a new permission means: add it to `ALL_PERMISSIONS`, grant it in `ROLES`, **and** ship an idempotent `NOT EXISTS` migration — follow `028`/`031`.
- **`'*'` in `seed.ts` does not mean "every permission", and SUPER_ADMIN is not a platform admin.** `provisionTenant()` assigns `role-super-admin` to **every tenant administrator** (`TENANT_ADMIN_ROLE_ID`), so anything SUPER_ADMIN holds is held by every pharmacy admin — including anyone who self-signs-up through the public `POST /v1/auth/signup`. `'*'` therefore expands to `SUPER_ADMIN_PERMISSIONS` = `ALL_PERMISSIONS` minus `VENDOR_ONLY_PERMISSIONS` (`tenant.manage`), and `031` deletes the grant from databases that have it. `tenant.manage` **stays in the catalogue** — VENDOR_ADMIN needs it. When adding a permission, consciously decide whether it is vendor-only. Do not read "SUPER_ADMIN" as unrestricted platform administration; the name is a leftover and renaming it would touch provisioning, seeds, migrations and the admin portal.
- **`toAuthUser()` collapses SUPER_ADMIN's permissions to the literal `['*']`** (`auth.repository.ts:103`), discarding its actual `role_permissions` rows. This is load-bearing and non-obvious: `hasPermission()` honours `'*'` so `authorize('x')` passes for anything, but `authorizeExact('tenant.manage')` (the `/v1/admin/*` gate) does a raw `.includes()` that `['*']` never satisfies — which is the reason a stray SUPER_ADMIN→`tenant.manage` grant was **never actually exploitable**. If you ever "clean up" that ternary to return the real codes, the vendor portal opens to every pharmacy admin the moment a vendor-only grant exists. Keep the data correct (see above) so the system is not relying on this one line alone.
- **Workspace packages resolve through built `dist/*.d.ts`.** A bare `npm run typecheck` reports phantom "has no exported member" errors whenever a package's source is ahead of its build — run `npm run build` first, then typecheck. Adding an export to `domain-core`/`shared-*` is not visible to `local-server`/`web` until that package is rebuilt.
- **Customers:** directory CRUD is live (`/v1/customers`, `CustomersPage`), but sales are **not** linked to customers — `sales.customer_id` and `createSaleSchema.customerId` exist and `SalesService` still ignores the field. Writes are gated on `customers.create`; there is no `customers.update` permission, and adding one needs a data migration because `seed.ts` only inserts permissions when `roles` is empty. `name` and `phone` are mandatory on `POST /v1/customers` (Zod + service-level check); `gender` (`'M'|'F'|'O'`, migration `025_customers_gender.sql`) is optional and only ever set from the Add/Edit customer modal. POS Checkout (`PosPage.tsx`) also has a bill-time quick-add — name + phone only, finds-or-creates a customer via the same `/v1/customers` endpoints — but it does not send `customerId` on the sale, so the new customer and the sale stay unlinked in the database. See `docs/screens/customers.md` and `docs/screens/pos-checkout.md`.
- **Purchase-item catalog snapshot:** `purchase_invoice_items.product_*` columns (022) are a point-in-time copy of the linked `products` row, never a live join. They are written only by `applyProductSnapshot()` in `purchases.repository.ts`, which must be called at *every* point `product_id` changes (insert, `updateItems`, `confirm`) and clears the whole snapshot when a row becomes unmatched. They are server-derived: do not add them to `ItemPatch` or the Zod request schemas. Migration `023` completed the copy with `product_catalog_name` (`products.name` — `product_name` was already taken by the vendor's PDF text) and added `barcode_id` / `qrcode_id`, which are the **one exception to the snapshot rule**: real FKs into `product_barcodes` / a new `product_qrcodes` table, `ON DELETE RESTRICT`, resolving to whatever the code row says today. Both pick the product's oldest code (`ORDER BY created_at, id LIMIT 1`). Nothing writes `product_qrcodes` yet — no CRUD, no UI — so `qrcode_id` is always NULL.
- **Shop scoping is the multi-pharmacy safety rule — every query, every time.** One MySQL database
  holds every pharmacy, and `shop_id` is the only thing separating them. Two mechanical rules:
  1. **Read the caller's shop with `requireShopId(request)`** (`shared/middleware/auth.middleware.ts`),
     which 401s when `request.auth` is missing. The old `request.auth?.shopId ?? DEFAULT_SHOP_ID`
     idiom is gone from every route module and must not come back — on a multi-pharmacy database it
     silently hands out the `default` pharmacy's rows. There is no `DEFAULT_SHOP_ID` constant in
     `routes/` any more.
  2. **Every `SELECT`/`UPDATE`/`DELETE` on a shop-scoped table needs `shop_id = ?`** — `products`,
     `product_batches`, `product_barcodes`, `product_qrcodes`, `inventory_balances`,
     `stock_movements`, `sales`, `sale_items`, `payments`, `customers`, `purchase_invoices`,
     `purchase_invoice_items`, `sale_returns`, `sale_return_items`. The **one** allowed exception is
     a child query reached through a parent already loaded `WHERE shop_id = ? AND id = ?` (sale items
     under a verified sale, invoice items under a verified purchase invoice, batches under a product
     verified by `getProduct(shopId, …)`) — there the parent lookup *is* the ownership check, so
     never remove it. A product/sale/invoice id arriving from the client is never proof of ownership:
     a foreign id must come back `404`, not another pharmacy's data.
  Repository signatures encode this: `InventoryRepository`'s `batchExists`/`getBalance`/
  `listMovements`/`sumMovements`/`hasOpeningStock` all take `shopId` first. Don't add a method taking
  a bare `productId`. See `docs/BUSINESS_RULES.md` § Multi-tenancy and licensing.
  The `sales` status `UPDATE`s in `returnSaleAtomic`/`voidSaleAtomic` (`sales.repository.ts`) now
  repeat `AND shop_id = ?` directly on the mutation, not just on the preceding `FOR UPDATE` guard
  read — keep doing this on any new status-mutating query even when a parent lookup already checked
  ownership earlier in the same transaction.
- **Shop *and* terminal come from the access token.** `requireShopId()` and `requireTerminalId()`
  (`shared/middleware/auth.middleware.ts`) are the only ways a route may read them; neither has a
  fallback constant. The terminal is resolved once at login from the user's own shop
  (`SqlTerminalRepository.findDefaultTerminalForShop()` — oldest active terminal), stored on the
  `sessions` row, carried in the JWT, and re-signed from the session on refresh; `POST /v1/auth/login`
  returns it as `terminal: { id, name } | null`. A shop with no active terminal gets
  `409 NO_ACTIVE_TERMINAL` on `POST /v1/sales` instead of silently borrowing someone else's. Do not
  reintroduce a `DEFAULT_TERMINAL_ID`/`DEFAULT_SHOP_ID` constant in a route file — the previous
  `'counter-1'` constant stamped every new tenant's sales with the DEFAULT tenant's terminal.
- **License expiry dates are validated, not trusted.** `licenseExpiresAtSchema`
  (`packages/shared-validation`) requires a real ISO-8601 instant on the manual-override write path
  (`issueLicenseSchema.expiresAt`), and `evaluateLicense()` returns `BLOCKED / LICENSE_INVALID` for
  an unparseable stored value rather than falling through to `LICENSE_EXPIRED`. Note the
  migration-seeded rows use MySQL `UTC_TIMESTAMP()` format (`'2028-09-05 10:20:30'`), which Node
  parses as *local* time — new rows written by the app are ISO/UTC, so the two formats coexist in
  `licenses.expires_at`.
- **License plans (migration `026_license_plans.sql`) + per-request enforcement.** `license_plans`
  is a fixed catalogue (`TRIAL` 14 days free, `MONTH_1`/`MONTH_3`/`MONTH_6`/`YEAR_1` at
  ₹699/₹2000/₹3500/₹5000). `createTenant()` always issues `TRIAL` server-side (no client-supplied
  expiry — `createTenantSchema` has no `licenseExpiresAt` field). `renewLicense()`
  (`tenant-admin.service.ts`, exposed as `POST /v1/admin/tenants/:tenantId/renew`) is manual
  UPI/cash renewal — **no payment gateway anywhere in this codebase** — extending from
  `max(now, currentExpiry)` by the plan's `duration_days` and snapshotting `price_paise` onto the
  new license row; rejects `planCode: 'TRIAL'` with `409 TRIAL_NOT_RENEWABLE`. The old raw-date
  `issueLicense()`/`POST .../license` path is unchanged, kept for support use, and leaves
  `plan_code`/`price_paise` `NULL`. License enforcement is no longer login/refresh-only:
  `shared/middleware/license-guard.middleware.ts` re-checks every POS-protected route
  (wired via `createProtectedPreHandlers()` in `auth.middleware.ts`, applied in `sales`,
  `inventory`, `customers`, `catalog`, `purchases`, `reports`, `backup`, `qr` routes — deliberately
  **not** `/v1/admin/*` or `/v1/auth/*`) against one shared module-level cache, 60s TTL, invalidated
  immediately by `renewLicense()`/`revokeLicense()` after their DB write commits. Never construct a
  second `createLicenseGuardMiddleware` cache instance per route file.
- **Self-service pharmacy signup is now wired, and deliberately unverified.**
  `POST /v1/auth/signup` (`routes/auth.routes.ts`) is the only unauthenticated route that can
  create a tenant. It validates with `signupTenantSchema` (`packages/shared-validation`), calls
  `createTenant()` (`tenant-admin.service.ts` — the **same** function the vendor-admin "New
  tenant" screen uses, so signup and vendor-created tenants are indistinguishable in the `tenants`
  table), then immediately calls `authService.login()` with the credentials just created so the
  response is a normal `LoginResult` and the new pharmacy lands straight in the POS. Rate-limited
  5/15min keyed by `ip:tenantCode`, mirroring `/v1/auth/login`'s pattern. Frontend entry point is
  a "Sign up" link on `LoginPage.tsx` opening `SignupPage.tsx`; `App.tsx` toggles between them
  with a `showSignup` state flag (still no router). See `docs/screens/signup.md` for the full
  screen doc.
  `provisionTenant()` (`application/tenant-provisioning.service.ts`) is unchanged and still the
  actual writer: tenant + shop + default terminal (`Counter 1`) + admin user (`role-super-admin`)
  + an `ACTIVE TRIAL` licence, expiry computed server-side from `license_plans.duration_days` —
  never client-supplied, and it stays **transaction-neutral** (no `BEGIN`/`COMMIT` of its own) so
  a future flow can still commit provisioning and a first session together in one transaction.
  **There is still no email/SMS transport in this repo** — no nodemailer/SMTP/Twilio/MSG91
  dependency, no config key for one — so signup deliberately does **not** populate
  `users.email`/`users.phone` (globally unique, migration `027_pharmacy_signup.sql`) from the
  optional contact fields; those stay `NULL` on this path and the contact fields are stored on
  `tenants` only, as unconfirmed bookkeeping. Real email/OTP verification is intentionally
  deferred to when a tenant tries to upgrade off the trial (renewal already requires manual
  UPI/cash contact with the vendor — see `renewLicense()`). Anti-abuse today is the rate limit
  alone; no CAPTCHA, no contact verification, no junk-tenant cleanup job.
  The unused seam this leaves in place, for whenever real verification is built: migration `027`'s
  `password_reset_tokens` table (SHA-256 `token_hash`, single-use via `used_at`),
  `SqlPasswordResetTokenRepository`, `PasswordResetTokenRepository` / `AuthUnitOfWork` /
  `TransactionRunner` in `domain-core`, and `MySqlTransactionRunner`
  (`infrastructure/database/transaction-runner.ts`) — nothing imports `MySqlTransactionRunner`
  yet; it is intentional unused plumbing, not dead code to delete. `provisionTenant()`'s
  `adminEmail`/`adminPhone` inputs also exist for a future verified-signup path and stay `null` on
  both the current signup route and the vendor-admin path.
- **Stock only ever moves through `recordStockMovement()`** (`infrastructure/database/stock-movement.ts`) — it is the single writer that keeps `product_batches.quantity`, `stock_movements` and `inventory_balances` in step. Both batch-creating paths (`purchases.repository.ts` `confirm()`, `catalog.repository.ts` batch create) deliberately `INSERT ... quantity 0` and then apply the opening quantity through it. Never set `product_batches.quantity` directly. A build that skipped this left invoice `CP/26-27/179` CONFIRMED with 119 batches at quantity 0 and an empty `stock_movements` table — a pharmacy product in that state sells as `422 INSUFFICIENT_STOCK` (FEFO sees no batch with `quantity > 0`) even though the invoice looks confirmed. Repair with `npm run reset:invoice` then re-confirm. The **mirror-image** breakage is a batch written directly with quantity but **no `inventory_balances` row at all** (ad-hoc SQL, old test fixtures): FEFO allocates it fine, so the item scans, prices and sits in the cart, and only the balance decrement fails — the whole bill dies at Charge on a product every screen shows as in stock. Repair with `npm run fix:stock-ledger` (inside `apps/local-server`; dry run by default, `-- --apply` to write). It zeroes each orphaned batch and re-applies the same quantity through `recordStockMovement`, so the shelf quantity is unchanged and the ledger gains an `OPENING_STOCK` / `LEDGER_BACKFILL` row explaining it. It deliberately **reports and skips** products whose balance merely disagrees with their batch sum — that is a lost movement, not a missing one, and picking which number is right is a human call. `inventory_balances` is updated with a single atomic `INSERT ... ON DUPLICATE KEY UPDATE quantity = quantity + <delta>` (row alias syntax, MySQL 8.0.19+) rather than a read-then-write — do not revert this to a `SELECT` followed by an absolute `UPDATE`, that reopens a lost-update race between concurrent movements on the same product.
- **`availableQuantity` means *sellable*, not *on the shelf*.** For a pharmacy product,
  `findProduct()` (`catalog.repository.ts`) returns `min(batch sum, inventory_balances.quantity)`,
  both shop-scoped, counting only unexpired batches with `quantity > 0`. It used to report the
  batch sum alone, which let the POS advertise stock the sale path would refuse: a pharmacy sale
  must clear **both** gates (FEFO reads `product_batches`, then `recordStockMovement` decrements
  `inventory_balances`), so any product where the two disagree added to the cart happily and
  failed the entire bill at Charge. Keep both terms in that `min()` — reporting either one alone
  reopens the same class of bug. `PosPage.tsx` relies on this: `sellableQuantity`/`canAddUnit`
  block the add and show the error at scan time, which is where an operator can act on it.
- **Dashboard `inventoryValuePaise` is a cost-basis figure, priced per batch for pharmacy stock, not
  per product.** `getInventoryReport()` (`reports.repository.ts`) sums
  `quantity × purchase_price_paise` per unexpired, in-stock batch for pharmacy products (`SUM` over
  `product_batches`, same eligibility `hydrateProduct()`/`availableQuantity` already treats as
  sellable) — i.e. "money tied up in stock" at what the pharmacy actually paid, not what it could
  sell for. It previously valued at `selling_price_paise` (retail/MRP), which is correct for a
  "retail value of stock on hand" metric but not for "inventory value" in the sense of purchase
  cost — it overstated the figure by the retail markup (often 4-5x) and didn't reconcile against a
  purchase invoice's own total after a fresh import. `products.selling_price_paise` is also set
  once at first import/edit and never updated when a later purchase brings the same product in at a
  new price (only the new/matched `product_batches` row gets the new price), so per-batch valuation
  (rather than total-quantity × one product-level price) was already required regardless of which
  price field is used. Retail products keep
  `inventory_balances.quantity × products.selling_price_paise` — they have no batches and no
  purchase-price field anywhere in the schema, so selling price is the only price available.
  `InventoryReportItem.unitPricePaise` for a pharmacy product is a derived weighted-average purchase
  cost (`valuePaise / quantity`) — `valuePaise` is the authoritative figure, not
  `unitPricePaise × quantity`, whenever a product's batches differ in price.
- **All three sales reports bucket by shop-local calendar days, through one helper.** `dayWindow()`
  in `reports.repository.ts` is the only definition of a report day, used by `getDailySales`,
  `getSalesSummary` and `getDashboardAnalytics` — `sales.created_at` is an ISO-UTC `VARCHAR`, and
  grouping it by its raw date string put a bill rung at 01:00 IST on the previous day. Two rules
  hold it together: (1) the `WHERE` clause stays a **plain indexed range** on `created_at` between
  exact UTC instants for the local day boundaries — never
  `WHERE DATE(CONVERT_TZ(created_at, …)) BETWEEN …`, which defeats `idx_sales_created_at`; the
  conversion lives only in `localDateExpr()` for `SELECT`/`GROUP BY`. (2) The zone is the single
  `SHOP_TIME_ZONE` constant and the offset is **bound as a parameter** — no `'+05:30'` literal in
  any query string. There is no `shops.timezone` column (verified across every migration); this
  helper is the documented seam where one would plug in, and the India-only assumption is recorded
  in `docs/BUSINESS_RULES.md`. Note this **changed the numbers** `/v1/reports/daily-sales` returns
  for shops trading past midnight — that was the bug, not a regression.
- **Dashboard period: `days` days ending today, and period totals are sums over `trend`.**
  `?days=N` (1–90, default 14) was always accepted by `dashboardAnalyticsSchema`; the UI now sends
  it. `trend[]` is always exactly `days` zero-filled points carrying `saleCount`, `revenuePaise`
  and `itemCount`, and `DashboardPage.tsx` reduces them for revenue/bills/items/average bill —
  **do not add server-side period aggregates**, that is a second source of truth for the same
  number. The "Today" range deliberately fetches `days=2` and slices the extra leading day off:
  a 1-day window has no yesterday for the vs-yesterday delta, which is suppressed at every other
  range. A range change dims the analytics half rather than blanking the page. The analytics half
  (KPI cards 1–2, chart, payments, top products) moves with the selector; the operational half
  (stock, expiry, attention, recent sales) is point-in-time and must not start depending on it.
- **Dashboard alerts: one low-stock definition, one expiry eligibility condition.** `lowStock()` in
  `reports.repository.ts` is the single source for `lowStockCount`, `criticalStockCount` *and*
  `lowStockItems[].status` — `CRITICAL` is `quantity <= floor(lowStockThreshold / 2)`, `LOW` is the
  rest of `quantity <= lowStockThreshold`, so critical is always a subset. There is no per-product
  reorder level in the schema; don't add a second threshold rule in the UI. `expiry()` layers date
  buckets over one condition (`product_batches.shop_id = ? AND quantity > 0`) against "today" in
  `Asia/Kolkata` — `within7 ⊂ within30`, **counts are distinct products, `items[]` are batches**, so
  a product with five expired batches counts once but lists several times. `daysLeft` is a
  calendar-day difference computed server-side (-1 yesterday / 0 today / 1 tomorrow), never in the
  browser's zone. `recentSales[].paymentMethod` is `'SPLIT'` for a bill with >1 distinct tender and
  `null` when unpaid — never "the first payment". The Low Stock row's **Purchase** link only
  navigates to Import invoice: nothing in this codebase creates a purchase order, so don't label it
  "Reorder". `DashboardPage` takes `onNavigate` (there is still no router) and hides every quick
  action the user lacks permission for. See `docs/screens/dashboard.md`.
- **Stock errors name the product, the numbers, and the cause.** `describeStockFailure()`
  (`stock-movement.ts`) runs only on the throw path and distinguishes *missing balance row*
  ("has no stock ledger entry … record the opening stock") from *genuine shortage*
  ("N requested, M available") from *batch shortage*. The old single string
  `'Insufficient stock for this operation'` was true of every failure and actionable for none —
  do not collapse these back into one message. `build-sale-commit.ts` carries the matching
  quantified wording for the FEFO-level and non-pharmacy checks.
- **FEFO batch candidates are row-locked.** `loadBuildContext()` in `sales.repository.ts` selects `product_batches` with `FOR UPDATE` before `allocateFefo()` picks batches, so two concurrent sales touching the same product's batches serialize instead of both reading the same available quantity and one failing late with a generic `INSUFFICIENT_STOCK`.
- **Purchase per-unit costing is intentionally rounded.** `costPerBase`/`mrpPerBase` in `purchases.repository.ts` `confirm()` (`Math.round(costPaise / packSize)`) is bounded rounding, not a bug — `purchase_invoice_items.purchase_cost_paise` keeps the exact pack-level amount. Never reconstruct an invoice total or run financial reconciliation from `cost_per_base_unit_paise * base_quantity`; use `purchase_cost_paise`.
- **Idempotency: a failed sale/return/void leaves no row.** The `PROCESSING` row in `idempotency_records` is `INSERT`ed inside the same transaction as the sale, so any error rolls it back too. `status = 'FAILED'` is therefore never written and retrying the same `clientTransactionId` after a failure is allowed by design (insufficient stock → restock → retry). The `CONFLICT` "unexpected state" branch in `sales.repository.ts` is defensive, for legacy rows only. Do **not** add a FAILED-marking catch or write it on a separate connection — that makes the branch reachable and permanently blocks legitimate retries. See `docs/DATABASE.md` §14.
- **Sales screen:** `GET /v1/sales` (`sales.view`) + `SalesPage.tsx` — paginated bill list with
  search (invoice no / patient name), date range, status filter, and per-row Print / PDF reusing
  the receipt endpoints. The sidebar gate moved from `reports.view` to `sales.view` so it matches
  the API (a seeded `CASHIER` has `sales.view` but not `reports.view` and was locked out of their
  own bills). There is still **no** `GET /v1/sales/:id` JSON route, so the screen cannot show line
  items, and returns/void remain API-only with no UI. `CANCELLED` is displayed as "Returned" — it
  is set only by a full return. See `docs/screens/sales.md`.
- **Receipts:** three renderers off one shared `loadInvoiceView()` in `sales.routes.ts` — A4 PDF (`GET /v1/sales/:id/invoice.pdf`, pdfmake, `?download=1` forces `attachment`), the **A4 HTML twin** (`GET /v1/sales/:id/invoice.html`, `infrastructure/receipt/invoice-html.ts`) and the 80mm roll slip (`GET /v1/sales/:id/receipt.html`, `infrastructure/receipt/receipt-html.ts`). The POS/Sales **Print** button prints the *A4 HTML*, not the roll slip: it fetches the HTML (Bearer auth means an iframe `src` can't work) and injects it as `srcdoc` into a hidden off-screen iframe sized 794×1123 (A4 at 96dpi), then calls `print()` from the parent — see `apps/web/src/lib/print.ts`. Nothing in the UI points at `receipt.html` any more; it is kept for roll printers. Neither HTML document self-prints. No USB/ESC-POS path exists.
- **The invoice PDF embeds Roboto — never switch it back to a built-in PDF font.** The 14 built-in
  fonts (Helvetica & co.) are WinAnsi-encoded and WinAnsi has no Indian Rupee Sign, so pdfkit
  encoded `₹` (U+20B9) by its low byte `0xB9` — superscript one — and every amount on every bill
  printed as `¹934.13`. `invoiceFonts()` (`infrastructure/pdf/pdf-fonts.ts`) pulls the Roboto TTFs
  out of pdfmake's own `build/vfs_fonts.js` base64 map (no new dependency, no font file in the repo)
  and hands Buffers to `PdfPrinter`; pdfmake's `TFontDictionary` types each face as a `string` path,
  so the constructor call carries a documented cast. Any replacement face must carry U+20B9.
- **Amounts in the item table and GST summary print bare, without `₹`** — `360.60`, not `₹360.60`,
  matching the reference bill. The symbol survives only where an amount stands alone: the meta
  grid's `Total Amount`, the totals block's `Total`, and the savings line. Both A4 renderers do this
  through a local `amount()` = `formatPaise(paise, '')`; they must agree column for column or the
  printed page and the downloaded PDF of one bill stop matching. Dropping the symbol also returned a
  character of width per money column to `Medicine Name`, which is the only flexible column.
- **Both A4 documents are page-numbered, but only the PDF's numbering is reliable.** The PDF uses
  pdfmake's `footer(currentPage, pageCount)` (bill number bottom-left, `Page X of Y` bottom-right);
  `pageCount` only exists after layout, so it can never be page content. The HTML twin declares the
  same pair as `@page { @bottom-left / @bottom-right }` margin boxes — correct CSS, honoured by
  Firefox/Safari and paged-media engines, **not implemented by Chromium**, so a bill printed through
  the Print button shows numbers only if the operator ticks "Headers and footers" in Chrome's print
  dialog. Interpolate into that rule with `cssString()`, never `esc()`: `<style>` has no entity
  parsing, so HTML escaping prints literally *and* fails to contain the value.
- **All three printed date/time renderers force `timeZone: 'Asia/Kolkata'`.** `formatDateTime()` in
  `invoice-pdf.ts`, `invoice-html.ts` (A4) and `receipt-html.ts` (80mm) all call
  `Date#toLocaleString('en-IN', {...})` — without an explicit `timeZone` this falls back to the
  server **process's** local zone (e.g. UTC in a container), not India time, so a bill's printed
  "Order Date" could silently read up to 5.5 hours off the real sale time depending on where the API
  happens to be deployed. All three now pass `timeZone: 'Asia/Kolkata'` explicitly. Keep this in sync
  across all three if the format ever changes — they must never diverge on the time they print for
  the same sale.
- **The A4 invoice's item batch line has no Pack field**, matching the reference bill exactly:
  `Batch: <no> Exp: <date>`, no `Pack: <size>` suffix. This differs from the 80mm thermal
  `receipt-html.ts`, which **does** still print `Pack:` on its batch line — the two renderers are
  intentionally different here, not drifted; don't "fix" one to match the other.
- **The A4 patient block auto-hides when there's no patient data**, on top of the existing
  `showPatientBlock` config toggle. `hasPatientData()` (duplicated identically in `invoice-pdf.ts`
  and `invoice-html.ts` — keep both in sync) checks name/age/address/phone/doctorName; if all are
  empty, the meta grid renders exactly like `showPatientBlock: false` (just Bill No./Order Date/Total
  Amount) even when the shop's setting has the toggle on, so a walk-in sale with no patient info
  entered doesn't print a block of bare `-` placeholders.
- **An item row and its Batch/Exp/Pack row are one block.** Each medicine occupies two body rows;
  the PDF's `hLineWidth` returns `0` above every batch row (even body indices — header is 0, item
  rows odd, batch rows even) and the HTML drops `border-top` on `.batch-row` while adding one to
  each priced row. Without this a wrapped product name reads as part of the item above it. The HTML
  twin also uses `table-layout: fixed` + a `<colgroup>` in the PDF's width proportions, repeats
  `<thead>` per sheet, and holds a pair together with `break-inside`/`break-after: avoid`.
- **Printed A4 layout follows the reference pharmacy bill** (`Safari.pdf` sample): identity block stacked left — shop name, `Store Address : <address> CONTACT NO:-<phone>`, `Drug License Number : <dl>, GST : <gst>`, document title — then a hairline, then the meta grid. **Bill No. / Order Date live in the meta grid, not the header**, and always print; `showPatientBlock: false` drops only the patient rows and keeps a `Total Amount` row. Grid labels are the reference bill's (`Patient Contact Number`, `Patient Age`, `Prescribed By`, `Order Date`). The three identity lines come from `buildHeaderLines()` in `header-config.ts` — change wording there, once, or the PDF and the printed page drift. `DEFAULT_RECEIPT_HEADER.alignment` is `'left'` (stored shop configs still win). The item table has **no HSN column** (dropped to match the reference bill; `InvoicePdfItem.hsnCode` still exists as domain data, it's just not displayed) and, like the GST Summary table below it, uses a full grid (`hLineWidth`/`vLineWidth` both set in the PDF, `border` not `border-bottom` in the HTML) instead of horizontal-only rules — keep the PDF and HTML column count/border style in sync if either changes.
- **Printed header is configuration, not layout code.** Both renderers take their header from one
  `ReceiptHeaderConfig` (`infrastructure/receipt/header-config.ts`), stored per shop as JSON in
  `shops.receipt_header_json` (migration `024`) and edited in Shop Settings → **Print Header**
  (document title, tagline, email, website, footer note, `alignment: 'left' | 'center'`, and eight
  `show*` toggles). `parseReceiptHeader()` is total — missing column, bad JSON or a newer field all
  fall back to `DEFAULT_RECEIPT_HEADER`, so a settings row can never make a bill unprintable. When
  you add a header field, add it in five places: the config type + defaults, `receiptHeaderConfigSchema`
  (`packages/shared-validation`), `ReceiptHeaderConfig` in `apps/web/src/api/pos-api.ts`, the
  `buildHeaderBlock()`/`buildMetaGrid()` pair in `invoice-pdf.ts`, and the header markup in
  `invoice-html.ts` + `receipt-html.ts` — the renderers must agree or the PDF, the printed page and
  the thermal slip drift apart. (Shared line wording belongs in `buildHeaderLines()` instead.)
  Empty text fields are stored as `null`, which means "print nothing on that line" (so a cleared
  `documentTitle` is *not* re-defaulted).
- **Expired access tokens are recovered silently in the POS web app — never per screen.** The
  access token is a 15-minute JWT (`ACCESS_TOKEN_TTL_SECONDS`, `infrastructure/auth/token-signer.ts`
  and `domain-core/auth/auth.service.ts`), so an ordinary counter shift outlives it and
  `authenticate()` starts returning `401 UNAUTHORIZED / "Invalid or expired access token"`. Every
  web request now goes through `fetchWithAuthRetry()` (`apps/web/src/api/client.ts`): on a 401 it
  calls `refreshAccessToken()` (`apps/web/src/lib/auth-refresh.ts`), which `POST`s
  `/v1/auth/refresh` with `pos.refreshToken`, stores the new access token and retries the original
  request **exactly once** — a second 401 throws the normal `ApiError`. Three rules hold this
  together: (1) the refresh is **single-flight** (module-level promise) so N simultaneous 401s cost
  one refresh call, and a caller whose captured token is already stale gets the stored one back with
  no network hop — screens read the token once at render, so stale token strings are normal;
  (2) `auth-refresh.ts` uses **plain `fetch`** against `API_BASE` (`apps/web/src/api/api-base.ts`,
  extracted from `client.ts` purely to avoid a `client ↔ auth-refresh` import cycle) so a failing
  refresh can never re-enter the retry path; (3) the retry only engages when the caller sent a token
  **and** a `pos.refreshToken` exists — that guard is what keeps the vendor-admin portal, which
  shares `client.ts` but stores only `admin.accessToken`, on its old behaviour. Do **not** add 401
  handling to individual pages. Retrying `POST /v1/sales` is safe because the sale is keyed by
  `clientTransactionId` and a request the server rejected with 401 never created a row.
  When the refresh itself fails (refresh token older than 7 days, session revoked, tenant disabled,
  licence blocked), `auth-refresh.ts` calls `clearSession()` — which touches only the four `pos.*`
  keys, never `admin.*` — and dispatches the `pos:session-expired` window event; `App.tsx` listens,
  sets `authed=false` and passes `sessionExpired` to `LoginPage`, which shows "Your session expired.
  Please sign in again.". The in-progress cart is dropped, same as a manual logout. TTLs
  (15 min access / 7 day refresh) and the absence of refresh-token rotation are deliberate — an
  early 401 is a clock/revocation question, not a reason to retune them.
- **Product name search is two-pass, and the policy lives in the domain service.**
  `CatalogService.searchProducts()` (`packages/domain-core/src/catalog/catalog.service.ts`) runs
  `name LIKE 'q%'` and, **only when that returns zero rows**, re-runs as `name LIKE '%q%'`; a
  non-empty prefix result is returned untouched and the second query never fires. The repository
  runs exactly one query per call (`match: 'PREFIX' | 'CONTAINS'` on the query object) — never move
  the fallback decision into `catalog.repository.ts`, or other callers silently inherit it. Both
  passes carry the same `shopId` and `limit`, and keep `shop_id = ?`, `is_active = 1`,
  `ORDER BY name`, `LIMIT ?`. A `barcode=` lookup is an identity lookup and takes neither pass.
  The pass that produced the rows is reported as `meta.matchMode` on the API envelope
  (`'BARCODE' | 'PREFIX' | 'CONTAINS'`) — **never inside `data`**, which stays a plain product
  array so `searchByBarcode()` and the existing tests are unaffected; the web side reads it with
  `apiRequestWithMeta()` (`apps/web/src/api/client.ts`, sibling of `apiRequestPaged`). `apps/web`
  can't import domain-core, so `ProductMatchMode` is declared twice on purpose (domain-core
  `catalog.types.ts` and `apps/web/src/api/pos-api.ts`) — keep the two unions identical.
  LIKE input goes through `buildNameLikePattern()` (exported from `catalog.repository.ts`, unit
  tested in `apps/local-server/src/product-search-pattern.test.ts`), which escapes `%`, `_` and `\`
  and is paired with `ESCAPE '\'` in the SQL — before this, a typed `%` matched every product.
  PosPage renders a `.suggestion-hint` "No exact match — did you mean…" row only when
  `matchMode === 'CONTAINS'` **and** there is at least one result; the hint is not part of
  `suggestions`, so keyboard navigation indexes are unchanged. `LIKE '%term%'` can't use a prefix
  index — acceptable only because it runs after an empty prefix pass and carries the same `LIMIT`;
  a much larger catalogue wants `FULLTEXT`, not a wider `LIKE`.
- **Route source of truth:** `apps/local-server/src/routes/*.routes.ts` — always check these before trusting `docs/API.md` on a fast-moving endpoint, and update the doc if you change a route.
- **Vendor-admin tenant-detail now covers users, sales, invoices, and activity — all under the existing `tenant.manage` permission, no new RBAC migration.** `apps/local-server/src/application/tenant-admin-ops.service.ts` adds `listTenantUsers`/`createTenantUser`/`resetTenantUserPassword`/`listTenantSales`/`listTenantPurchaseInvoices`/`listTenantActivity`, wired into `admin.routes.ts` as `GET/POST /v1/admin/tenants/:tenantId/users`, `POST .../users/:userId/reset-password`, `GET .../sales`, `GET .../purchase-invoices`, `GET .../activity` (all paginated, `pageSize` capped at 50). No migration `029`/`030` was needed — `shops.tenant_id` was already indexed by migration `020` (`idx_shops_tenant_id`), which is what every one of these tenant-wide queries joins through (`users`/`sales`/`purchase_invoices`/`audit_logs` carry only `shop_id`, never `tenant_id`). `createTenantUser`'s `roleId` is checked against an explicit allow-list (`ALLOWED_TENANT_USER_ROLE_IDS` — `role-cashier`, `role-inventory-manager` only; never `role-super-admin` or `role-vendor-admin`), and its `shopId` is re-verified against `shops.tenant_id` server-side, never trusted from the request. Password reset revokes the user's active sessions and returns the new plaintext password exactly once (no email/SMS transport exists in this codebase, so there's no reset-link flow). Frontend: `TenantDetailPage.tsx` gained a tab row (Overview/Users/Sales/Purchase Invoices/Activity); paginated lists use `apiRequestPaged()` (`apps/web/src/api/client.ts`), a sibling to `apiRequest()` that also returns the response's `meta: { page, pageSize, total }`.
- **`audit_logs` now has writers.** `apps/local-server/src/infrastructure/database/audit-log.ts` (`writeAuditLog()`) is the single insert point, called from four places: `auth.routes.ts` (login success), `sales.repository.ts::createSaleAtomic` (sale created), `purchases.repository.ts::confirm` (purchase invoice confirmed), and `stock-movement.ts::recordStockMovement` (every stock movement — the one existing choke point for stock writes, so don't add a second `STOCK_ADJUSTED` write from a caller like purchase confirm, that would double it). Each write happens inside the same transaction as the operation it records, where one exists.
- **Camera barcode/QR scanning (POS Checkout) uses `@zxing/browser` + `@zxing/library`** — new
  dependencies added to `apps/web/package.json`; per the lock-file gotcha above, the root
  `package-lock.json` must be regenerated (`npm install --package-lock-only`) whenever these versions
  change — the first `docker compose up --build` after adding them failed on `npm ci` with
  "Missing: @zxing/browser@0.2.1 from lock file" until that was done. `CameraScannerModal.tsx`
  (`apps/web/src/components/CameraScannerModal.tsx`) requires a secure context
  (`window.isSecureContext`/`navigator.mediaDevices`) — plain `http://<lan-ip>` deployments (the
  API's own default per the port gotcha above) will not get camera access in the browser; only
  `https://` or `localhost` origins can. It decodes with no format restriction (`TRY_HARDER: true`),
  so both 1D barcodes and QR/DataMatrix codes are tried. `GET /v1/products/search?barcode=`
  (`catalog.repository.ts` `searchProducts`) was extended to match `product_qrcodes` in addition to
  `product_barcodes`, shop-scoped, so a scanned QR label resolves the same as a printed barcode —
  see `docs/screens/pos-checkout.md` and `docs/DATABASE.md` § Code links.
- **UI theme + shell.** Design tokens (`--primary #0f766e`, `--bg`, `--text`, `--border`, …) are CSS variables on `:root` in `apps/web/src/styles.css`; older screens still use literal hex, only redesigned surfaces use the vars. The sidebar (`AppShell.tsx`) groups existing screens into collapsible sections whose state lives in `localStorage` (`pos.sidebar.collapsed`). POS Checkout is a viewport-height two-column grid (search + cart table | 360px checkout panel) with F1/F2/F5/F6/F9 shortcuts — see `docs/screens/pos-checkout.md`. No new API/DB behaviour.
