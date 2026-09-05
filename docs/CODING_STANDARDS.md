# Coding Standards

**Source:** this document preserves `CURSOR_DEVELOPMENT_RULES.md` (the "Cursor Development Rules" engineering contract, v1.0, LOCKED, 122 rules) faithfully, reorganized under topic headings instead of a flat numbered list, plus a testing-conventions section merged from `18_TESTING_STRATEGY.md`. Original rule numbers are kept in parentheses for traceability.

**Project:** Retail POS Platform · **Backend:** Node.js + Fastify + TypeScript · **Frontend:** React + Vite + TypeScript · **Database:** SQLite + Drizzle ORM · **Package manager:** pnpm

This document is descriptive of what this codebase's engineering contract requires — it is written for any AI or human contributor, not only Cursor specifically.

## 1. Priority & workflow (§1–2, §61–64, §97–101)

Before changing code, understand: Architecture → Domain rules → Database rules → API contract → Implementation → Tests. Never implement first and design later. If a request conflicts with the architecture: **stop**, explain the conflict, suggest the safest alternative, and wait for approval before making an architectural change — do not silently redesign the system.

Standard workflow per task: understand request → search existing code → identify affected modules → read relevant architecture docs → propose implementation → implement the smallest correct change → run targeted tests → typecheck → lint → run relevant integration tests → review for architecture violations → summarize changes. Do not modify unrelated files.

Before editing a file, search for the existing symbol/function/type/API endpoint/database table/related tests — do not assume the code structure. Before creating a table, search the existing schema and domain requirements; propose a schema change rather than silently adding tables. Before adding an endpoint, search existing routes/docs/frontend usage; document new endpoints. If a requirement is unclear (tax order, discount behavior, refund behavior, rounding, credit sales, partial payment, expiry tolerance, etc.), do not guess — mark it `BUSINESS DECISION REQUIRED` and ask.

Relevant docs by task area: database work → `DATABASE.md`; API work → `README.md`, `packages/shared-validation`, `BUSINESS_RULES.md` § Error Handling; Electron → `BUSINESS_RULES.md` § POS Billing, § Security, `ARCHITECTURE.md` § Deployment; pharmacy → `BUSINESS_RULES.md` § Pharmacy Module, § Sales & Invoice, § Inventory Ledger.

## 2. Locked architecture & dependency direction (§3–4, §12, §72–73)

```
Windows Electron → React UI → HTTP localhost → Fastify API
   → Application Services → Domain Logic → Repository Interfaces → SQLite Infrastructure
```

Business logic must not depend on Electron, React, browser APIs, Fastify request/response objects, or SQLite-specific APIs. Allowed dependency direction: `React → API client → Fastify → Application Service → Domain → Repository Interface → Infrastructure`. Never: `Domain → React/Electron/Fastify/SQLite`, or `React/Electron → SQLite` directly.

Database access happens only through `apps/local-server/src/infrastructure/database/` or repository implementations — never `db.select(...)` inside React, Electron, a controller, or a domain entity. Business services depend on repository interfaces (e.g. `ProductRepository.findById/findByBarcode`), never directly on Drizzle/SQLite/`better-sqlite3`. SQLite-specific code (`BEGIN IMMEDIATE`, `PRAGMA` statements, backup, connection, locking) stays inside `infrastructure/database`.

## 3. Generic POS core vs. verticals (§5–6)

The platform is a **Generic Retail POS** with business-specific extensions, not a pharmacy-only app. Generic core: catalog, products, categories, barcodes, customers, inventory, sales, payments, pricing, tax, users, roles, permissions, audit, reports, backup. Pharmacy extension: `medicine_details`, `product_batches`, expiry, FEFO, prescription rules. Do not put pharmacy-specific fields into generic tables without a strong architectural reason. Future verticals (grocery, fashion, electronics, restaurant) should use a Domain Policy / Extension / Strategy / Rule Provider pattern rather than branching generic sales logic on business type.

## 4. Layer responsibilities (§7–11, §53)

