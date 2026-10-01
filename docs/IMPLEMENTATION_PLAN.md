# Implementation Plan

Phased roadmap synthesized from the master architecture's "Implementation status (MVP)" table and the production checklist's go-live readiness items. Status reflects the source documentation set plus the migration history verified directly against `apps/local-server/src/infrastructure/database/migrations/` (up to `012_gst_invoice_fields.sql`).

## Phase 0 — Foundation (done)

- Monorepo scaffolding: `apps/web`, `apps/local-server`, `packages/domain-core`, `packages/domain-pharmacy`, `packages/shared-types`, `packages/shared-validation`, `packages/shared-utils`
- SQLite connection layer with WAL, foreign keys, busy timeout; migration runner (`_schema_migrations`)
- Seed data: default shop, default terminal, roles, permissions, admin user

## Phase 1 — Core domain (done)

| Area | Status | Notes |
|------|--------|-------|
| Auth + RBAC + sessions | Done | JWT + hashed refresh tokens, Argon2, permission middleware |
| Catalog + pharmacy batches | Done | Products, categories, barcodes, `medicine_details`, `product_batches` |
| Inventory ledger | Done | `stock_movements` + `inventory_balances` projection, opening stock, adjustments |
| Sales + FEFO + invoices | Done | Atomic sale commit, idempotency, FEFO allocation, daily invoice sequence |
| Reports + backup/verify | Done | Daily sales, sales summary, inventory report; backup create/list/verify |
| Web POS UI | Done | Login, barcode scan, cart, cash checkout |

## Phase 2 — Pharmacy compliance & GST (done, beyond original MVP scope)

Migrations `011` and `012` extended the schema significantly past what the original locked contract and per-module docs described:

- `011_pharmacy_mrp_schedule.sql` — MRP ceiling on batches (`product_batches.mrp_paise`), drug schedule classification (`medicine_details.drug_schedule`: NONE/H/H1/X)
- `012_gst_invoice_fields.sql` — shop GST number / drug license / address / phone; per-product GST rate slab; customer age/address; per-sale doctor/patient fields and MRP total; per-line batch number, expiry date, MRP, CGST/SGST rate and amount
- GST-compliant invoice PDF generation (`GET /v1/sales/:id/invoice.pdf`) — not present in the original docs set, discovered directly in route code
- QR-based stock lookup (`GET /v1/products/:id/qr`, `GET /v1/products/qr-view/:id`) — signed, time-scoped token; not present in the original docs set

This phase is functionally complete in code but was undocumented before this consolidation — see `DATABASE.md` §12 and §23 for open reconciliation items (e.g. `tax_rate_basis_points` vs. `gst_rate_percent`, IGST handling).

## Phase 3 — Production hardening (in progress / remaining)

Ordered roughly by what the production checklist and locked-rules documents flag as blocking vs. deferrable.

### Blocking for production go-live

- [ ] **Concurrency gate test** — automate the "stock=1, 10 simultaneous sales → 1 success, 9 `INSUFFICIENT_STOCK`, final stock=0" test in CI. Specified as mandatory since the original architecture contract; not yet automated.
- [ ] **Desktop idempotency fix** — stop regenerating `clientTransactionId` on every Pay click; generate once per checkout attempt and reuse it on retry.
- [ ] **Backup `integrity_check`** — wire `PRAGMA integrity_check` fully into the verify flow (currently partial).
- [ ] **Strong `JWT_SECRET` + default admin password change** — operational step per deployment, not a code change, but a hard gate before go-live.
- [ ] **Rate limiting on `/v1/auth/login`** — brute-force protection, not yet implemented.

### Recently completed

- [x] **Returns & void** — `POST /v1/sales/:id/returns` (partial/full, restocks original batch) and `POST /v1/sales/:id/void` (full reversal), both manager-gated (`sales.return`/`sales.void`), own document-number sequence (`return_sequences`) separate from the invoice sequence. Migration `018_sale_returns_voids.sql`. See `tasks/task-013.md` and `BUSINESS_RULES.md` §Returns & Cancel. **UI not built yet** — API/backend only.

