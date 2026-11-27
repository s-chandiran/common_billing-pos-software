# Database

**Version:** 1.0 · **Status:** Locked contract for MVP, with tracked deltas against the as-built schema
**Database:** SQLite 3 · **ORM:** Drizzle ORM (schema definitions/types) + `node:sqlite` runtime (raw SQL via `DatabaseSync`)
**Mode:** Standalone Windows, offline-first · **Future modes:** LAN, cloud sync
**Database file (production):** `C:\ProgramData\RetailPOS\database\pos.db`

> **Note on source reconciliation:** the original docs set had two overlapping "02" files (`02_DATABASE_FOUNDATION.md`, the locked schema contract, and `02_DOMAIN_AND_DATABASE.md`, an as-built summary). This document merges both: the **Contract** sections define the target schema/rules; the **As-Built Status** sections record what is actually implemented, verified against migration files `001`–`012` in `apps/local-server/src/infrastructure/database/migrations/`.

## 1. Purpose

The database supports: generic retail/POS billing, pharmacy-specific functionality, offline-first operation, ACID sales transactions, inventory movement auditing, FEFO batch allocation, idempotent sales, multi-terminal readiness, and future LAN/cloud-sync deployment. Database design must not be coupled to Electron.

## 2. Core principles (non-negotiable)

1. **SQLite is the Phase 1 database** — standalone, offline-first, single-machine, low-concurrency, Windows-only. Future PostgreSQL/MySQL support must not require rewriting business services.
2. **Business logic does not live in SQL.** SQL layer: persistence, constraints, indexes, transactions, foreign keys. Business services: tax, discounts, FEFO, expiry validation, permission decisions, invoice generation, idempotency decisions.
3. **Money uses integer paise.** Never `REAL`/`FLOAT`/`DOUBLE`/`DECIMAL` for money. `₹125.50 → 12550`.
4. **Inventory is movement-led.** `stock_movements` is the authoritative history; `inventory_balances` is a projection for fast reads. Never modify inventory directly without recording a movement.
5. **Completed sales are immutable.** No `PUT`/`DELETE` on completed sales. Corrections happen through future modules (`SALE_RETURN`, `VOID`, `ADJUSTMENT`, `REFUND`) that create new records/movements.
6. **Foreign keys are always enabled.** Every connection executes `PRAGMA foreign_keys = ON;`.
7. **WAL mode is mandatory.** `PRAGMA journal_mode = WAL;`.
8. **Transactions are mandatory for inventory writes.** Sales specifically use `BEGIN IMMEDIATE` to acquire the write lock before business-critical reads.

### Database is the final authority

Application validation (React → Zod → Fastify → service) is useful, but **database constraints are the final safety boundary**. Every critical invariant must be protected at the lowest practical layer: `NOT NULL`, `UNIQUE`, `FOREIGN KEY`, `CHECK`, `PRIMARY KEY` at the DB layer; FEFO, expiry, permission, tax, discount, sale state, payment matching, idempotency behavior at the service layer.

### Connection configuration (every connection)

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = NORMAL;   -- FULL may be used where stronger durability is required
```

Applied in `apps/local-server/src/infrastructure/database/connection.ts`.

## 3. Database location

Never store the production database inside the Electron installation directory, `Program Files`, or the project directory.

```
C:\ProgramData\RetailPOS\
├── database\pos.db
├── backups\
├── logs\
├── exports\
└── uploads\
```

## 4. Database ownership

The local-server application owns all database access. Only path: `React → Electron → Fastify → Domain Services → Repositories → SQLite`. React and Electron must never open a SQLite connection or run business SQL directly.

## 5. Entity relationship overview (as-built)

```
shops ──┬── terminals
        ├── users ── sessions
        ├── roles ── role_permissions ── permissions
        ├── categories ── products ──┬── product_barcodes
        │                            ├── medicine_details
        │                            └── product_batches
        ├── purchase_invoices ── purchase_invoice_items
        ├── inventory_balances (per product, per shop)
        ├── stock_movements (immutable ledger)
        ├── sales ──┬── sale_items
        │           └── payments
        ├── customers
        ├── audit_logs (login, sale, purchase-invoice-confirm, stock-movement events)
        ├── invoice_sequences
        ├── idempotency_records
        └── backups (metadata)
```

## 6. Schema — Tenancy

### `shops`

```sql
CREATE TABLE shops (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    business_type TEXT NOT NULL DEFAULT 'PHARMACY',
    tax_config_json TEXT NOT NULL DEFAULT '{}',
    invoice_prefix TEXT NOT NULL DEFAULT 'INV',
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    -- added by 012_gst_invoice_fields.sql:
    gst_number TEXT,
    drug_license_number TEXT,
    address TEXT,
    phone TEXT,
    -- added by 017_shop_logo.sql:
    logo_path TEXT,
    -- added by 024_shop_receipt_header.sql:
    receipt_header_json TEXT NULL
);
```

`receipt_header_json` is the per-shop **print header configuration** (extra header lines,
per-line show/hide switches, alignment, document title, footer note) read by both receipt
renderers. It is presentation-only: nothing queries or joins on it, which is why it is one JSON
document rather than a column per field. `NULL`, or JSON that fails to parse, falls back to the
defaults in `infrastructure/receipt/header-config.ts` — no backfill was needed, and a corrupt
value can never make a bill unprintable. The identity values it decorates (`name`, `address`,
`phone`, `gst_number`, `drug_license_number`, `logo_path`) stay as their own columns.

`business_type` examples: `PHARMACY`, `RETAIL`, `GROCERY`, `FASHION`, `ELECTRONICS`. Business-specific behavior must not be hardcoded into the database layer.

### `terminals`

```sql
CREATE TABLE terminals (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL,
    name TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE RESTRICT
);
```

Phase 1 seed: shop `default`, terminal `counter-1`.

### `tenants` / `licenses` / `license_plans` (migrations `019`, `026`)

```sql
-- 019_tenants_and_licenses.sql
CREATE TABLE tenants (
    id VARCHAR(36) PRIMARY KEY,
    tenant_code VARCHAR(64) NOT NULL UNIQUE,
    display_name VARCHAR(255) NOT NULL,
    contact_name VARCHAR(255),
    contact_phone VARCHAR(32),
    contact_email VARCHAR(255),
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    is_system_tenant TINYINT(1) NOT NULL DEFAULT 0,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL
);

CREATE TABLE licenses (
    id VARCHAR(36) PRIMARY KEY,
    tenant_id VARCHAR(36) NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    license_key VARCHAR(64) NOT NULL UNIQUE,
    issued_at VARCHAR(32) NOT NULL,
    expires_at VARCHAR(32) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',   -- 'ACTIVE' | 'REVOKED'
    notes VARCHAR(255),
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL,
    -- added by 026_license_plans.sql:
    plan_code VARCHAR(20) NULL REFERENCES license_plans(code),
    price_paise BIGINT NULL,
    payment_note VARCHAR(100) NULL
);