**React:** display, interaction, local UI state, form state, navigation, API calls, loading/error presentation. Must NOT decide tax, FEFO, stock availability, invoice numbers, sale totals, permission authorization, inventory movement, or idempotency. UI may show calculated previews; the backend remains authoritative.

**Electron main:** window management, app lifecycle, server startup/shutdown, safe IPC, printer integration, app paths, updater. Must NOT calculate totals, update stock, generate invoices, perform FEFO, write business SQL, validate permissions, or create sales.

**Controllers:** thin — HTTP parse → validate → authenticate/authorize → call service → map response. Must NOT contain tax calculation, stock manipulation, FEFO, invoice generation, business decisions, or database transaction orchestration.

**Services** (`sales.service.ts`, `inventory.service.ts`, `auth.service.ts`, `pricing.service.ts`, `pharmacy/fefo.service.ts`, etc.): business validation, business decisions, transaction boundaries, domain orchestration.

**Repositories:** SELECT/INSERT/UPDATE/DELETE/UPSERT when allowed by the business lifecycle. Must NOT decide whether a sale is valid, whether stock is sufficient, whether a batch is expired, whether FEFO applies, whether a discount is allowed, or whether a user has business permission.

## 5. SQLite & transactions (§13–15, §19–21)

Mandatory on every connection: `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`. Recommended: `PRAGMA synchronous = NORMAL;`. Do not remove these without architectural approval.

Sales and inventory writes must use `BEGIN IMMEDIATE` — never casually replace with `BEGIN`/`BEGIN DEFERRED` for critical inventory operations, because SQLite serializes writers and the app must acquire the write lock before critical stock decisions.

A sale is atomic: idempotency → product validation → pricing → FEFO → stock validation → invoice number → sale → sale items → payments → stock updates → stock movements → audit → idempotency completed, then `COMMIT`; any failure → `ROLLBACK`. Never allow "sale exists but stock not updated" or "stock reduced but sale doesn't exist".

Never rely on `SELECT` then `UPDATE` for stock changes — use a guarded atomic update and check affected rows:

```sql
UPDATE inventory_balances SET quantity = quantity - ?
WHERE shop_id = ? AND product_id = ? AND quantity >= ?;
```

1 row changed → success; 0 rows → insufficient/concurrent stock condition.

## 6. Money, quantity, and inventory rules (§16–21)

All authoritative financial calculations use integer paise (`amountPaise: number`, e.g. `₹125.50 → 12550`). Never use floating-point arithmetic for money (`0.1 + 0.2` class bugs). Conversions/formatting live in `money.ts`. API monetary fields must be explicitly unit-named: `unitPricePaise`, `discountPaise`, `taxPaise`, `totalPaise`, `amountPaise` — never bare `price`/`amount`/`total`.

MVP pharmacy quantities are integer units (`1`, `5`, `10` valid; `0`, `-1`, `1.5` invalid). Do not introduce decimal inventory quantities unless a future business extension explicitly requires it.

Authoritative history: `stock_movements`. Fast-read projection: `inventory_balances`. Every inventory change must create a movement — never `UPDATE inventory_balances` without a corresponding movement in the same transaction. Completed stock movements are never updated or deleted; correct mistakes with a new offsetting movement.

## 7. Pharmacy FEFO (§22–23)

FEFO = First Expiry, First Out: exclude expired batches → sort by `expiry_date ASC` → consume earliest expiry first → continue until requested quantity is fulfilled. Expired batches must never be sold. FEFO logic belongs in `packages/domain-pharmacy/fefo/`; avoid large `if (businessType === "PHARMACY")` blocks inside generic sales code — prefer a clean extension/policy boundary.

## 8. Idempotency & invoices (§24–27)

Every sale request requires a unique `clientTransactionId`. Same ID + same request hash + `COMPLETED` → return the original sale response, never create a second sale. Same ID + different request → `409 CONFLICT`. The frontend must generate the ID **once per checkout attempt** and keep it across retries — never regenerate it on every Pay click (this is a known current gap in the desktop app, see `DATABASE.md` §14).

