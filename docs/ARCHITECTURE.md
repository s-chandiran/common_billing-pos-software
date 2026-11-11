# Architecture

**Status:** v1.0 locked · MVP implemented, several modules planned (see status tables below)

## Vision

Offline-first **Generic Retail POS** platform with **Pharmacy** as the first vertical. One codebase supports future verticals (Grocery, Fashion, Electronics, Restaurant) via `domain-core` + vertical extension packages (e.g. `domain-pharmacy`).

## System diagram

```
┌─────────────────────────────────────────────────────────────┐
│  apps/web              React POS UI (browser)                 │
│  (login, barcode, cart, checkout)                              │
└───────────────────────────┬─────────────────────────────────┘
                            │ HTTP (127.0.0.1:3000)
┌───────────────────────────▼─────────────────────────────────┐
│  apps/local-server     Fastify HTTP + SQLite adapters         │
│  routes · middleware · repositories · migrations               │
└───────────────────────────┬─────────────────────────────────┘
                            │
        ┌───────────────────┼───────────────────┐
        ▼                   ▼                   ▼
┌───────────────┐  ┌────────────────┐  ┌──────────────────┐
│ domain-core   │  │ domain-pharmacy │  │ shared-*         │
│ auth,catalog, │  │ FEFO, expiry    │  │ types,validation │
│ inventory,    │  │                 │  │ utils (money)    │
│ sales,reports │  │                 │  │                  │
└───────────────┘  └────────────────┘  └──────────────────┘
                            │
                            ▼
                   ┌─────────────────┐
                   │ SQLite (WAL)    │
                   │ node:sqlite     │
                   └─────────────────┘
```

## Layer rules (dependency direction)

| Layer | May import | Must NOT import |
|-------|------------|-----------------|
| `domain-core` | `shared-*` | Fastify, SQLite, React |
| `domain-pharmacy` | `domain-core`, `shared-*` | Fastify, SQLite |
| `local-server` | all packages | — |
| `web` | `shared-utils` (display only) | domain packages directly |

Mandatory chain: `React → HTTP API → Controller → Domain Service → Repository Interface → MySQL`. The web UI must never talk to the database directly, and domain packages must never import Fastify/MySQL/React.

## Four locked rules (non-negotiable)

1. **Money** — integer paise only (`₹125.50` → `12550`). Never `float` in storage or arithmetic.
2. **Inventory** — `stock_movements` is source of truth; `inventory_balances` is a projection.
3. **Sales** — one HTTP request → one `BEGIN IMMEDIATE` transaction → all or nothing.
4. **Idempotency** — same `clientTransactionId` + same request body → return cached result.

## Monorepo layout

```
retail-pos/
├── apps/
│   ├── web/              # React POS UI (browser)
│   └── local-server/     # Fastify API + MySQL
├── packages/
│   ├── domain-core/
│   ├── domain-pharmacy/
│   ├── shared-types/
│   ├── shared-validation/
│   └── shared-utils/
├── docs/
├── tasks/
├── .claude/
└── pnpm-workspace.yaml
```

- `apps/web` — React POS UI in the browser
- `apps/local-server` — Fastify HTTP API + MySQL adapters
- `packages/domain-core` — generic retail business logic (no Fastify/Drizzle)
- `packages/domain-pharmacy` — pharmacy extension (FEFO, expiry, MRP, drug schedule)
- `packages/shared-*` — types, validation (Zod), utils (money, formatting)

## Domain packages

### `domain-core` (generic retail)

| Module | Responsibility |
|--------|----------------|
| `auth/` | Login, sessions, `hasPermission` |
| `catalog/` | Categories, products, batches (ports) |
| `inventory/` | Opening stock, adjustments |
| `sales/` | `buildSaleCommit`, idempotency orchestration |
| `reports/` | Sales & inventory report types |

**Rule:** No Fastify, no SQLite imports.

### `domain-pharmacy` (vertical extension)

| Module | Responsibility |
|--------|----------------|
| `fefo/` | `allocateFefo()` — batch allocation |
| `expiry/` | `validateBatchExpiryDate()` |

Injected into `local-server` and `SalesService` at wiring time.

## Repository pattern

Each bounded context has a port interface in `domain-core` and a `Sqlite*Repository` implementation in `apps/local-server`:

```
CatalogService → CatalogRepository → SqliteCatalogRepository
InventoryService → InventoryRepository → SqliteInventoryRepository
SalesService → SalesRepository → SqliteSalesRepository
ReportsService → ReportsRepository → SqliteReportsRepository
```

