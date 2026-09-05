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
- **Database: MySQL via `mysql2/promise`**, connection pool in `apps/local-server/src/infrastructure/database/connection.ts`. There is no `node:sqlite` usage in the app code — the only mention is a comment on the `DbClient` interface in `connection.ts` noting its shape mirrors `node:sqlite`'s `prepare().get/.all/.run()` API for easier porting, not an actual dependency. No special Node 22.5+ requirement follows from this; `engines` in root `package.json` (`>=20.0.0`) is the real constraint — TBD, verify against your installed Node if issues come up.
- **Default port:** API on `3000`, bound to `0.0.0.0` per `.env.example` (`HOST=0.0.0.0`) — be aware this is LAN-reachable by default; set `HOST=127.0.0.1` if you want it local-only.
- **Seed admin:** `admin` / `admin123` (default shop `default`, terminal `counter-1`, tenant `DEFAULT`/`tenant-0`). Override password via `SEED_ADMIN_PASSWORD` env var.
- **Multi-tenant + licensing:** `tenants`/`licenses` tables added in migrations `019`/`020`. `shops.tenant_id` is the only new tenant-scoping column — everything else still scopes by `shop_id` only, joined through `shops.tenant_id` when tenant identity is needed. Login accepts an optional `tenantCode` ("Pharmacy Code" in the UI); omitted, it resolves to `DEFAULT`. A separate vendor-only admin portal lives at `apps/web/admin.html` (`/v1/admin/*` routes, gated by the exact permission `tenant.manage` via `authorizeExact()` — deliberately does not honor `SUPER_ADMIN`'s `*` wildcard). Vendor-admin seed login: `vendor-admin` / `vendor123` (tenant `SYSTEM`/`tenant-system`, never license-checked). Override via `SEED_VENDOR_ADMIN_PASSWORD`. See `docs/BUSINESS_RULES.md` § Multi-tenancy and licensing for the isolation/license invariants.
- **Repo is not a git repo yet** (no `.git`) as of this consolidation.
- **Monorepo layout:** `apps/web`, `apps/local-server`, `packages/domain-core`, `packages/domain-pharmacy`, `packages/shared-types`, `packages/shared-validation`, `packages/shared-utils`. Dependency direction is one-way: `web → shared-utils` (display only), `local-server → domain-core, domain-pharmacy, shared-*`, `domain-pharmacy → domain-core, shared-*`, `domain-core → shared-*` only. Never let `domain-core`/`domain-pharmacy` import Fastify, MySQL, or React.
- **Money is integer paise everywhere** — never float. Sales are one atomic transaction (`runInTransaction` in `connection.ts`, MySQL `beginTransaction`/`commit`/`rollback`). Idempotency key is `clientTransactionId`. See `docs/CODING_STANDARDS.md` for the full rule set — it's a locked engineering contract, not a suggestion.
- **Migrations are ahead of the old docs:** schema currently at `024_shop_receipt_header.sql` (GST/CGST/SGST, MRP, drug schedule, patient/doctor fields, sale returns/voids, multi-tenancy, customer soft delete, purchase-item catalog snapshot, `product_qrcodes` + purchase-item barcode/QR links, shop print-header config). See `docs/DATABASE.md` for the reconciled as-built schema.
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
  (`packages/shared-validation`) requires a real ISO-8601 instant on both admin write paths, and
  `evaluateLicense()` returns `BLOCKED / LICENSE_INVALID` for an unparseable stored value rather than
  falling through to `LICENSE_EXPIRED`. Note the migration-seeded rows use MySQL `UTC_TIMESTAMP()`
  format (`'2028-09-05 10:20:30'`), which Node parses as *local* time — new rows written by the app
  are ISO/UTC, so the two formats coexist in `licenses.expires_at`.
- **Stock only ever moves through `recordStockMovement()`** (`infrastructure/database/stock-movement.ts`) — it is the single writer that keeps `product_batches.quantity`, `stock_movements` and `inventory_balances` in step. Both batch-creating paths (`purchases.repository.ts` `confirm()`, `catalog.repository.ts` batch create) deliberately `INSERT ... quantity 0` and then apply the opening quantity through it. Never set `product_batches.quantity` directly. A build that skipped this left invoice `CP/26-27/179` CONFIRMED with 119 batches at quantity 0 and an empty `stock_movements` table — a pharmacy product in that state sells as `422 INSUFFICIENT_STOCK` (FEFO sees no batch with `quantity > 0`) even though the invoice looks confirmed. Repair with `npm run reset:invoice` then re-confirm.
- **Idempotency: a failed sale/return/void leaves no row.** The `PROCESSING` row in `idempotency_records` is `INSERT`ed inside the same transaction as the sale, so any error rolls it back too. `status = 'FAILED'` is therefore never written and retrying the same `clientTransactionId` after a failure is allowed by design (insufficient stock → restock → retry). The `CONFLICT` "unexpected state" branch in `sales.repository.ts` is defensive, for legacy rows only. Do **not** add a FAILED-marking catch or write it on a separate connection — that makes the branch reachable and permanently blocks legitimate retries. See `docs/DATABASE.md` §14.
- **Sales screen:** `GET /v1/sales` (`sales.view`) + `SalesPage.tsx` — paginated bill list with
  search (invoice no / patient name), date range, status filter, and per-row Print / PDF reusing
  the receipt endpoints. The sidebar gate moved from `reports.view` to `sales.view` so it matches
  the API (a seeded `CASHIER` has `sales.view` but not `reports.view` and was locked out of their
  own bills). There is still **no** `GET /v1/sales/:id` JSON route, so the screen cannot show line
  items, and returns/void remain API-only with no UI. `CANCELLED` is displayed as "Returned" — it
  is set only by a full return. See `docs/screens/sales.md`.
- **Receipts:** three renderers off one shared `loadInvoiceView()` in `sales.routes.ts` — A4 PDF (`GET /v1/sales/:id/invoice.pdf`, pdfmake, `?download=1` forces `attachment`), the **A4 HTML twin** (`GET /v1/sales/:id/invoice.html`, `infrastructure/receipt/invoice-html.ts`) and the 80mm roll slip (`GET /v1/sales/:id/receipt.html`, `infrastructure/receipt/receipt-html.ts`). The POS/Sales **Print** button prints the *A4 HTML*, not the roll slip: it fetches the HTML (Bearer auth means an iframe `src` can't work) and injects it as `srcdoc` into a hidden off-screen iframe sized 794×1123 (A4 at 96dpi), then calls `print()` from the parent — see `apps/web/src/lib/print.ts`. Nothing in the UI points at `receipt.html` any more; it is kept for roll printers. Neither HTML document self-prints. No USB/ESC-POS path exists.
- **Printed A4 layout follows the reference pharmacy bill** (`Safari.pdf` sample): identity block stacked left — shop name, `Store Address : <address> CONTACT NO:-<phone>`, `Drug License Number : <dl>, GST : <gst>`, document title — then a hairline, then the meta grid. **Bill No. / Order Date live in the meta grid, not the header**, and always print; `showPatientBlock: false` drops only the patient rows and keeps a `Total Amount` row. Grid labels are the reference bill's (`Patient Contact Number`, `Patient Age`, `Prescribed By`, `Order Date`). The three identity lines come from `buildHeaderLines()` in `header-config.ts` — change wording there, once, or the PDF and the printed page drift. `DEFAULT_RECEIPT_HEADER.alignment` is `'left'` (stored shop configs still win).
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
- **Route source of truth:** `apps/local-server/src/routes/*.routes.ts` — always check these before trusting `docs/API.md` on a fast-moving endpoint, and update the doc if you change a route.