Invoice numbers are generated by the backend only — never in React or Electron. Sequences must be transaction-safe; uniqueness is `UNIQUE(shop_id, invoice_number)`.

Completed sales must not be edited directly — no `PUT`/`DELETE /sales/:id`. Corrections use return/refund/void/adjustment through explicit business operations (planned, see `BUSINESS_RULES.md` § Returns & Cancel).

## 9. Authentication, sessions & authorization (§28–33)

Passwords use Argon2 hashing — never plaintext, MD5, SHA-1, or plain SHA-256. Never log passwords, access tokens, refresh tokens, or session tokens.

JWT access tokens are short-lived; persistent session state lives in `sessions`. Refresh tokens are stored as hashes. Logout revokes the session; a revoked refresh token must never produce a new access token.

Authentication answers "who are you?"; authorization answers "are you allowed to do this?". Every sensitive mutation needs a permission (`products.create`, `products.update`, `inventory.adjust`, `sales.create`, `reports.view`, `backup.create`, `backup.restore`, `users.manage`, etc.) — never rely on UI hiding; the API must enforce permissions.

Standalone server binds to `127.0.0.1`; do not bind `0.0.0.0` unless LAN mode is explicitly enabled. Minimum rate limits: login 5 req/min/IP, sales 30 req/min/user — configurable, not hardcoded per route file.

## 10. Validation & API contract (§33–35, §46, §74)

Every external request is validated with Zod; shared validation lives in `packages/shared-validation/`. Never trust React validation as the security boundary — the backend validates again.

All non-2xx responses follow the standard error envelope (`success: false`, `error.code`, `error.message`, `requestId`). Never expose stack traces, SQL statements, password info, filesystem paths, or internal secrets in production responses. Use stable machine-readable error codes (`INVALID_CREDENTIALS`, `FORBIDDEN`, `PRODUCT_NOT_FOUND`, `INSUFFICIENT_STOCK`, `BATCH_EXPIRED`, `BATCH_NOT_FOUND`, `INVALID_PAYMENT`, `DUPLICATE_TRANSACTION`, `IDEMPOTENCY_CONFLICT`, `DATABASE_ERROR`, `BACKUP_FAILED`, `RESTORE_FAILED`, ...) — frontend logic should switch on `error.code`, not parse messages.

Current API is `/v1`. Do not break existing contracts casually — breaking changes require a new version (`/v2`). Before changing an API, search frontend usage, tests, documentation, and shared types, and determine backward-compatible vs. breaking.

## 11. Logging (§36–37)

Structured logging via Pino. Every request carries `requestId`; useful fields: `timestamp, requestId, userId, shopId, terminalId, route, method, statusCode, duration`. Never log passwords, JWTs, refresh tokens, card numbers, CVV, or other sensitive credentials. Use levels `debug/info/warn/error/fatal` through the central logger — no `console.log()` in production application code.

## 12. Migrations, backup & restore (§38–41)

All schema changes are migrations; never manually modify production databases; never rewrite an already-released migration — create a new one. Avoid destructive operations (`DROP TABLE/COLUMN`, `DELETE`) in a migration unless explicitly required, and always precede destructive migrations with a verified backup.

Backup must never be a naive `copyFile` while SQLite is actively writing — use a consistent SQLite backup mechanism, and every backup must be verified (`PRAGMA integrity_check` + a readable business-data query).

Restore sequence: authenticate admin → create safety backup → stop writes → validate backup → `integrity_check` → replace DB → reopen → health check → resume. If verification fails: **do not restore**.

## 13. Electron security & IPC (§42–44)

`contextIsolation: true`, `nodeIntegration: false`. Use a preload bridge exposing only minimal, typed, validated, explicit APIs (`window.pos.printReceipt(...)`, `window.pos.getAppVersion(...)`) — never `window.require(...)` from React, never expose the entire Node.js process, never expose arbitrary `executeSQL()`/`executeCommand()`/`readFile(path)` to renderer code.