Repositories perform persistence only (SELECT/INSERT/UPDATE/DELETE). They must never decide FEFO, tax, discount, idempotency outcome, permission, or expiry business rules — that belongs to domain services.

## Implementation status (MVP)

| Area | Status |
|------|--------|
| Auth + RBAC + sessions | Done |
| Catalog + pharmacy batches + GST fields | Done |
| Inventory ledger | Done |
| Sales + FEFO + invoices + GST invoice PDF | Done |
| Reports + backup/verify | Done |
| Web POS UI | Done |
| Returns / void | Planned |
| Audit log table (writes) | Planned — table exists, no writers |
| Multi-counter LAN | Planned |
| Receipt printing (thermal) | Planned |

---

# Audit Logging

**Status:** Live for login, sale creation, purchase-invoice confirm, and stock movement.
`audit_logs` (migration `008`) is written via one shared helper,
`writeAuditLog()` (`apps/local-server/src/infrastructure/database/audit-log.ts`), and read via
`GET /v1/admin/tenants/:tenantId/activity` (vendor-admin only, `tenant.manage`) — see
`docs/DATABASE.md` § `audit_logs` for the exact write points and `docs/screens/admin-tenant-detail.md`
for the Activity tab that displays it.

## Current state

Immutable audit trail exists today for **inventory** via `stock_movements` (unchanged):

- Who (`created_by`)
- When (`created_at`)
- What changed (`quantity_change`, `movement_type`)
- Why (`reference_type`, `reference_id`, `notes`)

Sales are auditable via `sales` + `sale_items` + `payments` joined to `users`.

`audit_logs` now separately captures **events**, not just row-level ledgers — login, sale creation,
purchase-invoice confirm, and every stock movement (via `recordStockMovement()`, the single choke
point for stock writes, so purchase confirm/sale/manual-adjustment are all covered by one
instrumentation point).

## `audit_logs` table

```sql
audit_logs (
  id, shop_id, user_id,
  action, entity_type, entity_id,
  metadata_json,
  created_at
)
```

Append-only — no UPDATE/DELETE API. Never store password, refresh token, full card number, or CVV in `metadata_json`.

## Events captured today

| Action | `action` value | `entity_type` | Written from |
|--------|--------|--------|--------|
| Login success | `LOGIN_SUCCESS` | `session` | `auth.routes.ts` (`/v1/auth/login`) |
| Sale created | `SALE_CREATED` | `sale` | `sales.repository.ts` (`createSaleAtomic`) |
| Purchase invoice confirmed | `PURCHASE_INVOICE_CONFIRMED` | `purchase_invoice` | `purchases.repository.ts` (`confirm`) |
| Stock movement (purchase/sale/adjustment) | `STOCK_ADJUSTED` | `stock_movement` | `stock-movement.ts` (`recordStockMovement`) |

## Events still planned for capture