-- 026_license_plans.sql
CREATE TABLE license_plans (
    code VARCHAR(20) PRIMARY KEY,          -- 'TRIAL' | 'MONTH_1' | 'MONTH_3' | 'MONTH_6' | 'YEAR_1'
    display_name VARCHAR(100) NOT NULL,
    duration_days INT NOT NULL,
    price_paise BIGINT NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at VARCHAR(32) NOT NULL,
    updated_at VARCHAR(32) NOT NULL
);
```

`licenses` is append-only: a renewal or a manual override always `INSERT`s a new row, never
`UPDATE`s a prior one, and the "current license" for a tenant is the most recently issued row
(`ORDER BY issued_at DESC, created_at DESC, id DESC LIMIT 1`) regardless of its `status` — see
`docs/BUSINESS_RULES.md` § Multi-tenancy and licensing for why (a revoked newest row must not
be masked by an older still-`ACTIVE` one).

`plan_code`/`price_paise` are `NULL` on a license issued through the manual raw-date override
path (`POST /v1/admin/tenants/:tenantId/license`) — that path predates the plan catalogue and
stays available for support use. They are populated whenever a license comes from
`createTenant()` (always `TRIAL`) or `renewLicense()` (one of the four paid plans);
`price_paise` is a **snapshot** of `license_plans.price_paise` at the moment of issue/renewal,
so a later price change to a plan never rewrites what a historical license actually charged.
`payment_note` is optional free-text bookkeeping for a manual UPI/cash reference — there is no
payment-status column or gateway integration anywhere in this schema.

## 7. Schema — Auth

### `users`

```sql
CREATE TABLE users (
    id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL,
    username TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(shop_id, username),
    FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE RESTRICT
);
```

Passwords are Argon2 hashes only — never plaintext.

### `roles`, `permissions`, `role_permissions`

```sql
CREATE TABLE roles (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT, created_at TEXT NOT NULL);
CREATE TABLE permissions (id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, description TEXT, created_at TEXT NOT NULL);
CREATE TABLE role_permissions (
    role_id TEXT NOT NULL, permission_id TEXT NOT NULL,
    PRIMARY KEY(role_id, permission_id),
    FOREIGN KEY(role_id) REFERENCES roles(id) ON DELETE RESTRICT,
    FOREIGN KEY(permission_id) REFERENCES permissions(id) ON DELETE RESTRICT
);
```

Seeded roles (as-built, `seed.ts`): `SUPER_ADMIN` (`*` → all permissions), `CASHIER` (`sales.create`, `sales.view`, `customers.create`, `customers.view`), `INVENTORY_MANAGER` (`products.create/update/view`, `inventory.adjust/view`, `purchases.create`).

Seeded permission codes: `sales.create`, `sales.view`, `customers.create`, `customers.view`, `products.create`, `products.update`, `products.view`, `inventory.adjust`, `inventory.view`, `purchases.create`, `reports.view`, `settings.view`, `settings.update`, `backups.create`, `backups.restore`.

### `sessions`

```sql
CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    terminal_id TEXT,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY(terminal_id) REFERENCES terminals(id) ON DELETE RESTRICT
);
```

JWT access tokens are not persisted; refresh tokens are stored only as their SHA-256 hash (`token_hash`).

## 8. Schema — Catalog & Pharmacy

### `categories`

```sql
CREATE TABLE categories (
    id TEXT PRIMARY KEY, shop_id TEXT NOT NULL, name TEXT NOT NULL,
    description TEXT, is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE(shop_id, name),
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE RESTRICT
);
```

### `products`

```sql
CREATE TABLE products (
    id TEXT PRIMARY KEY, shop_id TEXT NOT NULL, category_id TEXT,
    sku TEXT NOT NULL, name TEXT NOT NULL, description TEXT,
    selling_price_paise INTEGER NOT NULL,
    tax_rate_basis_points INTEGER NOT NULL DEFAULT 0,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    -- added by 012_gst_invoice_fields.sql:
    gst_rate_percent REAL NOT NULL DEFAULT 5 CHECK (gst_rate_percent >= 0),
    CHECK(selling_price_paise >= 0), CHECK(tax_rate_basis_points >= 0),
    UNIQUE(shop_id, sku),
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE RESTRICT,
    FOREIGN KEY(category_id) REFERENCES categories(id) ON DELETE RESTRICT
);
```

Tax rate as basis points (`18% = 1800`) avoids floating-point tax rates in the locked contract; the as-built GST implementation additionally uses `gst_rate_percent REAL` on `products` for the pharmacy GST slab (5/12/18%) — see §12. Reconciling `tax_rate_basis_points` (contract) vs `gst_rate_percent` (as-built) is **TBD — needs confirmation** on which is authoritative going forward.

**Strip/tablet pricing (migration `035`)**: `products` also has `units_per_pack INT NULL` (numeric
tablets-per-strip — distinct from the human-label `pack_size VARCHAR(64)` used elsewhere) and
`unit_selling_price_paise BIGINT NULL` (per-tablet price). `selling_price_paise` keeps meaning the
whole-strip/pack price. Both new columns are `NULL` by default; a product that never sets strip
pricing behaves exactly as before. See §20a and `docs/BUSINESS_RULES.md` § Strip/tablet pricing.

### `product_barcodes`

```sql
CREATE TABLE product_barcodes (
    id TEXT PRIMARY KEY, product_id TEXT NOT NULL,
    barcode TEXT NOT NULL UNIQUE, is_primary INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE RESTRICT
);
CREATE INDEX idx_product_barcodes_barcode ON product_barcodes(barcode);
```

Barcode is globally unique for Phase 1. Barcode input must be normalized (trim, validate allowed characters) identically for create/update/search/scan/import.

### `medicine_details`

```sql
CREATE TABLE medicine_details (
    product_id TEXT PRIMARY KEY,
    generic_name TEXT, manufacturer TEXT, composition TEXT,
    prescription_required INTEGER NOT NULL DEFAULT 0,
    -- added by 011_pharmacy_mrp_schedule.sql:
    drug_schedule TEXT NOT NULL DEFAULT 'NONE' CHECK (drug_schedule IN ('NONE', 'H', 'H1', 'X')),
    FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE RESTRICT
);
```

A product without `medicine_details` remains a normal retail product. `prescription_required` is stored but **not enforced** in the MVP billing flow — future work: block sale or require pharmacist override.

### `product_batches`

```sql
CREATE TABLE product_batches (
    id TEXT PRIMARY KEY, shop_id TEXT NOT NULL, product_id TEXT NOT NULL,
    batch_number TEXT NOT NULL, expiry_date TEXT NOT NULL,
    purchase_price_paise INTEGER NOT NULL, selling_price_paise INTEGER NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    -- added by 011_pharmacy_mrp_schedule.sql:
    mrp_paise INTEGER NOT NULL DEFAULT 0 CHECK (mrp_paise >= 0),
    CHECK(purchase_price_paise >= 0), CHECK(selling_price_paise >= 0), CHECK(quantity >= 0),
    UNIQUE(shop_id, product_id, batch_number),
    -- added by 041_batch_label_barcodes.sql (nullable; many NULLs allowed):
    label_barcode VARCHAR(32) NULL UNIQUE,
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE RESTRICT,
    FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE RESTRICT
);
CREATE INDEX idx_product_batches_product_expiry ON product_batches(shop_id, product_id, expiry_date);
```

Zod validation (`createBatchSchema`) enforces `sellingPricePaise <= mrpPaise`.

**Strip/tablet pricing (migration `035`)**: `product_batches` also has `units_per_pack INT NULL`
and `unit_selling_price_paise BIGINT NULL`, batch-level for the same reason `selling_price_paise`/
`mrp_paise` already vary per batch/invoice. Read paths only trust a batch's strip/tablet pricing
when it has the **complete coherent set** (`units_per_pack` + `selling_price_paise` +
`unit_selling_price_paise` all present) — never mixing a batch's price with the product's pack
size, or vice versa; otherwise callers fall back to the product-level set as a whole. See
`docs/BUSINESS_RULES.md` § Strip/tablet pricing for the full resolution and server-validation rule.

**Exact inventory valuation (migration `054`)**: `product_batches` also has
`original_amount_paise BIGINT NULL` and `original_base_quantity INT NULL` — the exact purchase-line
amount and base-unit quantity this batch was created from, written only on the brand-new-batch
INSERT path in `purchases.repository.ts confirm()` (left `NULL` when an existing batch is topped
up, since it then no longer corresponds to one purchase line). `getInventoryReport()`
(`reports.repository.ts`) uses `original_amount_paise` directly, with no rounding at all, whenever
`quantity === original_base_quantity` (nothing sold from the batch yet); otherwise it falls back to
`quantity × purchase_price_paise`, which can drift a few paise from the invoice total since
`purchase_price_paise` is itself a rounded per-base-unit figure. See the "Dashboard
`inventoryValuePaise`" gotcha in `.claude/CLAUDE.md` for the full rounding-amplification bug this
fixes.

## 9. Schema — Inventory

### `inventory_balances` (projection)

```sql
CREATE TABLE inventory_balances (
    shop_id TEXT NOT NULL, product_id TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
    PRIMARY KEY(shop_id, product_id),
    CHECK(quantity >= 0),
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE RESTRICT,
    FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE RESTRICT
);
```

Not the historical ledger — `stock_movements` is.

### `stock_movements` (immutable ledger)

```sql
CREATE TABLE stock_movements (
    id TEXT PRIMARY KEY, shop_id TEXT NOT NULL, product_id TEXT NOT NULL, batch_id TEXT,
    movement_type TEXT NOT NULL,
    quantity_before INTEGER NOT NULL, quantity_change INTEGER NOT NULL, quantity_after INTEGER NOT NULL,
    reference_type TEXT, reference_id TEXT, user_id TEXT,
    created_at TEXT NOT NULL,
    CHECK(quantity_before >= 0), CHECK(quantity_after >= 0),
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE RESTRICT,
    FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE RESTRICT,
    FOREIGN KEY(batch_id) REFERENCES product_batches(id) ON DELETE RESTRICT,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT
);
CREATE INDEX idx_stock_movements_product ON stock_movements(shop_id, product_id, created_at);
CREATE INDEX idx_stock_movements_batch ON stock_movements(batch_id, created_at);
```

Full `movement_type` enum (defined in `shared-types`): `OPENING_STOCK`, `PURCHASE`, `SALE`, `SALE_RETURN`, `PURCHASE_RETURN`, `ADJUSTMENT_IN`, `ADJUSTMENT_OUT`, `DAMAGE`, `EXPIRED`, `TRANSFER_IN`, `TRANSFER_OUT`. Wired into APIs: `OPENING_STOCK`, `ADJUSTMENT_IN`, `ADJUSTMENT_OUT`, `SALE`, and `SALE_RETURN` (used by both `POST /v1/sales/:id/returns` and `POST /v1/sales/:id/void` — void has no dedicated movement type, so it reuses `SALE_RETURN` with `reference_type = 'SALE_VOID'` to stay distinguishable; migration `018`). The rest are reserved for future modules.

Every stock change MUST create a movement — `recordStockMovementSync()` in `apps/local-server/src/infrastructure/database/stock-movement.ts` always inserts a movement before updating the projection, within the same transaction. Completed movement rows are never updated/deleted; mistakes are corrected with a new offsetting movement.

## 10. Schema — Sales

### `sales`

```sql
CREATE TABLE sales (
    id TEXT PRIMARY KEY, shop_id TEXT NOT NULL, terminal_id TEXT NOT NULL, user_id TEXT NOT NULL,
    invoice_number TEXT NOT NULL, client_transaction_id TEXT NOT NULL UNIQUE,
    customer_id TEXT,
    subtotal_paise INTEGER NOT NULL, tax_paise INTEGER NOT NULL DEFAULT 0,
    discount_paise INTEGER NOT NULL DEFAULT 0, total_paise INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'COMPLETED',
    notes TEXT, created_at TEXT NOT NULL,
    -- added by 012_gst_invoice_fields.sql:
    doctor_name TEXT, patient_name TEXT, patient_age INTEGER,
    patient_address TEXT, patient_phone TEXT,
    mrp_total_paise INTEGER NOT NULL DEFAULT 0 CHECK (mrp_total_paise >= 0),
    CHECK(subtotal_paise >= 0), CHECK(tax_paise >= 0), CHECK(discount_paise >= 0), CHECK(total_paise >= 0),
    UNIQUE(shop_id, invoice_number),
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE RESTRICT,
    FOREIGN KEY(terminal_id) REFERENCES terminals(id) ON DELETE RESTRICT,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT,
    FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE RESTRICT
);
CREATE INDEX idx_sales_created ON sales(shop_id, created_at);
-- 033_sales_customer_index.sql (no earlier migration indexed customer_id):
CREATE INDEX idx_sales_shop_customer ON sales(shop_id, customer_id, created_at);
```

`doctor_name`/`patient_*` are per-bill fields (walk-in patients don't require a `customers` record); `mrp_total_paise` drives the "Total MRP / savings" block on the GST invoice PDF.

### `sale_items`

```sql
CREATE TABLE sale_items (
    id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, product_id TEXT NOT NULL,
    quantity INTEGER NOT NULL, unit_price_paise INTEGER NOT NULL,
    discount_paise INTEGER NOT NULL DEFAULT 0, tax_paise INTEGER NOT NULL DEFAULT 0,
    line_total_paise INTEGER NOT NULL,
    -- added by 012_gst_invoice_fields.sql:
    batch_number TEXT, expiry_date TEXT,
    mrp_paise INTEGER NOT NULL DEFAULT 0 CHECK (mrp_paise >= 0),
    cgst_rate_percent REAL NOT NULL DEFAULT 0 CHECK (cgst_rate_percent >= 0),
    cgst_paise INTEGER NOT NULL DEFAULT 0 CHECK (cgst_paise >= 0),
    sgst_rate_percent REAL NOT NULL DEFAULT 0 CHECK (sgst_rate_percent >= 0),
    sgst_paise INTEGER NOT NULL DEFAULT 0 CHECK (sgst_paise >= 0),
    CHECK(quantity > 0), CHECK(unit_price_paise >= 0), CHECK(discount_paise >= 0),
    CHECK(tax_paise >= 0), CHECK(line_total_paise >= 0),
    FOREIGN KEY(sale_id) REFERENCES sales(id) ON DELETE RESTRICT,
    FOREIGN KEY(product_id) REFERENCES products(id) ON DELETE RESTRICT
);
CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
```

**As-built note:** `sale_items` also carries an (undocumented-in-contract) `batch_id` column used for FEFO traceability — see §13. GST is split as CGST + SGST at the line level (India intra-state GST convention); there is no `igst` column — **TBD — needs confirmation** on inter-state GST handling.

### `payments`

```sql
CREATE TABLE payments (
    id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, method TEXT NOT NULL,
    amount_paise INTEGER NOT NULL, created_at TEXT NOT NULL,
    CHECK(amount_paise >= 0),
    FOREIGN KEY(sale_id) REFERENCES sales(id) ON DELETE RESTRICT
);
CREATE INDEX idx_payments_sale ON payments(sale_id);
```

Supported MVP methods: `CASH`, `CARD`, `UPI` (enforced by Zod `paymentMethodSchema`).

### `invoice_sequences`

```sql
CREATE TABLE invoice_sequences (
    shop_id TEXT NOT NULL, year INTEGER NOT NULL, last_number INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(shop_id, year), CHECK(last_number >= 0),
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE RESTRICT
);
```

**As-built delta:** the contract above is yearly (`shop_id, year`). The current implementation uses a **daily** sequence key `(shop_id, sequence_date)` and format `INV-YYYYMMDD-NNN` (migration `005_sales.sql`). Converge to the yearly contract in a future migration if required; until then, the daily scheme is what ships.

### `idempotency_records`

```sql
CREATE TABLE idempotency_records (
    client_transaction_id TEXT PRIMARY KEY,
    shop_id TEXT NOT NULL, terminal_id TEXT NOT NULL,
    request_hash TEXT NOT NULL, status TEXT NOT NULL, sale_id TEXT, response_json TEXT,
    created_at TEXT NOT NULL, completed_at TEXT,
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE RESTRICT,
    FOREIGN KEY(terminal_id) REFERENCES terminals(id) ON DELETE RESTRICT,
    FOREIGN KEY(sale_id) REFERENCES sales(id) ON DELETE RESTRICT
);
```

Allowed `status` values: `PROCESSING`, `COMPLETED`, `FAILED` — but only `PROCESSING` and
`COMPLETED` are ever written; see §14 for why `FAILED` is unreachable by design. **As-built delta:** the table name in migration `005_sales.sql` was originally `idempotency_requests`; migration `007_rename_payments_idempotency.sql` renamed it to `idempotency_records` to match this contract — this rename is complete.

### `sale_returns`, `sale_return_items`, `sale_voids`, `return_sequences` (migration `018`)

```sql
CREATE TABLE return_sequences (
    shop_id VARCHAR(36) NOT NULL, document_type VARCHAR(16) NOT NULL, sequence_date VARCHAR(16) NOT NULL,
    next_number INT NOT NULL DEFAULT 1 CHECK (next_number >= 1),
    PRIMARY KEY (shop_id, document_type, sequence_date), CHECK (document_type IN ('RETURN', 'VOID')),
    FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE RESTRICT
);