Filesystem layout: database `C:\ProgramData\RetailPOS\database\`, backups `C:\ProgramData\RetailPOS\backups\`, logs `C:\ProgramData\RetailPOS\logs\`, exports `C:\ProgramData\RetailPOS\exports\`. Never store the production database inside `Program Files`, the Electron installation directory, or the project directory.

## 14. Printer rule (§45)

Printing is not part of the sale transaction: `POST /sales` commits → returns success → then print. If the printer fails, the sale remains a success and print is marked failed — never roll back a sale because of a printer failure.

## 15. TypeScript, async & dependency hygiene (§47–51)

Strict mode (`"strict": true`). Avoid `any`; prefer `unknown` with narrowing; avoid `as any` as a shortcut. Always handle promise errors/timeouts/cancellation — no unhandled promises.

Before adding a package: check whether existing dependencies already solve the problem, check maintenance/activity, security/reputation, bundle/runtime impact, license compatibility, and be able to explain why the dependency is necessary. Before creating a new utility, search the repo and reuse existing ones — common utilities live in `packages/shared-utils/`.

Shared package boundaries:
- `shared-types` — DTOs, enums, API contracts, common types
- `shared-validation` — Zod schemas, request validation, shared constraints
- `shared-utils` — money, date utilities, invoice formatting, IDs, common pure functions

Keep shared packages free of Electron, Fastify, SQLite, DOM, and React.

## 16. Testing discipline (§52–59)

Every business rule needs tests: unit, integration, database, concurrency, idempotency. Critical sales behavior must never rely only on manual testing. Before changing critical business logic: run existing tests → make the change → run targeted tests → run the full suite.

Mandatory sales tests: successful sale, insufficient stock, expired batch, FEFO, multiple batch allocation, duplicate transaction, idempotency conflict, payment mismatch, tax calculation, discount calculation, invoice sequence, transaction rollback, concurrent sales.

Mandatory inventory tests: opening stock, adjustment in, adjustment out, sale deduction, reconciliation, negative-stock protection, concurrent deduction.

Mandatory authentication tests: valid login, invalid password, inactive user, session creation, refresh, logout, revoked refresh token, expired refresh token, permission denied, authorized operation.

**Concurrency gate (mandatory, build-failing if violated):** stock=1, 10 simultaneous sales → expect 1 success, 9 `INSUFFICIENT_STOCK`, final stock = 0. Any negative stock fails the build.

**Idempotency gate:** same request twice with the same `clientTransactionId` → one sale, one invoice, identical response/sale ID; same ID with a different body → `409 CONFLICT`.

**Reconciliation gate:** after every inventory integration test, `SUM(stock_movements) == inventory_balances.quantity`, else fail.

## 17. Testing conventions (as-built, merged from prior `18_TESTING_STRATEGY.md`)

### Pyramid

```
        ┌─────────┐
        │  E2E    │  Integration tests (local-server inject)
        ├─────────┤
        │ Service │  domain-core / domain-pharmacy unit tests
        ├─────────┤
        │  Utils  │  money, cart pure functions
        └─────────┘
```

### Test runner

**Vitest** across all packages. Run: `npx pnpm@9.15.0 test` (or `pnpm test` from repo root, filtered per package as needed). Test count as of the last recorded snapshot (Day 7 of the original build log): 55 tests — treat as historical, not authoritative; verify current count by running the suite.

### Package breakdown (historical snapshot)

| Package | Tests (last recorded) | Focus |
|---------|-------|-------|
| `shared-utils` | 5 | `toPaise`, `formatPaise`, arithmetic |
| `domain-core` | 13 | auth, inventory, sales, reports services |
| `domain-pharmacy` | 6 | FEFO, expiry |
| `local-server` | 28 | HTTP vertical slices (inject Fastify) |
| `web` | 3 | cart pure functions |

### Integration test pattern

```typescript
beforeAll(async () => {
  tempDir = mkdtempSync(...);
  process.env.DATABASE_PATH = join(tempDir, 'test.db');
  process.env.JWT_SECRET = 'test-jwt-secret-min-16-chars';
  const built = await buildApp();
  app = built.app;
  await app.ready();
  // login → accessToken
});