### Planned, not yet started

- [ ] **Audit log writes** — `audit_logs` table exists (migration `008`) but has no writers; wire login/logout, sale creation, price override, stock adjustment, product changes, backup/restore, settings changes.
- [ ] **`sale_item_batches` join table** — converge from the current one-`sale_items`-row-per-batch-allocation model to the locked contract's many-to-many table, for cleaner multi-batch traceability.
- [ ] **Invoice sequence convergence** — decide whether to keep the as-built daily sequence or converge to the locked contract's yearly `(shop_id, year)` sequence; this is a business decision (statutory gapless-numbering requirements may apply), not a default engineering choice.
- [ ] **Receipt printing** — ESC/POS thermal printer integration from the web POS; not started.
- [ ] **Cash drawer integration** — pulse via printer kick, dependent on receipt printing work.
- [ ] **Multi-counter LAN** — terminal registration API, JWT `terminalId` propagation, non-localhost host configuration in shop settings, offline detection/retry UX.
- [x] **Customer linking** — POS quick-add resolves a customer id and `POST /v1/sales` writes it to `sales.customer_id` (shop-verified in the sale transaction); Customers → History lists a customer's bills via `GET /v1/sales?customerId=` (index from migration `033`). Remaining: search-and-pick an existing customer at the till.
- [ ] **Backup restore API** — `POST /v1/backups/:id/restore` (`backups.restore` permission already seeded and reserved); restore today is a manual documented procedure.
- [ ] **Docker packaging** — compose stack is in place; harden secrets, TLS, and production image size.
- [ ] **Price-override permission** — decide on and enforce a dedicated permission (e.g. `sales.price_override`) for client-supplied `unitPricePaise`, per the architecture's stated intent; not currently gated beyond `sales.create`.

### Deferred by design (documented, not a gap)

- Multi-role users via a `user_roles` join table — direct single-role FK is sufficient for current needs
- Weighted/decimal inventory quantities (future grocery vertical)
- Product variants (future fashion vertical)
- Serial numbers / warranties (future electronics vertical)
- Outbox-pattern cloud sync — architecture is designed to accommodate it later without rewriting domain logic, but no cloud sync work has started

## Go-live checklist (from the production checklist, condensed)

**Infrastructure:** Windows PC meeting minimum spec, UPS, strong `JWT_SECRET`, admin password changed, `DATABASE_PATH` on local SSD (not network drive), `BACKUP_DIR` configured and writable.

**Data setup:** shop name / invoice prefix verified, products imported with correct barcodes, opening stock recorded for all sellable items, pharmacy batches with correct expiry dates, barcode scan tested on high-volume SKUs.

**Functional smoke tests:** cashier login, barcode search, complete cash sale with invoice number generated, stock decrease verified, daily sales report matches the test sale, backup create + verify passes, idempotent retry returns the same invoice.

**Security:** `.env` not accessible to cashier users, CORS not open in production, API not exposed to the public internet.

**Hardware:** barcode scanner paired and tested; receipt printer and cash drawer checks apply once those features ship.

**Operations:** end-of-day backup procedure documented for staff, manager trained on the daily sales report, support contact identified, rollback plan (restore from verified backup) documented.

**Monitoring:** `GET /health` checked after restart, log file location known, disk space alert configured for the data partition.

## Known MVP limitations to communicate to staff at go-live

- Cash payment only in the desktop UI (API supports CARD/UPI and split tender, not yet wired to UI)
- No sale returns / voids UI (API only — `POST /v1/sales/:id/returns`, `POST /v1/sales/:id/void`)
- No receipt printing yet (GST invoice PDF is available via API/on-screen, but not thermal receipt printing)
- No multi-counter LAN yet
- No customer accounts in the UI