CREATE TABLE sale_returns (
    id VARCHAR(36) PRIMARY KEY, shop_id VARCHAR(36) NOT NULL, sale_id VARCHAR(36) NOT NULL,
    return_number VARCHAR(64) NOT NULL UNIQUE, reason TEXT, total_refund_paise BIGINT NOT NULL CHECK (total_refund_paise >= 0),
    created_by VARCHAR(36), created_at VARCHAR(32) NOT NULL,
    FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE RESTRICT,
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE RESTRICT,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

CREATE TABLE sale_return_items (
    id VARCHAR(36) PRIMARY KEY, sale_return_id VARCHAR(36) NOT NULL, sale_item_id VARCHAR(36) NOT NULL,
    product_id VARCHAR(36) NOT NULL, batch_id VARCHAR(36), quantity INT NOT NULL CHECK (quantity > 0),
    line_total_paise BIGINT NOT NULL CHECK (line_total_paise >= 0),
    cgst_paise BIGINT NOT NULL DEFAULT 0, sgst_paise BIGINT NOT NULL DEFAULT 0, mrp_paise BIGINT NOT NULL DEFAULT 0,
    FOREIGN KEY (sale_return_id) REFERENCES sale_returns(id) ON DELETE RESTRICT,
    FOREIGN KEY (sale_item_id) REFERENCES sale_items(id) ON DELETE RESTRICT,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
    FOREIGN KEY (batch_id) REFERENCES product_batches(id) ON DELETE RESTRICT
);

CREATE TABLE sale_voids (
    id VARCHAR(36) PRIMARY KEY, shop_id VARCHAR(36) NOT NULL, sale_id VARCHAR(36) NOT NULL UNIQUE,
    void_number VARCHAR(64) NOT NULL UNIQUE, reason TEXT, created_by VARCHAR(36), created_at VARCHAR(32) NOT NULL,
    FOREIGN KEY (shop_id) REFERENCES shops(id) ON DELETE RESTRICT,
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE RESTRICT,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);
```

Idempotency for both `POST /v1/sales/:id/returns` and `POST /v1/sales/:id/void` reuses the existing `idempotency_records` table/mechanism (same insert-first-with-duplicate-catch technique as sale creation) rather than adding per-table idempotency columns — `client_transaction_id` is globally unique across sale/return/void requests, which is safe since a client generates a fresh UUID per distinct operation attempt. See `BUSINESS_RULES.md` §Returns & Cancel and `tasks/task-013.md` for the design rationale (same-batch restock, return vs. void as separate endpoints, partial-return support, independent document-number sequence).

### `customers`

```sql
CREATE TABLE customers (
    id TEXT PRIMARY KEY, shop_id TEXT NOT NULL, name TEXT NOT NULL,
    phone TEXT, email TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    -- added by 012_gst_invoice_fields.sql:
    age INTEGER, address TEXT,
    -- added by 021_customers_is_active.sql:
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    -- added by 025_customers_gender.sql:
    gender ENUM('M', 'F', 'O') NULL,
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE RESTRICT
);
CREATE INDEX idx_customers_shop_active ON customers(shop_id, is_active);
CREATE INDEX idx_customers_shop_phone ON customers(shop_id, phone);
```

`is_active` exists because deletion has to be soft: `sales.customer_id` is `ON DELETE RESTRICT`, so a hard `DELETE` would fail for exactly the customers who have been billed. `DELETE /v1/customers/:id` flips this flag; the directory screen filters on it and never shows inactive rows. This mirrors `products.is_active`.

`idx_customers_shop_phone` is a plain index, **not** `UNIQUE` — duplicate phones are rejected by `CustomersService` (after normalizing to digits and `+`, and only against active rows), but pre-existing rows may already violate that and a `UNIQUE` constraint would fail the migration.

`name` and `phone` are mandatory when creating a customer (`createCustomerSchema` requires both, and `CustomersService.createCustomer` throws `VALIDATION_ERROR` if phone normalizes to empty); `phone` stays nullable in the schema only because `updateCustomerSchema` is a partial of the same shape and a `PATCH` may omit it.

`gender` ("sex code") is nullable and is only ever written by the Add/Edit customer form (`docs/screens/customers.md`) — the POS Checkout bill-time quick-add (`docs/screens/pos-checkout.md`) creates customers with name + phone only, so `gender` stays `NULL` there until someone edits the customer later.

Customer association is optional during billing. When POS Checkout is given a name + phone it finds-or-creates the customer and sends `customerId` on `POST /v1/sales`; `createSaleAtomic()` verifies it is an active customer of the same shop (inside the sale transaction) and writes `sales.customer_id`. That column is the customer's purchase history (`GET /v1/sales?customerId=`, Customers → History), served by `idx_sales_shop_customer (shop_id, customer_id, created_at)` from migration `033_sales_customer_index.sql`. Sales created before this change have `customer_id = NULL` and no patient name/phone, so they cannot be backfilled.

### `audit_logs`

```sql
CREATE TABLE audit_logs (
    id TEXT PRIMARY KEY, shop_id TEXT NOT NULL, user_id TEXT,
    action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT,
    metadata_json TEXT, created_at TEXT NOT NULL,
    FOREIGN KEY(shop_id) REFERENCES shops(id) ON DELETE RESTRICT,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE RESTRICT
);
```

Table exists (migration `008`); append-only. **Write paths are now wired** via the single writer
`writeAuditLog()` (`apps/local-server/src/infrastructure/database/audit-log.ts`), called from four
points:

- **Login success** — `POST /v1/auth/login` handler (`auth.routes.ts`), after `authService.login()`
  succeeds. `action: 'LOGIN_SUCCESS'`, `entity_type: 'session'`, `entity_id: NULL`.
- **Sale creation** — inside `createSaleAtomic()`'s transaction (`sales.repository.ts`), right after
  the `sales` row insert. `action: 'SALE_CREATED'`, `entity_type: 'sale'`, `entity_id: sales.id`.
- **Purchase invoice confirm** — inside `confirm()`'s transaction (`purchases.repository.ts`), after
  the invoice status flips to `CONFIRMED`. `action: 'PURCHASE_INVOICE_CONFIRMED'`,
  `entity_type: 'purchase_invoice'`, `entity_id: purchase_invoices.id`.
- **Stock movement** — inside `recordStockMovement()` itself (`stock-movement.ts`), the single choke
  point every stock write already goes through (purchase confirm, sale, manual adjustment).
  `action: 'STOCK_ADJUSTED'`, `entity_type: 'stock_movement'`, `entity_id: stock_movements.id`.
  **Do not** also write a `STOCK_ADJUSTED`-shaped entry from a caller (e.g. purchase confirm) — that
  would double the audit trail for one movement; purchase confirm only ever writes the
  invoice-level `PURCHASE_INVOICE_CONFIRMED` entry.

Every write above happens inside the same transaction as the operation it records where one exists
(sale creation, purchase confirm, stock movement), so a rollback removes the audit row along with
the rest of the operation — there is no separate best-effort/swallowed-error path.

Read via `GET /v1/admin/tenants/:tenantId/activity` (vendor-admin only, `tenant.manage`), which joins
`shops.tenant_id` so only the target tenant's rows are ever returned — see `API.md` and
`BUSINESS_RULES.md` § Multi-tenancy and licensing.

## 11. Money & rounding

Never store or calculate money as `REAL`/`FLOAT`/`DOUBLE`. All monetary columns are `INTEGER` paise with `CHECK (>= 0)`. Sale invariant: `total_paise = subtotal_paise + tax_paise - discount_paise`, verified by the service before commit and backstopped by `CHECK (total_paise >= 0)`.

Payment integrity: for a completed sale, `SUM(payments.amount_paise) == sales.total_paise` (exact match only in MVP — no partial/credit sales). Refunds are represented by separate return transactions, never negative values in the original sale.

Rounding must be deterministic and centralized in `packages/shared-utils/src/money.ts` — every service uses the same rules.

## 12. GST / tax model (as-built, migration `012`)

The locked contract's `products.tax_rate_basis_points` was superseded in practice by a simpler GST slab model added for pharmacy compliance:

- `products.gst_rate_percent` — GST slab (default `5`, e.g. 5/12/18%)
- `sale_items.cgst_rate_percent` / `cgst_paise` and `sgst_rate_percent` / `sgst_paise` — line-level GST split, computed server-side
- `sale_items.mrp_paise`, `sales.mrp_total_paise` — MRP vs. selling price ("savings") block on the invoice
- `shops.gst_number`, `shops.drug_license_number`, `shops.address`, `shops.phone` — invoice header fields, editable via `PUT /v1/settings`
- `shops.receipt_header_json` (migration `024`) — how those header fields are laid out and which of them print, for both the A4 PDF and the 80mm receipt

This is a departure from the original "tax engine not yet implemented, `tax_paise` defaults to 0" MVP note in the locked contract — GST computation **is** implemented for pharmacy invoices as of migration `012`. The exact CGST/SGST split calculation (e.g. rate ÷ 2 each for intra-state) should be verified against `apps/local-server/src/domain` or `packages/domain-core` sale-commit logic if modifying tax behavior — **TBD — needs confirmation** on the precise split formula, since it was not restated in the source docs.

## 13. Batch traceability & FEFO (as-built delta)

The locked contract defines a many-to-many `sale_item_batches` table (one sale item may consume multiple batches). **As-built:** this table does not exist yet. Instead, FEFO allocation creates **one `sale_items` row per batch allocation** (same product may appear multiple times in `sale_items`, each row carrying its own `batch_id`, `batch_number`, `expiry_date`). This satisfies traceability today without the join table; migrating to `sale_item_batches` is planned but not scheduled.

FEFO algorithm (`packages/domain-pharmacy`):

1. Filter batches where `quantity > 0` and `expiryDate >= today`
2. Sort by `expiryDate` ascending
3. Greedily allocate until requested quantity is satisfied
4. If stock exists but all matching batches are expired → `PRODUCT_EXPIRED`; if insufficient quantity → `INSUFFICIENT_STOCK`

FEFO is re-evaluated **inside** `BEGIN IMMEDIATE` at sale commit time to handle concurrent stock changes — never select batches, release the transaction, and update later.

## 14. Sale transaction (atomic)

```
BEGIN IMMEDIATE
1. Check idempotency (idempotency_records)
2. Load fresh product/batch data
3. buildSaleCommit() — pricing, FEFO, payment validation
4. Bump invoice_sequences for today
5. Insert sales, sale_items, payments
6. Record SALE stock movements (+ update inventory_balances)
7. Cache response JSON in idempotency row
COMMIT
```

Any failure → `ROLLBACK`. No partial sale state is allowed: sale, items, payments, stock movements, and invoice number all commit together or none do. Implementation: `SqliteSalesRepository.createSaleAtomic()`; `runInImmediateTransaction()` in `connection.ts`.

Idempotency rules:

| Case | Behavior |
|------|----------|
| New `clientTransactionId` | Create `PROCESSING` record → execute sale → `COMPLETED` → cache response |
| Same ID + same request hash, `COMPLETED` | Return cached response, no second sale |
| Same ID + different request hash | `409 CONFLICT` / `DUPLICATE_TRANSACTION` |
| Same ID, currently `PROCESSING` | Never execute twice — wait or reject |
| Same ID, previous attempt failed | Re-executes normally — a failed attempt leaves **no row** (see below) |

Request hash: `SHA-256(normalized request body)`, stored as `request_hash`.

**Failed attempts leave no idempotency row.** The `PROCESSING` row is `INSERT`ed inside the
same transaction as the sale, so any error rolls it back along with everything else. That is
the correct outcome — nothing was written, so retrying the same `clientTransactionId` is safe
and is deliberately allowed (insufficient stock → restock → retry is the common case).
Consequently `status = 'FAILED'` is **never written by the current code**, even though the
schema still permits the value; `createSaleAtomic` / `returnSaleAtomic` / `voidSaleAtomic`
carry no FAILED-marking catch, and the "unexpected state" `CONFLICT` branch is defensive,
reachable only for legacy rows. Do not "fix" this by writing FAILED on a separate connection:
that would make the branch reachable and permanently block legitimate retries.

**As-built note:** the desktop POS currently regenerates a new `clientTransactionId` UUID on every Pay click rather than keeping one ID per checkout attempt — this violates the idempotency-and-UI rule in `CODING_STANDARDS.md` and should be fixed (frontend must generate the ID once and reuse it on retry).

## 15. Concurrency

SQLite has no `SELECT ... FOR UPDATE`. Critical writes use `BEGIN IMMEDIATE` to acquire the write lock before critical reads/writes, and atomic guarded updates:

```sql
UPDATE inventory_balances
SET quantity = quantity - ?
WHERE shop_id = ? AND product_id = ? AND quantity >= ?;
```

The application must verify exactly one row changed; if zero rows changed, treat it as insufficient stock — never assume a prior `SELECT` guarantees sufficient stock.

**Concurrency gate test** (stock=1, 10 simultaneous sale requests with distinct `clientTransactionId`s → expect 1 success, 9 `INSUFFICIENT_STOCK`, final stock = 0) is specified as a mandatory production gate but is **not yet automated** — required before production release.

## 16. Foreign key policy

Default: `ON DELETE RESTRICT` everywhere. Business records that have participated in sales/movements/batches/reports must never be physically deleted — use `is_active = 0` (soft deactivation) instead. Inactive products can't be newly sold but remain visible in historical sales, reports, and stock movements.

## 17. Indexing

```sql
CREATE INDEX idx_products_name ON products(shop_id, name);
CREATE INDEX idx_products_category ON products(shop_id, category_id);
CREATE INDEX idx_product_barcodes_barcode ON product_barcodes(barcode);
CREATE INDEX idx_product_batches_product_expiry ON product_batches(shop_id, product_id, expiry_date);
CREATE INDEX idx_stock_movements_product ON stock_movements(shop_id, product_id, created_at);
CREATE INDEX idx_stock_movements_batch ON stock_movements(batch_id, created_at);
CREATE INDEX idx_sales_created ON sales(shop_id, created_at);
CREATE INDEX idx_sales_shop_customer ON sales(shop_id, customer_id, created_at);  -- 033
CREATE INDEX idx_sale_items_sale ON sale_items(sale_id);
CREATE INDEX idx_payments_sale ON payments(sale_id);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expiry ON sessions(expires_at);
```

## 18. Migration history

Migrations live in `apps/local-server/src/infrastructure/database/migrations/`, run automatically on server boot via `runMigrations()`, and are tracked in `_schema_migrations`. They are ordered, immutable after release, and repeat-safe.

| File | Tables / changes |
|------|-------------------|
| `001_initial_schema.sql` | `shops`, `terminals` |
| `002_auth_schema.sql` | `users`, `roles`, `permissions`, `role_permissions`, `sessions` |
| `003_catalog_pharmacy.sql` | `categories`, `products`, `product_barcodes`, `medicine_details`, `product_batches` |
| `004_inventory.sql` | `inventory_balances`, `stock_movements` |
| `005_sales.sql` | `sales`, `sale_items`, `sale_payments`*, `idempotency_requests`*, `invoice_sequences` (daily key) |
| `006_backups.sql` | `backups` |
| `007_rename_payments_idempotency.sql` | Renames → `payments`, `idempotency_records` |
| `008_customers_audit_logs.sql` | `customers`, `audit_logs`, `sales.customer_id`, idempotency `terminal_id`/`sale_id` |
| `009_multishop_columns.sql` | `inventory_balances.shop_id`, `product_batches.shop_id` |
| `010_sales_contract_columns.sql` | `sales.user_id`, header `tax_paise`/`discount_paise`, `sale_items.tax_paise`, `payments.created_at` |
| `011_pharmacy_mrp_schedule.sql` | `product_batches.mrp_paise`, `medicine_details.drug_schedule` (H/H1/X) |
| `012_gst_invoice_fields.sql` | `shops` GST/address/phone/license fields, `products.gst_rate_percent`, `customers.age/address`, `sales` doctor/patient/MRP fields, `sale_items` batch/MRP/CGST/SGST fields |
| `013`–`017` | Purchase-invoice import fields/tables and shop logo — see migration files directly; not yet reconciled into this doc §8/§20a in full. |
| `018_sale_returns_voids.sql` | `sale_returns`, `sale_return_items`, `sale_voids`, `return_sequences` |
| `019`–`024` | Multi-tenancy/licensing, `customers.is_active`, purchase-item catalog snapshot + barcode/QR links, shop receipt header — see migration files directly; not yet reconciled into this doc §8/§20a in full. |
| `025_customers_gender.sql` | `customers.gender` (`ENUM('M','F','O')`, nullable — "sex code" on the Add/Edit customer form) |
| `026_license_plans.sql` | `license_plans` (fixed plan catalogue: TRIAL/MONTH_1/MONTH_3/MONTH_6/YEAR_1), `licenses.plan_code`/`price_paise`/`payment_note` (nullable — set only by plan-driven renewal, never by the manual raw-date override) |
| `027_pharmacy_signup.sql` | `users.email`/`phone` (globally unique, unused on the current signup path), `password_reset_tokens` (SHA-256 `token_hash`, single-use via `used_at` — plumbing only, no transport exists yet) |
| `028_rbac_vendor_admin_backfill.sql` | Backfills `role-vendor-admin` + the `tenant.manage`/`sales.return`/`sales.void` permissions onto already-seeded databases. Deliberately did **not** grant `tenant.manage` to SUPER_ADMIN |
| `029_app_settings_and_integrations_permission.sql` | `app_settings` (per-shop integration config, AES-GCM secrets bound by AAD to `(shop_id, setting_group, setting_key)`), `settings.integrations` permission |
| `030_notification_outbox.sql` | `notification_outbox` (transactional outbox for customer notifications: `shop_id`-scoped, `UNIQUE (event_key, channel, recipient)`, claim/retry/backoff columns) |
| `031_rbac_base_roles_and_privilege_fix.sql` | **Documented but NOT PRESENT in the tree** — `migrations/` ends at `030`. The bug it describes is real and was fixed in code instead: `seedRbac()` (`seed.ts`) now inserts every permission, role and grant row by row behind its own existence check, and `runSeed()` runs on every boot from `buildApp()`, so a database whose RBAC rows are missing repairs itself at the next start. **One thing the seed does not do is delete:** a database seeded by an older build may still carry the SUPER_ADMIN → `tenant.manage` grant, which `provisionTenant()` then hands to every tenant admin. Removing that still needs a migration. `TBD — needs confirmation` whether this row describes a migration that once existed and was lost |
| `033_sales_customer_index.sql` | `idx_sales_shop_customer (shop_id, customer_id, created_at)` — backs per-customer purchase history now that POS writes `sales.customer_id` |
| `034_backup_permissions_vendor_only.sql` | RBAC only, no schema change: grants `backups.create` / `backups.restore` to `role-vendor-admin` and **deletes both from `role-super-admin`**. `BackupService` dumps the whole multi-tenant database, so backing up is a vendor operation; the routes gate with `authorizeExact()` so SUPER_ADMIN's `'*'` cannot re-open them. Idempotent, same shape as `031` § 4 |
| `035_strip_tablet_pricing.sql` | `products.units_per_pack`/`unit_selling_price_paise`, `product_batches.units_per_pack`/`unit_selling_price_paise`, `purchase_invoice_items.unit_selling_price_paise` — all nullable. See §8 `products`/`product_batches` and `docs/BUSINESS_RULES.md` § Strip/tablet pricing |
| `036_email_report_runs.sql` | `email_report_runs` — daily MD sales email idempotency/retry tracking. See §20b |
| `037_phone_scan_sessions.sql` | `phone_scan_sessions`, `phone_scan_events` — Phone Scanner QR pairing + relay. See §25 |
| `038_user_seats.sql` | `license_plans.included_user_seats` (default 1), `tenants.extra_user_seats` (default 0) — paid user-seat entitlement, independent of `included_terminals`/`extra_terminals`. New permission `users.manage`, granted to `SUPER_ADMIN`. See §26 |
| `039_purchase_manual_lines.sql` | `purchase_invoice_items.free_qty`/`scheme`/`scheme_percent`/`discount_percent`/`barcode_value` (all nullable) and `is_manual` (`TINYINT(1) NOT NULL DEFAULT 0`) — manual line-item entry on the Review import screen. See §20a |
| `040_purchase_invoice_bill_discount.sql` | `purchase_invoices.bill_discount_paise`/`net_amount_paise` (both `BIGINT NOT NULL DEFAULT 0`) — whole-invoice discount and the editable "Total printed on the bill" override. See §20a |
| `041_batch_label_barcodes.sql` | `product_batches.label_barcode VARCHAR(32) NULL` with a global unique key. A shelf sticker's own code; a scan of it pins that batch. Null until Print Labels assigns one for that batch. See `docs/screens/barcode-labels.md` |
| `047_users_phone_not_unique.sql` | Drops `uq_users_phone` (from `027`) and adds a plain `idx_users_phone`. With `SIGNUP_VERIFY_PHONE=false` (default) the mobile number is stored **unverified**, and a unique key would let anyone claim a stranger's number and block them. Nothing signs in by phone (login = pharmacy code + username + password), so the key was never needed for identity. When `SIGNUP_VERIFY_PHONE=true`, `signupPharmacy()` keeps a verified number exclusive in code, inside the signup transaction. `users.email` stays globally unique |
| `048_signup_verification_sent_at.sql` | `signup_verifications.sent_at VARCHAR(32) NULL` — when the provider accepted the code message. Send caps now count only delivered codes, so closed-gate or failed sends cannot drain an owner's quota. Existing rows are backfilled `sent_at = created_at` (they were counted before). See §27 |
| `046_document_numbers_unique_per_shop.sql` | `sales.invoice_number`, `sale_returns.return_number` and `sale_voids.void_number` were unique **database-wide** (`005`/`018`) although the numbers are generated per shop per day (`invoice_sequences` / `return_sequences` are keyed by `shop_id`), so every pharmacy's first bill of a day is `INV-<date>-001` and the second pharmacy to sell that day got `ER_DUP_ENTRY` → HTTP 500. Uniqueness is now `(shop_id, number)` (`uq_sales_shop_invoice_number`, `uq_sale_returns_shop_return_number`, `uq_sale_voids_shop_void_number`); the new key is added before the old one is dropped. Two pharmacies may therefore hold the same invoice number — never look a sale up by number alone. `sales.client_transaction_id` stays globally unique (client-generated UUID) |
| `045_shop_logo_history.sql` | `shop_logo_history` — one row per shop-logo upload (`shop_id`, `file_name`, `original_name`, `uploaded_by`, `uploaded_at`, `is_current`); exactly one `is_current = 1` row per shop, maintained in one transaction with `shops.logo_path` by `updateShopLogo()`. Backfills each existing logo as a current row. Old files stay on disk |
| `044_platform_notification_credentials.sql` | `platform_notification_credentials` - runtime provider connection details (SMTP, Meta WhatsApp) for platform notifications. Plain values in `value_plain`, secrets AES-256-GCM in `value_encrypted`; the master key stays in the environment. See § 29 |
| `043_platform_notification_settings.sql` | `platform_notification_settings` — platform-wide email/WhatsApp enable + sandbox/live mode and per-event toggles (8 allow-listed keys, all seeded off/sandbox). State only; no credentials; no shop/tenant scope. See § 28 |
| `042_signup_otp.sql` | `signup_verifications` — hashed one-time codes bound to channel + normalized email/phone target, 10 min expiry, 5-attempt limit, `suppressed` rows for registered targets. See § 27 and `docs/screens/signup.md` |
| `052_shift_cash_drawer.sql` | `shifts`, `shift_movements`. One `OPEN` shift per terminal is enforced in application code, not by a unique index. Permission `shifts.view` granted to `SUPER_ADMIN`. See `docs/BUSINESS_RULES.md` § Shift & Cash-Drawer Management |

\*Original names from `005`; renamed by `007`.

Rules: never manually modify production schema; a released migration is never rewritten — create a new one instead. Startup sequence: open DB → verify → run pending migrations → verify schema → start API. If migration fails, the server must not start.

## 19. Backup & restore integrity

See `ARCHITECTURE.md` § Backup & Recovery for the operational flow. Integrity rules: never `copy(pos.db, backup.db)` while WAL-active without the checkpoint step; every backup must be verified (`PRAGMA integrity_check` + readable business-data query) before being trusted; never overwrite the production database before validating the candidate backup; a restore must create a safety backup of the current DB first.

## 20. Non-negotiable data integrity rules (summary)

```
No negative stock
No negative money
No duplicate barcode
No duplicate invoice number per shop
No duplicate client transaction
No orphan records (FK RESTRICT)
No completed-sale modification
No inventory change without a stock movement
No expired pharmacy batch sale
No plaintext passwords (Argon2id only)
No plaintext refresh tokens (SHA-256 hash only)
```

## 20a. Purchase invoice import (as-built, migrations `015`–`016`, `022`–`023`, `039`–`040`)

`purchase_invoices` and `purchase_invoice_items` store a supplier PDF import until a human confirms it. IDs are UUID `VARCHAR(36)` like the rest of the schema. Unique key is `(shop_id, supplier_name, bill_no)`. Status: `REVIEW` | `CONFIRMED` | `FAILED`.

**Manual line entry (`039`) and the bill-discount footer (`040`).** `purchase_invoice_items.is_manual`
marks a row the reviewer added by hand on the Review import screen rather than one parsed from the
PDF; `free_qty`/`scheme`/`scheme_percent`/`discount_percent` are recorded on any row but never fed
into `purchase_cost_paise`/`selling_price_paise` arithmetic — see `docs/BUSINESS_RULES.md` § Purchase
Invoice Import for the "recorded, not computed" rule. `barcode_value` is a reviewer-typed override
for a `NEW`-match row's auto-generated barcode, consumed once at Confirm (`confirmWithin()` in
`purchases.repository.ts`, uniqueness-checked against every barcode already in the shop) and left in
place afterwards as a record of what was typed — it must be a real column, not a request-only field,
because Save (`PUT .../items`) and Confirm (`POST .../confirm`) are two separate requests on the
saved-draft path. `purchase_invoices.bill_discount_paise`/`net_amount_paise` back the footer's Bill
Discount and "Total printed on the bill" fields; `net_amount_paise` defaults to
`grand_total_paise − bill_discount_paise` rounded to the nearest rupee but the reviewer can override
it directly — round-off is always derived for display, never stored separately.

Confirm writes `stock_movements.movement_type = 'PURCHASE'` (no separate `inventory_movements` table) and increments `product_batches` / `inventory_balances` in the same transaction via `recordStockMovement`. Batch dedup uses the existing unique key `(shop_id, product_id, batch_number)`.

### Catalog snapshot columns (`022_purchase_item_product_snapshot.sql`, `023_purchase_item_barcode_qrcode.sql`)

`purchase_invoice_items` carries a point-in-time copy of the linked `products` row:

```sql
product_sku                 VARCHAR(255) NULL,
product_category_id         VARCHAR(36)  NULL,  -- no FK: a deleted category must not rewrite history
product_selling_price_paise BIGINT       NULL,
product_is_active           TINYINT(1)   NULL,
product_is_pharmacy         TINYINT(1)   NULL,
product_gst_rate_percent    REAL         NULL,
product_hsn_code            VARCHAR(16)  NULL,
product_pack_label          VARCHAR(64)  NULL,  -- products.pack_size, a label like "10 TAB"
product_catalog_name        VARCHAR(255) NULL   -- products.name (023)
```

**Snapshot, not a join.** These are written by `applyProductSnapshot()` in
`purchases.repository.ts` at every point `product_id` changes — on upload auto-match, on
`PUT /v1/purchases/import/:id/items`, and inside the confirm transaction (which covers
products created moments earlier for `matchStatus = 'NEW'`). Editing a product later must
never change what a past invoice says was bought, so nothing re-reads `products` for these.
When an item stops being matched the whole snapshot is set back to NULL, so a stale copy is
never left behind.

Every column is `product_`-prefixed because three collide by name with existing columns that
mean something different: `hsn_code` / `selling_price_paise` on the line item are the
PDF-parsed and reviewer-entered values, and `pack_size INT` is units per pack rather than the
catalog's `VARCHAR(64)` label. The catalog name is the fourth such collision and takes the
longer `product_catalog_name`, because `product_name` is already the *vendor's* text as parsed
off the PDF — the value a reviewer compares the catalog name against.

`products.shop_id` is not copied (reachable via `purchase_invoices.shop_id`) and neither are
`products.created_at` / `updated_at`. Every other `products` column is now snapshotted.

### Code links (`023_purchase_item_barcode_qrcode.sql`)

```sql
CREATE TABLE product_qrcodes (       -- the QR sibling of product_barcodes; starts empty
  id         VARCHAR(36)  PRIMARY KEY NOT NULL,
  product_id VARCHAR(36)  NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  qrcode     VARCHAR(512) NOT NULL,
  created_at VARCHAR(32)  NOT NULL,
  UNIQUE KEY uq_product_qrcodes_qrcode (qrcode)
) ENGINE=InnoDB;

-- on purchase_invoice_items:
barcode_id VARCHAR(36) NULL REFERENCES product_barcodes(id) ON DELETE RESTRICT,
qrcode_id  VARCHAR(36) NULL REFERENCES product_qrcodes(id)  ON DELETE RESTRICT
```

**These two are the exception to "snapshot, not a join."** They are real foreign keys, not
`product_`-prefixed value copies, so editing a barcode's value later *does* change what a past
invoice line resolves to. `ON DELETE RESTRICT` keeps the reference from dangling, and costs
nothing in practice: `fk_pii_product` already pins the product with `RESTRICT`, so a product
used on a purchase invoice can never be deleted and its codes can never cascade away.

`applyProductSnapshot()` sets and clears them alongside the snapshot columns. A product may
carry several barcodes (`product_barcodes` is 1:many), so both links pick the oldest
deterministically — `ORDER BY created_at, id LIMIT 1`, the same rule as the `023` backfill.

**Known gap:** nothing writes `product_qrcodes` yet — there is no QR-code CRUD in the catalog
repository, routes, or UI, so `qrcode_id` is always NULL in practice. `barcode_id` is populated
from barcodes created through the existing product-create / `addProductBarcode` paths.

**Second read path added:** `SqliteCatalogRepository.searchProducts()`'s `barcode` branch
(`catalog.repository.ts`, backing `GET /v1/products/search?barcode=`) now also matches
`product_qrcodes.qrcode`, not just `product_barcodes.barcode` — added for the POS Checkout camera
scanner (see `docs/screens/pos-checkout.md`), which decodes both barcode and QR formats and needs
either one to resolve to a product. This is a read-only lookup; it does not change the write-side
gap above.

Line-item `purchase_unit` / `pack_size` / `base_unit` stay NULL until the review screen. `base_quantity = quantity × pack_size`. `sale_rate_paise` is copied to `purchase_cost_paise` on upload; the reviewer must confirm that is the net wholesale cost.

## 20b. Integration config & notification outbox (as-built, migrations `029`–`030`)

Two tables, added for WhatsApp invoice notifications. Both are `shop_id`-scoped, and that scoping
is the multi-pharmacy safety property of the whole feature: one MySQL database holds every
pharmacy, and `shop_id` is what decides whose WhatsApp credentials send a given bill.

### `app_settings` — per-shop integration configuration

`UNIQUE (shop_id, setting_group, setting_key)`, `INDEX (shop_id, setting_group)`. Deliberately a
separate table from `shops`: `shops` is read on every receipt render and returned by
`GET /v1/settings` to anyone holding `settings.view`, and integration secrets must never ride
along in that payload.

| Column | Notes |
|--------|-------|
| `setting_group` / `setting_key` | Not `group`/`key` — both are MySQL reserved words. `setting_key` holds the **full** dotted key (`whatsapp.access_token`) |
| `value_text` | Plaintext, `NULL` when `is_secret = 1` |
| `value_encrypted` | `VARBINARY(2048)`: `keyId(1) || iv(12) || tag(16) || ciphertext`, AES-256-GCM |
| `secret_hint` | Last four characters, for UI display only — withheld entirely under 12 characters |

Rules:

- **Every key must be declared in `infrastructure/config/settings-registry.ts`** before it can be
  written; an unregistered key is rejected (`400 UNKNOWN_SETTING`).
- **No credential has an environment fallback.** The reference implementation this was ported from
  (`D:\projects\Hotel`) has one; copying it would create a single WhatsApp account sending every
  pharmacy's bills. Credentials come from this table, scoped to one shop, or the channel does not send.
- **AAD binds every ciphertext to `shopId:setting_group:setting_key`.** A `value_encrypted` copied
  into a different shop's row fails to decrypt and yields `null` — it does not silently decrypt to
  the other pharmacy's token. `decrypt()` never throws, so the channel degrades to
  "not configured" instead of erroring or, far worse, sending with the wrong credentials.
- `SETTINGS_ENCRYPTION_KEY` (64 hex chars / 32 bytes) is required to *write* a secret; absent, the
  write returns `503 ENCRYPTION_NOT_CONFIGURED`. Malformed, the server refuses to start.
  **Losing it makes every stored credential unrecoverable** — back it up with the database. The
  `keyId` byte exists so rotation can add a key rather than replace one; see `secret-box.ts`.

### `notification_outbox` — transactional delivery queue

There is no broker and no job runner in this app; this table is the entire durable-delivery
mechanism. `UNIQUE (event_key, channel, recipient)`, `INDEX (status, next_attempt_at, id)` (matching
the claim query), `INDEX (shop_id, status)`.

- Rows are written **inside the same transaction as the sale** (`enqueue(tx, row)` takes the
  caller's connection), so a rolled-back sale leaves no message behind. This is the opposite of
  `audit_logs`, which records that something happened; an outbox row is a claim on the future, and
  carries status, attempts, backoff and a lock — which is why `audit_logs` cannot double as one.
- Enqueue uses `ON DUPLICATE KEY UPDATE id = id`, **not `INSERT IGNORE`**: the intent is a no-op on
  exactly one condition (the event key already exists, i.e. a replayed `clientTransactionId`).
  `INSERT IGNORE` would also swallow truncation, bad-date and FK problems, which must still error
  and roll the sale back.
- `payload` holds **structured** template variables only — integer paise, never a formatted
  currency string, never a secret, and nothing that can be read from the shop's own row at send time.
- Claiming is `UPDATE ... SET status='sending', locked_by=<per-invocation token>,
  attempts = attempts + 1 WHERE status='pending' AND next_attempt_at <= UTC_TIMESTAMP() ORDER BY id
  LIMIT 10`, followed by a `SELECT` on that token. The token is generated per invocation, not per
  process, so overlapping drains (or a future multi-process deployment) cannot claim each other's
  rows. `attempts` is incremented at **claim** time so a process that dies mid-send has already
  burned an attempt and a poison row cannot loop forever.
- Backoff `[60, 300, 1800, 7200]`s, `MAX_ATTEMPTS = 5`. A non-retryable provider error (any 4xx)
  goes straight to `failed`.
- Rows stuck in `sending` with `locked_at` older than 5 minutes are reclaimed to `pending`. That is
  the documented **at-least-once** case: a process killed between the provider's 200 and `markSent`
  can re-send once. A *bookkeeping* failure after a successful send is not in that category and is
  handled — the dispatcher never re-enters the retry path once the provider has accepted.

### `email_report_runs` — daily MD sales email (migration `036`)

`UNIQUE (shop_id, report_date)` where `report_date` is a shop-local `YYYY-MM-DD` (`Asia/Kolkata`).
One row per pharmacy per day. Status `pending` → `sending` → `sent` or `failed`. A `sending` row
whose lock is older than 10 minutes can be claimed again (at-least-once). SMTP credentials are not
stored here; they stay in `app_settings` under the `email` group (`email.smtp_password` encrypted).
`email.smtp_verified` and `email.md_verified` are written only by the test routes.

## 21. Forbidden patterns

- Floating-point numbers for financial calculations
- Direct `UPDATE inventory_balances` without a corresponding movement in the same transaction
- Hard-deleting products/categories/customers after transactional use
- `UPDATE`/`DELETE` on completed `sales` or `stock_movements`
- Retrying a sale with a newly generated `clientTransactionId` merely because the HTTP response was lost
- React or Electron opening a SQLite connection directly
- Business decisions (FEFO, tax, permission checks) inside a repository or controller
- `copy(pos.db, backup.db)` without the WAL checkpoint + verify sequence
- Assuming `SELECT ... FOR UPDATE`-style row locking is available in SQLite
- Swallowing database errors (`catch {}`) instead of propagating a structured error
- Logging passwords, JWTs, refresh tokens, card numbers, or CVVs

## 22. Required database/integrity tests (minimum set)

Foreign key violation rejected · negative stock rejected (`CHECK`) · duplicate barcode rejected (`UNIQUE`) · duplicate `client_transaction_id` returns cached response · different body + same transaction ID → `409` · FEFO consumes earliest expiry first · expired batch cannot be sold · 10 concurrent sales against stock=1 → exactly 1 success, stock=0 · crash/rollback leaves no partial sale · reconciliation (`SUM(stock_movements) == inventory_balances`) passes · backup `integrity_check` passes · restore round-trip preserves pre-backup data and excludes post-backup data · session revocation blocks refresh · permission denial produces zero mutation · money precision holds across representative paise values · application restart preserves all records · migration failure prevents server start · multi-shop isolation (future LAN).

## 23. Open gaps vs. the locked contract

| Contract item | Status |
|----------------|--------|
| `sale_item_batches` join table | Pending — FEFO works via one `sale_items` row per batch, `batch_id` set |
| `invoice_sequences(shop_id, year)` | Pending — daily `(shop_id, sequence_date)` ships today |
| `users` via `user_roles` join (multi-role) | Deferred — `users` has a direct role FK; multi-role not required yet |
| Concurrency gate test (§15) | Pending — required before production |
| Backup `integrity_check` in verify flow | Partial |
| Audit log writes on mutations | Done — `writeAuditLog()` (`infrastructure/database/audit-log.ts`) is the single insert point, called on login, sale create, purchase confirm, every stock movement, every integration-settings write and every notification send/failure |
| `tax_rate_basis_points` vs. `gst_rate_percent` reconciliation | TBD — needs confirmation |
| Inter-state GST (IGST) handling | TBD — needs confirmation, not addressed in source material |

**This document is the database contract for the implementation. Code that violates rules in §2, §14–§17, §20–§21 should be treated as a defect, not an architectural variation.**

## 24. POS terminal licensing (as-built, migration `032_pos_terminals.sql`)

- `terminals` += `status` (`PENDING`|`ACTIVE`|`REVOKED`, default `REVOKED`), `device_key_hash` (SHA-256, unique), `key_prefix`, `pairing_code` (unique), `pairing_expires_at`, `registered_at`, `last_seen_at`. `ACTIVE` always has a key hash; `PENDING` exists only for pairing and expires after 15 minutes (ignored by counts, deleted on the next write).
- `license_plans.included_terminals` (default 1) and `tenants.extra_terminals` (default 0, vendor-set). Entitlement = their sum and is computed, never stored.
- The migration keeps every pre-existing terminal row (sales/idempotency FKs) and marks it `REVOKED`. No key exists for them, so each device registers once.
- New permission `terminals.manage`, granted to `SUPER_ADMIN` (not vendor-only).

## 25. Phone Scanner (as-built, migration `037_phone_scan_sessions.sql`)

- `phone_scan_sessions`: one row per QR pairing shown by POS Checkout's "📷 Phone Scanner" button. `id` CHAR(36), `shop_id`, `terminal_id` (nullable — the desktop's active terminal at creation time), `created_by_user_id`, `token_hash` CHAR(64) UNIQUE (SHA-256 of a random token embedded in the QR's URL — the raw token itself is never stored, same convention as `terminals.device_key_hash`), `status` (`PENDING`→`ACTIVE`→`CLOSED`|`EXPIRED`), `expires_at` (10-minute TTL — shorter than the 15-minute terminal pairing TTL, since this QR is shown on a screen a customer can also see or photograph), `paired_at` (set once, on the phone's first successful call), `last_scan_at`.
- `phone_scan_events`: one row per code the phone decoded or typed manually, FK to `phone_scan_sessions` (`ON DELETE CASCADE`). `matched` records whether a product resolved *at scan time*, purely for the phone's own feedback banner — the desktop never trusts this flag and re-resolves the code itself (`searchProducts({ barcode })`) when adding it to the cart, exactly like every other scan input path.
- No new permission: session creation reuses `sales.create` (the same gate as barcode search in `catalog.routes.ts`), since this is part of building a bill, not a standing feature. The phone-facing routes (`phone-info`, `scan`) are public — the URL's `t` token is the credential, not a JWT — and are rate-limited per session id.
- Expired/stale rows are swept lazily on the next `POST /v1/scanner/sessions` for the shop (`DELETE ... WHERE expires_at < now`), same pattern as `sweepExpiredPairings()` for terminal pairing codes — no separate cron.
- See `docs/screens/phone-scan.md` and `docs/screens/pos-checkout.md` for the full desktop↔phone flow, and `docs/API.md` § Phone Scanner for the routes.

## 26. Paid user-seat licensing (as-built, migration `038_user_seats.sql`)

- `license_plans.included_user_seats` (default 1) and `tenants.extra_user_seats` (default 0,
  vendor-set). Entitlement = their sum, computed the same way as POS terminal entitlement (§24)
  and never stored — independent of it, so buying a seat never affects terminal count or vice
  versa.
- No new table: "used" is `COUNT(*) FROM users u JOIN shops s ON s.id = u.shop_id WHERE
  s.tenant_id = ? AND u.is_active = 1` — every active user row for the tenant, with no per-role
  carve-out. The subscription's included seat is simply consumed by whichever user occupies it
  first (in practice the SUPER_ADMIN created at signup).
- New permission `users.manage`, granted to `SUPER_ADMIN` (not vendor-only) — same idempotent
  `NOT EXISTS` pattern as `terminals.manage` in `032`.
- Logic in `application/user-seats.service.ts`, a function-for-function mirror of
  `terminal.service.ts` against `users` instead of `terminals`. Both the pharmacy self-service
  path (`users.routes.ts`) and the vendor path (`tenant-admin-ops.service.ts`'s
  `createTenantUser`) enforce the same entitlement under a `FOR UPDATE` lock on the tenant row;
  only the vendor's `setExtraUserSeats()` (`PATCH /v1/admin/tenants/:id/user-seats`) can raise it.
  See `docs/BUSINESS_RULES.md` § Multi-tenancy and licensing and `docs/API.md` § Users.

## 27. Signup verification codes (as-built, migration `042_signup_otp.sql`)

- Table `signup_verifications` — one row per issued code: `channel` (`email`|`phone`), `target`
  (lower-cased email or E.164 phone, the key a code is bound to), `code_hash` (SHA-256 only),
  `attempts`, `suppressed`, `expires_at` (+10 min), `verified_at`, `consumed_at`, `ip`,
  `created_at`. Index `(channel, target, created_at)`. ISO-8601 UTC strings in `VARCHAR(32)`.
- No `shop_id`/`tenant_id`: it is written before the pharmacy exists. It is not shop-scoped data.
- `suppressed` is always `0` now. It was used for a no-enumeration design that was replaced by an up-front
  `409` for registered targets (no row is written for those); the column is kept, unused.
- A newer send sets `consumed_at` on older unconsumed rows for the same target (supersede).
  `consumeVerifiedContacts()` locks the newest row per channel `FOR UPDATE` inside the signup
  transaction and sets `consumed_at`; rollback restores it.
- Rows are never deleted by the app (no cleanup job yet).
- `sent_at` (migration `048`): set after the provider **accepted** the message; `NULL` when the
  gate was closed or delivery failed. The hourly/daily send caps count only rows with `sent_at`;
  the 60 s cooldown counts every row. Issuance (cap checks + supersede + insert) runs in one
  transaction under a MySQL named lock `GET_LOCK(SHA2('signup-code:<channel>:<target>'))`
  (`withNamedLock()` in `connection.ts`), because the first request for a target has no row for
  `FOR UPDATE` to lock. Delivery happens after the lock is released.

## 28. Platform notification settings (as-built, migration `043_platform_notification_settings.sql`)

- Table `platform_notification_settings`: `setting_key` (PK), `setting_value` (`'true'`/`'false'` or `'sandbox'`/`'live'`), `updated_by` (the vendor admin's user id), `updated_at`.
- **No `shop_id` / `tenant_id`, on purpose**: these switches belong to the platform, not to a pharmacy. (`app_settings` is per-shop and holds encrypted per-shop secrets, so it is not reused.)
- **Never holds credentials.** SMTP and WhatsApp secrets stay in the server environment (`SMTP_*`, `WA_PLATFORM_*`).
- Allowed keys are enforced in `application/platform-notification-settings.service.ts`, not by the schema: `email.enabled`, `email.mode`, `whatsapp.enabled`, `whatsapp.mode`, `event.signup_otp.email`, `event.signup_otp.whatsapp`, `event.welcome.email`, `event.welcome.whatsapp`. The migration seeds all of them off / sandbox with `INSERT IGNORE`; a missing row is read as the same default.
- Changes are audited in `audit_logs` (`PLATFORM_NOTIFICATION_SETTING_SET`, `metadata_json = {key, value}`).

## 29. Platform notification credentials (as-built, migration `044_platform_notification_credentials.sql`)

- Table `platform_notification_credentials`, PK `(provider, credential_key)`: `provider` (`email`|`whatsapp`), `credential_key`, `value_plain` (host, port, username, template names...), `value_encrypted` BLOB (SMTP `password`, WhatsApp `access_token`), `updated_by`, `updated_at`. A row holds one or the other, never both.
- **Separate from `platform_notification_settings` (§ 28) on purpose:** that table says *what is allowed* (on/off, sandbox/live, events); this one says *how to connect*.
- Secrets are encrypted by `infrastructure/security/secret-box.ts` (AES-256-GCM) with the master key `SETTINGS_ENCRYPTION_KEY` from the **server environment - never in the database**. The AAD is `platform:notification-credentials:<provider>.<key>`, so a ciphertext copied into another row fails to decrypt. A copy of this table alone does not reveal a credential.
- No `shop_id`/`tenant_id` (platform-wide). Nothing is seeded; with no rows the platform uses the `SMTP_*` / `WA_PLATFORM_*` environment. Legal `(provider, key)` pairs are enforced in `application/platform-notification-credentials.service.ts`, not by the schema.
- Saved details win only when **every required field** is present; otherwise the environment is used.

## Customer loyalty points (migrations 055–058)

- `055` `shops`: `loyalty_enabled TINYINT(1)`, `loyalty_points_per_100 INT`, `loyalty_point_value_paise INT` (all default 0 / off).
- `056` `customers.loyalty_points INT NOT NULL DEFAULT 0 CHECK (>= 0)`.
- `057` `sales`: `loyalty_points_redeemed INT`, `loyalty_discount_paise BIGINT`, `loyalty_points_earned INT` (default 0).
- `058` `customer_loyalty_ledger` (`id, shop_id, customer_id, entry_type EARN|REDEEM|EARN_REVERSAL|REDEEM_RESTORE, points_change` signed, `balance_after, sale_id, sale_return_id, sale_void_id, created_by, created_at`), indexed by `(customer_id, created_at)`, `shop_id`, `sale_id`. Append-only; written only by `recordLoyaltyEntry()`.
- One DDL statement per file on purpose (MySQL auto-commits DDL; see the CLAUDE.md migration gotcha).

## Loyalty points net-earned invalidation (migrations 059, 060)

- `059` `sale_returns.loyalty_points_invalidated INT NOT NULL DEFAULT 0` and `060` the same column on `sale_voids`. Each records the **full intended** loyalty-point invalidation for that return/void — `earnedPointsToReverse()`'s result for a return, or the sale's full `loyalty_points_earned` for a void — independent of how much `recordLoyaltyEntry()` could actually apply to the (balance-floor-clamped) customer. This exists because the ledger alone undercounts: if a customer already redeemed the points a later void/return tries to take back, the ledger's `EARN_REVERSAL` row is clamped to whatever the balance had left (sometimes 0), while this column keeps the true figure.
- `customers.repository.ts`'s `LOYALTY_EARNED_NET_SQL` computes "points earned, net of returns/voids" as `SUM(sales.loyalty_points_earned) − SUM(sale_returns.loyalty_points_invalidated) − SUM(sale_voids.loyalty_points_invalidated)`, joined through `sales.customer_id`, shop-scoped — from these transactional rows, never from summing the ledger. Floored at 0 for display in `mapCustomer()`.

## Licence renewal requests (migration 061)

`license_renewal_requests` — a pharmacy's UPI-paid renewal request, approved by the vendor (docs/domain/subscription-renewal.md). Columns: `tenant_id`, `shop_id`, `plan_code`, `amount_paise` (plan price snapshot), `payment_reference` (normalised upper-case), `proof_path` (slice 2), `status` (`PENDING`/`APPROVED`/`REJECTED`/`CANCELLED`), `requested_by`, `decided_by`, `decided_at`, `reject_reason`, `license_id` (set on approve). Two STORED generated columns carry the business rules as unique keys: `open_key` (= `tenant_id` while `PENDING`) gives **one pending request per tenant**; `ref_key` (= reference while `PENDING`/`APPROVED`) gives **one live request per payment reference across all tenants**. Rejected/cancelled rows release both. No foreign keys, matching the repo's other tables.

## Subscription permission (migration 062)
`062_subscription_manage_permission.sql` adds the `subscription.manage` permission and grants it to SUPER_ADMIN (idempotent `NOT EXISTS`, same shape as 038). Also added to `ALL_PERMISSIONS` in `seed.ts`.

## Licence reminders (migration 063)
`license_reminders (license_id, kind)` is unique: one row per licence and kind (`D7`, `D3`, `D1`, `EXPIRED`) actually emailed, with `sent_to`. The reminder pass inserts the row BEFORE sending (the claim) and deletes it if delivery fails, so overlapping passes cannot double-send and a failure retries. A renewal creates a new licence row, which starts a fresh set.

## Customer refill opt-in (migration 064)
`customers` gains `refill_opt_in TINYINT(1) NOT NULL DEFAULT 0`, `refill_opt_in_at` and `refill_opt_out_at` (ISO strings, NULL until set). One `ALTER` statement. Timestamps change only when the flag flips. Refill reminders reuse `notification_outbox` (template `refill_reminder`, `sale_id`/`invoice_number` NULL); no new table. Settings live in `app_settings`: `whatsapp.refill_template_name`, `notifications.refill_enabled/refill_send_day/refill_send_hour/refill_send_minute` (the minute key was added 2026-11-27 with no migration — `app_settings` is key/value, and a shop without the row resolves to the registry default 0).

## Pack-level batch prices (migration 065)
`product_batches` gains nullable `mrp_pack_paise` and `purchase_price_pack_paise`: the exact whole-pack (strip) MRP and purchase rate as invoiced. One `ALTER` statement. `mrp_paise` / `purchase_price_paise` are unchanged and stay the rounded per-base-unit (per-tablet) figures existing readers use; they cannot return the strip exactly (₹53.65 ÷ 10 → 537 → ₹53.70). Purchase confirm (`purchases.repository.ts`) writes both new columns on batch insert and on top-up update, from `item.mrpPaise` / `item.purchaseCostPaise`. **No backfill**: batches confirmed before 065 keep NULL, and readers must fall back to per-tablet × `units_per_pack` marked as an estimate, never as an invoice figure (`docs/domain/pricing-engine.md` R6). Inventory (Slice 2) reads both through the batch API and `catalogBatch`; `PATCH .../batches/:batchId` writes `mrp_pack_paise` from a typed strip MRP (and derives `mrp_paise` from it), clears it on a per-tablet-only MRP edit, and clears `purchase_price_pack_paise` when the per-tablet purchase price changes. The POS MRP cap reads it in Slice 3.

## Stock write-offs (migration 066)
`stock_write_offs` (one `CREATE TABLE IF NOT EXISTS`): `id`, `shop_id`, `product_id`, `batch_id`, `quantity`, `reason_code` (`EXPIRED`, `BROKEN`, `LEAKED`, `STORAGE_FAULT`, `OTHER`), `notes`, `movement_id` (the `stock_movements` row, type `EXPIRED` or `DAMAGE`), `client_request_id`, `created_by`, `created_at`. `UNIQUE (shop_id, client_request_id)` is the idempotency key. No foreign keys, by the same convention as other late tables. The stock itself moves only through `recordStockMovement()`; this table adds the reason and the request key. See `docs/domain/batch-integrity.md` section 10.1.

## WhatsApp delivery status (migration 069)
One `CREATE TABLE IF NOT EXISTS` (re-runs safely). `whatsapp_message_status (id, shop_id, provider_message_id, source ENUM('bill','refill','test'), outbox_id NULL, recipient, status ENUM('accepted','sent','delivered','read','failed'), error_code, error_title, status_at, created_at, updated_at)`, `UNIQUE (shop_id, provider_message_id)`, index `(shop_id, created_at)`. Written as `accepted` right after the Graph API returns a message id (dispatcher for bill/refill, the test-send route for `test`; a write failure is swallowed, never fails the send). Updated only by the Meta webhook, only for an existing row of the same shop, never backwards (`read`/`failed` are final; `failed` cannot replace `delivered`/`read`). Separate from `notification_outbox.status`, which stays the dispatcher's own lifecycle — a delivery failure never re-queues a message. No FK to `notification_outbox` (app-enforced, like other late columns). No cleanup job yet. New `app_settings` keys: `whatsapp.app_secret` (secret) and `whatsapp.webhook_verify_token` (plain, server-generated). Timestamps are ISO-UTC `VARCHAR(32)`.

## Vendor-portal email second factor (migration 068)
Two tables, one `CREATE TABLE IF NOT EXISTS` each (indexes and FKs inline, so a partial apply re-runs safely). `admin_login_challenges (id = MFA token jti, user_id FK, created_at, expires_at, completed_at)` — one row per password-verified vendor login; `completed_at` is set by a single conditional `UPDATE`, so one challenge produces at most one session. `admin_login_otps (id, challenge_id FK, user_id FK, code_hmac, attempts, expires_at, consumed_at, superseded_at, created_at, sent_at)` — one row per code; **only an HMAC-SHA-256 of `challengeId:code`** (pepper derived from `JWT_SECRET`) is stored, never the code. Rows are kept ≥ 1 h so the hourly send cap survives superseding; `startChallenge()` deletes challenges (cascading to codes) older than 24 h. Both FKs are real (`ON DELETE CASCADE`), unlike the older inline-`REFERENCES` tables. Timestamps are ISO-UTC `VARCHAR(32)` like the rest.

## Add-on bill link (migration 067) — no longer written
The app no longer sets or reads this column (add items now edits the same bill); existing rows are left as-is.

`sales.parent_sale_id VARCHAR(36) NULL` + index `idx_sales_shop_parent (shop_id, parent_sale_id)`. Two guarded statements (`information_schema` check + `PREPARE`), safe to re-run after a partial apply. Non-NULL marks an **add-on bill** (`docs/domain/sale-add-on-bill.md`): a new sale for extra items, always pointing at the **root** sale of the same shop (never at another add-on). No FK, by the same app-enforced, shop-scoped convention as other late columns; `createSaleAtomic()` verifies the parent (`shop_id = ? AND id = ? FOR UPDATE`, `COMPLETED`, same shop-local day, same customer) before writing it. The parent row is never updated — children are found with `WHERE shop_id = ? AND parent_sale_id = ?`.
