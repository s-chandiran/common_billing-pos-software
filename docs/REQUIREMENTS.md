# Requirements

Synthesized from the functional scope described across the product catalog, inventory, pharmacy, POS billing, payment, sales/invoice, and returns modules; the production checklist; and the README's locked-rules section. Anything not explicitly stated in source material is marked `TBD — needs confirmation`.

## System summary

An offline-first Generic Retail POS platform with Pharmacy as its first vertical, built as a modular monolith: React web client talking over HTTP to a Fastify API backed by MySQL, with business logic separated into `domain-core` (generic retail) and `domain-pharmacy` (vertical extension) packages.

## Functional requirements

### Authentication & authorization

- FR-1: Users log in with username/password; passwords are Argon2-hashed.
- FR-2: Sessions use short-lived JWT access tokens plus long-lived, hashed refresh tokens; refresh and logout are supported; a logged-out (revoked) session cannot obtain a new access token.
- FR-3: Every sensitive API mutation is gated by a named permission, enforced server-side, resolved through role → permission mapping (`SUPER_ADMIN`, `CASHIER`, `INVENTORY_MANAGER` seeded roles).
- FR-4: Shop settings (name, address, phone, GST number, drug license number, invoice prefix) are viewable and updatable by permitted users.

### Product catalog

- FR-5: Products belong to a shop and an optional category, have a name, optional SKU, a selling price in paise, an optional set of barcodes, a soft-active flag, and an optional pharmacy extension (`medicine_details`).
- FR-6: Products can be searched by barcode or free-text query, primarily for POS-time lookup.
- FR-7: Products and batches can be created and updated; products use soft delete (`is_active`) — no hard delete after transactional use.
- FR-8: Pharmacy products track batches with batch number, expiry date, purchase price, selling price, MRP, and quantity; a batch's selling price cannot exceed its MRP; expiry dates must not be in the past at creation time.
- FR-9: Pharmacy products carry a GST rate slab and, for scheduled drugs, a drug schedule classification (H/H1/X) and a prescription-required flag.

### Inventory

- FR-10: Inventory is tracked as an immutable movement ledger (`stock_movements`) with a derived current-balance projection (`inventory_balances`); every stock change creates exactly one movement in the same transaction as the balance update.
- FR-11: A product may receive exactly one opening-stock entry; a repeat attempt is rejected.
- FR-12: Stock can be adjusted in either direction (`IN`/`OUT`); an `OUT` adjustment that would drive stock negative is rejected.
- FR-13: Stock movement history is viewable per product; an inventory reconciliation check (ledger sum vs. projection) is available per product.
- FR-14: Concurrent stock changes must never allow oversell — an atomic guarded decrement (or equivalent) is required.

### Pharmacy — FEFO & expiry

- FR-15: For pharmacy sale lines, stock is allocated across batches using First-Expiry-First-Out: exclude expired batches, sort remaining eligible batches by expiry ascending, greedily consume until the requested quantity is satisfied.
- FR-16: If insufficient total quantity exists across eligible batches, the sale line is rejected with an insufficient-stock error; if stock exists only in expired batches, it is rejected as expired.
- FR-17: FEFO allocation is re-evaluated inside the sale's atomic transaction to remain correct under concurrent sales against the same batch.

### Point-of-sale billing

- FR-18: A cashier can log in, scan or search for a product, build a cart, and complete a cash sale that produces an invoice.
- FR-19: The POS cart calculates a client-side preview only; the server recalculates and is authoritative for all totals.
- FR-20: A completed sale is created via a single request that: validates products/stock, allocates FEFO for pharmacy lines, computes pricing (and GST for pharmacy invoices), validates payment total against sale total, assigns an invoice number, and records stock movements — all inside one atomic transaction.
- FR-21: A GST-compliant PDF invoice can be generated and retrieved per sale, including shop GST/address/license header fields, optional doctor/patient details, and per-line MRP/CGST/SGST breakdown.

### Payments

- FR-22: Supported payment methods in MVP are CASH, CARD, and UPI.
- FR-23: A sale's payment total must exactly equal its sale total; partial/credit payment is not supported in MVP.
- FR-24: Multiple payment rows (split tender) per sale are supported at the API level.

### Idempotency

- FR-25: Every sale-creation request carries a client-generated transaction ID. A repeated request with the same ID and identical body returns the original result without creating a second sale. A repeated request with the same ID and a different body is rejected as a conflict.

### Sales history & reporting

- FR-26: Daily sales, sales-summary-by-date-range, and inventory reports are available to permitted users.
- FR-27: TBD — needs confirmation: no API exists to list sales or fetch an individual sale by ID (only the per-sale invoice PDF route); whether this is in scope for MVP is not stated in source material.