afterAll(async () => {
  await app.close();
  rmSync(tempDir, { recursive: true });
});
```

Each test file gets an isolated SQLite database.

### What to test for new features

| Layer | Test type |
|-------|-----------|
| Money math | Unit — integer paise edge cases |
| Business rules | Unit — `DomainService` with mocked repos |
| FEFO / expiry | Unit — `domain-pharmacy` |
| API contract | Integration — status codes, error codes, idempotency |
| Stock integrity | Integration — reconcile after operations |

### Known gaps

| Area | Gap |
|------|-----|
| Electron E2E | No Playwright/Spectron tests |
| Load testing | No concurrent sale stress test (the concurrency gate above is specified but not yet automated — see `DATABASE.md` §15) |
| Desktop UI | Manual QA only |

### CI recommendation

```yaml
- run: npx pnpm@9.15.0 install
- run: npx pnpm@9.15.0 build
- run: npx pnpm@9.15.0 test
```

Verify the Node version pinned in CI matches `.claude/CLAUDE.md`.

## 18. Naming, comments, TODOs, documentation, git (§89–96, §102–106)

Database: `snake_case`. TypeScript: `camelCase`. Classes/types: `PascalCase`. Constants: `UPPER_SNAKE_CASE`. Files: `kebab-case` unless tooling requires otherwise. Avoid magic strings — prefer centralized constants/enums (`SaleStatus`, `PaymentMethod`, `MovementType`, `PermissionCode`, `BusinessType`).

Comments explain *why*, constraints, business rules, and non-obvious behavior — not what the code obviously does. TODOs must be specific and actionable (`TODO(phase-2): Implement SALE_RETURN movement workflow.`), never vague (`TODO fix later`); a TODO that affects production correctness is not acceptable to leave unresolved.

Update documentation when changing API contract, database schema, business rules, deployment, security, or architecture — documentation should describe the current system, not the old design.

Before committing: `git status`, `git diff`, tests, typecheck, lint. Never commit database files, logs, backups, `.env`, secrets, `node_modules`, or build artifacts unless explicitly required. Prefer focused commit messages (`feat(db): add inventory schema`, `fix(pharmacy): reject expired batches`) over vague ones (`changes`, `final`, `fix everything`).

Rounding must be deterministic and centralized in `packages/shared-utils/src/money.ts`; every service uses the same rules. Tax calculation belongs to the backend only, using shop settings, computed by one authoritative utility/service — never duplicated independently in React, `sales.service`, reports, or the receipt renderer. Discount authorization is a permission/business rule decided server-side, never trusted from a client-supplied flag. The price used by a completed sale is stored in `sale_items.unit_price_paise` — historical sales must never be reconstructed from the current product configuration.

## 19. Performance & scale targets (§80–83)

Product lookup (barcode/name/SKU) must use appropriate indexes — never load all SKUs into React to filter client-side; use `GET /products/search?q=...` with server-side filtering. Paginate large datasets (products, sales, stock movements, audit logs, customers). Avoid N+1 queries — use joins/batching, verified with realistic datasets.

Phase 1 performance target: comfortably support 50,000 SKUs and ~2,000 sales/day, with barcode lookup feeling immediate on normal POS hardware. Measure before optimizing.

## 20. No premature complexity (§65–71)

Do not silently change SQLite → PostgreSQL, Fastify → Express, React → another framework, Electron → Tauri, Drizzle → another ORM, or pnpm → npm without an explicit request. Do not introduce Redis, Kafka, RabbitMQ, Elasticsearch, microservices, or Kubernetes for Phase 1 — current scale (1 machine, 1 writer, ~50k SKUs, ~2k sales/day) doesn't need them. Phase 1 remains a modular monolith (modules separated in code, not as separate network services).

Core billing must work fully offline — no mandatory cloud API, external auth, online product lookup, or remote payment service in the core sale workflow. Future cloud sync must be asynchronous (local commit → success to cashier → outbox → cloud sync), never blocking the local commit on a network call. A future LAN mode must reuse the same domain logic, API, database abstractions, and business rules — only deployment/configuration changes.

## 21. Security review triggers & path safety (§84–87)

Changes to authentication, authorization, Electron IPC, backup/restore, or sales require review of: input validation, authorization, secret handling, logging, SQL injection, path traversal, race conditions, transaction rollback, error leakage.

Never trust a user-provided filesystem path, especially for backup/restore/export/upload/printing — restrict file operations to approved directories and prevent `..\..\` traversal. Only accept backup files that are inside the approved backup directory, have an allowed extension, pass `integrity_check`, are readable, and match the expected schema — never blindly restore an arbitrary file.

## 22. Definition of done & critical-file review (§60, §116–119)

A change is not complete merely because it compiles: code written → TypeScript passes → lint passes → tests pass → architecture verified → security verified → migration verified if applicable → documentation updated if needed. Before declaring a module complete, consider happy path + failure path + concurrency + rollback + authorization + validation + logging + recovery.

Files requiring extra-careful review before merge: `sales.service.ts`, `build-sale-commit.ts`, `inventory.service.ts`, `domain-pharmacy/fefo.ts`, `auth.service.ts`, session service, database connection, migration code, `backup.service.ts`, restore service, Electron preload, Electron main (server-manager). Do not blindly accept AI-generated code in these files — ask: does this change business logic, bypass authorization, bypass a transaction, risk duplicate sales, risk negative stock, risk losing money, risk exposing secrets, risk breaking offline mode or future LAN mode?

## 23. Stop conditions (§119)

Stop and ask for explicit approval before: database schema redesign, an API breaking change, authentication/authorization redesign, changing the database engine/framework/package manager/Electron architecture/transaction model, removing an integrity constraint, removing audit logging, or disabling offline capability.

## 24. Final golden rules (§120)

1. Correctness over speed.
2. Data integrity over UI convenience.
3. Backend is authoritative.
4. Database constraints are mandatory safety nets.
5. Business logic stays out of React and Electron.
6. Inventory changes always create movements.
7. Completed sales are immutable.
8. Money is integer paise.
9. Sales are atomic transactions.
10. Idempotency prevents duplicate billing.
11. FEFO prevents incorrect pharmacy batch allocation.
12. Expired medicines cannot be sold.
13. Authentication is not authorization.
14. Never trust frontend validation.
15. Never log secrets.
16. Never silently change architecture.
17. Never invent unspecified business rules.
18. Never modify production schema manually.
19. Every critical rule requires automated tests.
20. Offline billing must always work without internet.
21. Generic POS core must remain independent of pharmacy-specific behavior.
22. SQLite-specific behavior must remain inside infrastructure.
23. Future LAN/cloud functionality must not require rewriting domain rules.
24. Production readiness means failure paths are tested, not only happy paths.
25. If unsure, stop, inspect the existing architecture, and ask rather than guessing.

## 25. Task completion report template (§121)

```text
## Implementation Summary

### Changed
- ...

### Files
- ...

### Database Changes
- None / migration details

### API Changes
- None / endpoint details

### Tests
- ...

### Validation
- TypeScript: PASS/FAIL
- ESLint: PASS/FAIL
- Unit tests: PASS/FAIL
- Integration tests: PASS/FAIL

### Architecture Check
- Business logic remains outside Electron/React: PASS
- Repository boundary preserved: PASS
- Transaction rules preserved: PASS
- Security rules preserved: PASS

### Risks
- ...

### Follow-up
- ...
```

## 26. Final instruction (§122)

> Optimize for producing the smallest amount of correct, tested, maintainable, production-grade code that follows the locked architecture — not for producing the most code. If a simpler implementation satisfies the requirement without violating the architecture, prefer it. If a shortcut risks money, inventory, authentication, authorization, data integrity, or offline billing, do not take the shortcut. **Production correctness is more important than implementation speed.**