| Action | Priority |
|--------|----------|
| Logout / failed login | Medium |
| Sale voided / returned | High |
| Price override at POS | High |
| Product create/update | Medium |
| Backup create/restore | High |
| Settings change | Medium |
| License renew/revoke, tenant-user create (vendor-admin's own actions) | Medium |

## Implementation notes (planned)

- Append-only — no UPDATE/DELETE on audit rows
- Fastify `onResponse` hook for API-level logging (supplement, not replace domain events)
- Local SQLite — retain indefinitely unless pruned by admin policy; export to CSV for external compliance archive

---

# Multi-Counter LAN

**Status:** Planned — schema partially ready

## Current state (single counter)

- One `local-server` instance per machine
- Seed terminal: `counter-1`
- Sales record `terminal_id` (currently hardcoded to `counter-1` in the sales route — see `apps/local-server/src/routes/sales.routes.ts`)
- All clients hit `127.0.0.1:3000`

## Target architecture

```
┌─────────────┐     LAN      ┌─────────────────────┐
│ Counter 1   │─────────────►│                     │
│ Electron UI │              │  local-server       │
├─────────────┤              │  (single SQLite DB) │
│ Counter 2   │─────────────►│  0.0.0.0:3000       │
│ Electron UI │              │                     │
└─────────────┘              └─────────────────────┘
```

## Requirements

| Requirement | Notes |
|-------------|-------|
| Single SQLite writer | One server process; multiple readers via HTTP |
| `BEGIN IMMEDIATE` on sales | Already implemented — critical for concurrent counters |
| Terminal registration | API to register `terminals` per shop — not yet implemented |
| JWT includes `terminalId` | Pass from login, store on sale — not yet implemented |
| Network bind | `HOST=0.0.0.0` with firewall rules |
| Discovery | mDNS or static IP config in desktop app — TBD — needs confirmation |

## SQLite concurrency limits

- WAL mode supports multiple readers + one writer
- Expect `busy_timeout=5000` retries under load
- Do not mount DB on network share (SMB) — server must be local to the DB file

## Desktop changes needed

- Settings screen: API host URL (not hardcoded `127.0.0.1`)
- Terminal ID selection at login
- Offline detection / retry UX

## FEFO re-check

FEFO already re-validates inside the sale transaction — required when two counters sell from the same batch simultaneously.

---

# Observability

## Health endpoints

| Path | Auth | Purpose |
|------|------|---------|
| `GET /health` | Public | Liveness |
| `GET /v1/health` | Public | Versioned health |

Health response:

```json
{
  "status": "healthy",
  "database": { "readable": true, "writable": true },
  "timestamp": "ISO-8601"
}
```

## Request logging

Pino structured logging with `requestId`, `method`, `url`, `statusCode`, `durationMs`, logged on the `onResponse` hook. Development uses `pino-pretty`.

| Env | Default |
|-----|---------|
| `LOG_LEVEL` | `info` |

## Metrics (planned, not implemented)

| Metric | Tool |
|--------|------|
| Request latency p95 | Prometheus / local dashboard |
| Sale count per hour | SQL report |
| Failed logins | Audit log |
| SQLite busy retries | Custom counter |

## Desktop observability

- Electron main logs server spawn failures to console
- Renderer shows user-facing error messages only

## Debugging tips

```bash
LOG_LEVEL=debug npx pnpm@9.15.0 dev

sqlite3 ./data/pos.db ".tables"
sqlite3 ./data/pos.db "SELECT * FROM sales ORDER BY created_at DESC LIMIT 5;"
```

Use `requestId` from error responses when reporting bugs — it matches server log lines.

---

# Backup & Recovery

## API

| Method | Path | Permission |
|--------|------|------------|
| GET | `/v1/backups` | `backups.create` |
| POST | `/v1/backups` | `backups.create` |
| POST | `/v1/backups/:id/verify` | `backups.create` |

**Not implemented:** `POST /v1/backups/:id/restore` (`backups.restore` permission is seeded and reserved for this).

## Create backup flow

1. `PRAGMA wal_checkpoint(TRUNCATE)` — flush WAL to main DB file
2. Copy SQLite file to `BACKUP_DIR`
3. Compute SHA-256 checksum
4. Insert metadata row in `backups` table

Filename pattern: `pos-backup-{ISO-timestamp}-{shopId}.db`

| Env | Default |
|-----|---------|
| `BACKUP_DIR` | `{dirname(DATABASE_PATH)}/backups` |

## Verify flow

1. Recompute SHA-256 of file on disk
2. Compare to stored `checksum_sha256`
3. Open file read-only with `DatabaseSync`
4. Run `SELECT COUNT(*) FROM sales` sanity probe
5. Update `verified_at` timestamp

Returns:

```json
{
  "valid": true,
  "checksumMatches": true,
  "databaseReadable": true,
  "saleCount": 42,
  "verifiedAt": "ISO-8601"
}
```

`PRAGMA integrity_check` as part of verification is not yet fully implemented — TBD — needs confirmation on exact status vs. the contract in `DATABASE.md`.

## Recovery procedure (manual, until restore API exists)

1. Stop `local-server` / Electron app
2. Copy verified backup file over `DATABASE_PATH`
3. Restart application
4. Run `GET /health` and spot-check reports

## Desktop backups

Electron uses a separate `userData/pos.db`. Back up that path, or use the API backup endpoint while the server is running.

## Recommended schedule

| Frequency | Method |
|-----------|--------|
| End of day | `POST /v1/backups` + verify |
| Before upgrades | Manual copy + verify |
| Weekly | Off-machine copy (USB / cloud) |

## What backup does NOT include

- Application binaries
- `.env` secrets (back up separately)
- Log files

---

# Printing & Hardware

**Status:** Planned — not implemented

## Target hardware (pharmacy POS)

| Device | Interface | Priority |
|--------|-----------|----------|
| Thermal receipt printer | ESC/POS USB / network | High |
| Barcode scanner | USB HID (keyboard wedge) | Works today |
| Cash drawer | Via printer kick pulse | Medium |
| Label printer | ZPL / EPL | Low |

## Barcode scanner (current, working)

USB keyboard-wedge scanners work without drivers — they type into the barcode input and send Enter. Implemented in the `apps/web` POS screen.

## Receipt printing (planned)

### Architecture options

| Option | Pros | Cons |
|--------|------|------|
| Electron main → `node-escpos` | Direct USB | Native deps on Windows |
| Silent print via Chromium | Simple | Limited ESC/POS control |
| Print to PDF → OS print | No special drivers | Slower, less control |

**Recommendation:** ESC/POS via Electron main process with preload bridge `window.pos.printReceipt(saleId)`.

Note: three receipt renderers are implemented server-side (see `API.md`) — a GST-compliant A4 invoice PDF (`GET /v1/sales/:id/invoice.pdf`, pdfmake), the same A4 invoice as HTML (`GET /v1/sales/:id/invoice.html`) that the POS prints through the browser's print dialog via a hidden same-origin iframe, and an 80mm thermal-roll HTML receipt (`GET /v1/sales/:id/receipt.html`) kept for roll printers. Direct raw ESC/POS printing to a USB thermal printer remains a separate, still-planned path — nothing in the app talks to a printer device.

## Cash drawer

- Pulse command after CASH sale completion
- Configurable per terminal — TBD — needs confirmation (no `terminals` table extension exists yet for printer/drawer config)

## Implementation checklist

- [ ] Receipt template in `apps/desktop`
- [ ] Printer config in settings (`printer_name`, `paper_width`)
- [ ] Test with Epson TM-T82 or similar

---

# Deployment (Windows)

## Deployment model

Standalone Windows pharmacy counter:

```
C:\RetailPOS\
├── retail-pos.exe          # Electron packaged app (future)
├── resources\
│   └── local-server\       # Bundled Node server
└── data\
    ├── pos.db
    └── backups\
```

Database location per the DATABASE.md contract: `C:\ProgramData\RetailPOS\database\pos.db` (never inside the Electron installation directory or `Program Files`).

## Current dev deployment

### API only

```bash
npx pnpm@9.15.0 build
cd apps/local-server
set JWT_SECRET=your-production-secret-min-16-chars
set DATABASE_PATH=C:\RetailPOS\data\pos.db
node dist/server.js
```

### Web (development)

```bash
npx pnpm@9.15.0 dev:web
```

POS UI at http://localhost:5173 (Vite proxies `/api` to the API). Docker: http://localhost:3080.

## Packaging (Docker)

```bash
cp .env.example .env     # then fill in every value — compose fails on a missing one
docker compose up --build -d
```

The compose stack is MySQL + Fastify API + nginx serving `apps/web`, plus Adminer.
Adminer starts with `docker compose up` and is published on loopback only, at
`http://127.0.0.1:8088` (host `8088` → container `8080`). The previous host port
`8081` is left unused because Windows often cannot bind it.

MySQL is likewise published as `127.0.0.1:3311:3306`. Bound to every interface it let
anyone on the LAN read every pharmacy's rows directly, with none of the API's `shop_id`
scoping in the way. For remote DB access use an SSH tunnel instead of widening the binding.

## Environment per deployment

The root `.env` next to `docker-compose.yml` is what Compose substitutes from; it is
gitignored (see `.env.example`). `apps/local-server/.env` is a separate file, used by
`npm run dev` only.

| Variable | Production value | Missing / default behaviour |
|----------|------------------|------------------------------|
| `NODE_ENV` | `production` | Defaults to `development` → permissive CORS. Compose sets it. |
| `JWT_SECRET` | Strong random secret (32+ bytes) | Startup fails if absent, <16 chars, or equal to the shipped dev default |
| `DB_PASSWORD` / `MYSQL_ROOT_PASSWORD` | Per-deployment secrets | Compose fails with a named error — no `change-me` fallback |
| `SEED_ADMIN_PASSWORD` | Per-deployment secret | **Startup fails** in production if absent or equal to `admin123` |
| `SEED_VENDOR_ADMIN_PASSWORD` | Per-deployment secret | **Startup fails** in production if absent or equal to `vendor123` |
| `BACKUP_DIR` | `/app/apps/local-server/data/backups` | Defaults to `./data/backups` |
| `PURCHASE_INVOICE_DIR` / `SHOP_LOGO_DIR` | Docker volumes (see compose) | Default to `./data/*`, which a container rebuild discards |
| `HOST` | `127.0.0.1` (single machine) or `0.0.0.0` (LAN server) | Defaults to `0.0.0.0` — LAN-reachable |
| `LOG_LEVEL` | `info` | Defaults to `info` |

### Vendor portal second factor — go-live and recovery

The vendor portal (`/admin.html`, `/v1/admin/*`) needs the password **and** a 6-digit code emailed to the account's `users.email` (migration `068`; flow in `docs/API.md` § Auth). Before relying on it:

1. **Set an email on every vendor account** (the seeded `vendor-admin` has none, and an account without one cannot sign in): `npm run set:vendor-email -- <username> <email>` (dry run), then `--apply` after confirming the mailbox owner. No API or UI edits a vendor user's email, on purpose.
2. **Mail must actually deliver:** `NOTIFY_MODE=live`, the email channel enabled + live in the vendor portal's Notifications page, SMTP saved. A closed gate or SMTP failure means **no code and no login** (production never logs the code).
3. **Emergency recovery** if mail is down and nobody can sign in: set `ADMIN_OTP_DISABLED=true` **and** `ADMIN_OTP_DISABLED_REASON=<why>` in the API environment and redeploy (boot refuses the flag without a reason). While it is set every boot logs a `CRITICAL` line and every vendor login writes an `ADMIN_MFA_BYPASSED` audit row. Fix mail, then **remove both variables and redeploy**. It is not exposed in any UI.
4. **Go-live checklist:** `ADMIN_OTP_DISABLED` is unset in production; `vendor123` has been rotated (separate, mandatory — this factor does not replace it).
5. **Revoke existing vendor sessions when this ships.** Sessions and refresh tokens issued before the factor existed stay valid for up to 7 days and `refresh()` has no MFA check, so a refresh token stolen earlier would keep working. Run once at deploy: `UPDATE sessions SET revoked_at = <now ISO> WHERE revoked_at IS NULL AND user_id IN (SELECT u.id FROM users u JOIN shops s ON s.id = u.shop_id JOIN tenants t ON t.id = s.tenant_id WHERE t.is_system_tenant = 1)`.
6. Dev code logging needs the explicit opt-in `ADMIN_OTP_LOG_CODES=true` (and is ignored when `NODE_ENV=production`). Never set it on a deployed host: with mail down it would write the plaintext code to the log.
7. Known limit: someone holding only the vendor password can exhaust the 5-codes-per-hour send cap and keep the real administrator from receiving a code (and mail them codes). This is the accepted cost of the guess brake; alert on `ADMIN_OTP_SENT` volume. The per-IP rate limits and `LoginFailureLimiter` are per process; the per-user code limits are database-backed and hold across instances.

### Seeded accounts: fresh vs. existing deployment

The seed creates two built-in accounts — `admin` (the default pharmacy's SUPER_ADMIN) and
`vendor-admin` (the platform operator, which administers **every** tenant). It runs on every
boot, but it only ever **inserts a missing account**; it never rotates an existing one. That
asymmetry is the whole point of the procedure below.

```
Fresh production deployment:
  required secrets must be supplied before startup.

Existing deployment:
  changing seed environment variables does not rotate existing accounts.
  Existing admin/vendor-admin credentials must therefore be audited and
  reset/removed separately before considering the deployment hardened.
```

Concretely, for a database that has run before:

1. Set `SEED_ADMIN_PASSWORD` and `SEED_VENDOR_ADMIN_PASSWORD` in the root `.env` — the API
   refuses to start in production without them.
2. Check whether `vendor-admin` / `admin` already exist. If an earlier boot created them,
   they still carry `vendor123` / `admin123`, and the new env vars do not touch them.
3. Reset or disable those rows explicitly (change the password, or
   `UPDATE users SET is_active = 0` for an account nobody uses).
4. Only then is the deployment hardened.

## Windows service (optional)

For a headless API server on a back-office PC: use `nssm` or a Windows Service to run `node dist/server.js`. Counter PCs connect via LAN (see the Multi-Counter LAN section above).

## Node version

Ship embedded Node with Electron OR require a compatible Node version installed. The server uses `node:sqlite` — see `.claude/CLAUDE.md` for the verified minimum Node version. **Recommendation:** embed via Electron so cashiers never need a separate Node install.

## Upgrade procedure

1. `POST /v1/backups` + verify
2. Stop application
3. Replace binaries
4. Start application (migrations run automatically on boot)
5. Smoke test: login → sale → report