### Returns, voids, and cancellations

- FR-28: TBD — needs confirmation / explicitly out of MVP scope per source docs: sale returns and voids are described only as a planned design (compensating stock movements, manager-permission-gated void, invoice number preservation) with no implementation. Not to be treated as a current requirement.

### Backup & recovery

- FR-29: An authorized user can trigger a database backup, which flushes WAL, copies the database file, computes a checksum, and records backup metadata.
- FR-30: A backup can be verified (checksum match + readability + a sanity data probe).
- FR-31: TBD — needs confirmation: no restore API exists; restore is a manual, documented procedure (stop app, copy verified backup over the live DB file, restart) pending an automated restore endpoint.

### Multi-shop / multi-terminal

- FR-32: The schema is shop-aware and terminal-aware even though Phase 1 operates a single shop and single terminal (`default` / `counter-1`).
- FR-33: TBD — needs confirmation: multi-counter LAN operation (multiple Electron clients against one server, terminal registration, non-localhost API host configuration) is a stated future target, not a current requirement.

## Non-functional requirements

### Data integrity

- NFR-1: All monetary values are stored and calculated as integer paise; floating-point arithmetic is prohibited for money.
- NFR-2: Foreign keys are enforced (`PRAGMA foreign_keys = ON`) on every connection; referenced business records use soft deactivation rather than hard delete.
- NFR-3: Completed sales, sale items, payments, and stock movements are immutable after creation — no update/delete API paths for them.
- NFR-4: Every critical write (sale, stock movement) executes inside a single atomic SQLite transaction (`BEGIN IMMEDIATE` for write-sensitive operations); partial commits must never occur.

### Offline-first operation

- NFR-5: Core billing (login, product search, cart, sale, payment recording, inventory update, reporting) must function with no internet connectivity, since the database and API are local to the machine.
- NFR-6: Any future cloud synchronization must be asynchronous and must never block or roll back a local sale commit.

### Security

- NFR-7: Passwords are never stored in plaintext (Argon2id); refresh tokens are never stored in plaintext (SHA-256 hash only).
- NFR-8: The API must not expose secrets, stack traces, SQL text, or filesystem paths in error responses.
- NFR-9: A boot-time `JWT_SECRET` of at least 16 characters is required; the server must not otherwise start.
- NFR-10: TBD — needs confirmation on current enforcement status: rate limiting on login and account lockout after repeated failures are stated hardening goals, not confirmed as implemented.

### Performance & scale

- NFR-11: The system should comfortably support on the order of 50,000 SKUs and ~2,000 sales/day on typical POS hardware, with barcode lookup feeling immediate — stated as a design target in source material, not verified by a documented load test.

### Reliability & recoverability

- NFR-12: A crash at any point during a critical operation (sale, inventory adjustment, backup, restore, migration) must leave the database in a fully valid state after restart — never partially committed.
- NFR-13: Database backups must be verifiable before being trusted, and a restore operation must never overwrite the live database before the candidate backup has been validated.

### Deployment & platform

- NFR-14: Primary target platform is standalone Windows, packaged as an Electron application, with the SQLite database stored outside the application install directory (`C:\ProgramData\RetailPOS\...` in production).
- NFR-15: The API binds to `127.0.0.1` by default; binding to all interfaces (`0.0.0.0`) is reserved for explicit LAN-mode deployment.

## Explicitly out of scope for current MVP (per source docs / production checklist)

- Receipt printing to physical thermal printers (design only, not implemented)
- Cash drawer hardware integration
- Sale returns / voids via any UI or API
- Multi-counter LAN deployment
- Customer search-and-pick at POS checkout (the directory, bill-time name + phone quick-add, sale ↔ customer linking and per-customer purchase history are live — see `docs/screens/customers.md`)
- Audit log writes on mutations (table exists, unused)
- Automated concurrency gate test in CI
- Automated backup restore API

## Open questions requiring a business decision (do not assume)

- Exact GST/CGST/SGST split formula and inter-state (IGST) handling — TBD — needs confirmation.
- Whether `tax_rate_basis_points` (locked schema contract) or `gst_rate_percent` (as-built) is the long-term authoritative tax representation — TBD — needs confirmation.
- Whether/how price override at POS should be permission-gated (`sales.price_override` is referenced conceptually in the architecture rules but not seeded or enforced today) — TBD — needs confirmation.
- Whether the invoice sequence should converge to yearly (`shop_id, year`, per the locked contract) or remain the as-built daily (`shop_id, sequence_date`) scheme — TBD — needs confirmation.
- Whether/how drug schedule (H/H1/X) and prescription-required should be enforced at the point of sale — TBD — needs confirmation.
