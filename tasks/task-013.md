# Task 013 — Sale returns & void

> Numbering note: no `task-001`–`task-012` exist yet (`tasks/` was empty scaffolding before this file). Created as `task-013` per explicit request; renumber/backfill earlier tasks separately if the sequential convention needs to be made whole.

## Status: Backend + UI implemented

Migration `018_sale_returns_voids.sql`, domain-core (`buildReturnCommit`, `SalesService.returnSale`/`voidSale`), repository (`SqliteSalesRepository.returnSaleAtomic`/`voidSaleAtomic`), routes (`POST /v1/sales/:id/returns`, `POST /v1/sales/:id/void`), and permissions (`sales.return`, `sales.void`) are done — see `docs/BUSINESS_RULES.md` §Returns & Cancel and `docs/API.md` §Sales for the as-built shapes.

**UI now built** on the Sales screen (`apps/web/src/pages/SalesPage.tsx` row actions + new `apps/web/src/components/ReturnModal.tsx`) — see `docs/screens/sales.md` § Returns and void. `CASHIER` now holds both permissions (migration `051_cashier_return_void_permissions.sql`, since the originally manager-only restriction above was revisited: a cashier needs to process a return/void without a SUPER_ADMIN logging in for them).

**Correctness fixes made alongside the UI** (found while tracing the backend to build the UI on top of it, not part of the original task):
- `build-return-commit.ts`: several lines in one request targeting the same `saleItemId` are now summed before the over-return check, instead of validated independently (closes a request that could return a line twice past what's left).
- `build-return-commit.ts`: refund proration (`lineTotalPaise`/`cgstPaise`/`sgstPaise`/`mrpPaise`) now floors every chunk except the one completing the line, which gets the exact remainder — so several partial returns on one line always sum back to the original amount exactly, never off by a paisa from compounding `Math.round` error.
- `sales.repository.ts` `voidSaleAtomic`: now refuses with `409 CONFLICT` if the sale already has any return (previously only checked `sales.status`, which stays `COMPLETED` after a partial return — void could double-reverse stock/refund on top of what the return already did).

Files touched: `packages/domain-core/src/sales/{sales.types.ts,build-return-commit.ts}`,
`apps/local-server/src/infrastructure/database/repositories/sales.repository.ts`,
`apps/local-server/src/infrastructure/database/seed.ts`,
`apps/local-server/src/infrastructure/database/migrations/051_cashier_return_void_permissions.sql`,
`apps/web/src/api/pos-api.ts`, `apps/web/src/components/{ReturnModal,SaleDetailModal}.tsx`,
`apps/web/src/pages/SalesPage.tsx`, `apps/local-server/src/sales-return.test.ts` (new),
`docs/{screens/sales.md,BUSINESS_RULES.md}`.

**Not verified in this change** (per this session's operating instructions — implement only, run/test on explicit request): the new `sales-return.test.ts` suite has not been executed, nor has `npm run build`/`typecheck`, nor has the UI been exercised in a browser. Run these before relying on it.

## Why

Flagged as a **planned, not started** gap in [docs/IMPLEMENTATION_PLAN.md](../docs/IMPLEMENTATION_PLAN.md) (Phase 3, "Planned, not yet started"). There is currently no way to reverse or cancel a completed sale anywhere in the system — not in the API, not in the web POS. `docs/DATABASE.md:20` states completed sales are immutable by design and corrections must happen through dedicated return/void records, but that module doesn't exist yet.

## What already exists (do not re-derive, just wire up)

- `SaleStatus` type already includes `'CANCELLED' | 'VOID'` alongside `'COMPLETED'` — [packages/shared-types/src/index.ts:24](../packages/shared-types/src/index.ts).
- `MovementType` enum already includes `'SALE_RETURN'` — [packages/shared-types/src/index.ts:13](../packages/shared-types/src/index.ts). It is currently unused by any service (`docs/DATABASE.md:295` confirms only `OPENING_STOCK`, `ADJUSTMENT_IN`, `ADJUSTMENT_OUT`, `SALE` are wired into MVP APIs).
- Proposed shape already sketched in [docs/BUSINESS_RULES.md:263](../docs/BUSINESS_RULES.md): `POST /v1/sales/:id/returns`, creating compensating `stock_movements` rows with `movement_type = 'SALE_RETURN'`, linked to the original sale via `reference_id`.
- Existing patterns to follow: sale creation flow in `apps/local-server/src/application` + `apps/local-server/src/infrastructure/database/repositories/sales.repository.ts`, atomic transaction helper `runInTransaction` (see `apps/local-server/src/infrastructure/database/connection.ts`), permission seeding pattern in `apps/local-server/src/infrastructure/database/seed.ts` (`ALL_PERMISSIONS` array + `ROLES[].permissions`), migration file numbering (latest is `017_shop_logo.sql` in `apps/local-server/src/infrastructure/database/migrations/` — next migration is `018_...`).

## Decisions (resolved — supersedes the open questions previously listed here)

1. **FEFO reverse-allocation** — returned stock goes back to the **exact original batch(es)** it was sold from, tracked via the per-line batch number already stored on `sale_items`. Preserves batch/expiry traceability for pharmacy compliance. Supersedes the `TBD` in `docs/BUSINESS_RULES.md:263`; update that doc when this ships.
2. **Void vs. return — two separate endpoints**:
   - `POST /v1/sales/:id/void` — same-day/pre-settlement reversal, cancels the sale outright, no partial support, sets `status = 'VOID'`.
   - `POST /v1/sales/:id/returns` — post-sale, partial-or-full, stock-returning reversal; creates `SALE_RETURN` movements and sets `status = 'CANCELLED'` (or leaves `COMPLETED` with a linked return record if fully-partial — confirm status semantics for partial returns during implementation, since `SaleStatus` only has one non-COMPLETED "reversed" value each for void/cancel and a partially-returned sale is still substantively completed).
   - Both map to the existing `SaleStatus` values (`VOID`, `CANCELLED`) already in `packages/shared-types/src/index.ts:24`.
3. **Partial returns — supported.** Request accepts a list of `{ saleItemId, quantity }` to return; matches the per-line `reference_id` linkage implied by `docs/BUSINESS_RULES.md:263`.
4. **Invoice numbering — own sequence, references original.** The return/void gets its own document number (credit-note-style sequence, separate counter from the sales invoice sequence) plus a foreign key to the original sale's invoice number. The original invoice sequence is never touched, so statutory gapless-numbering on sales invoices is preserved while the return still has its own traceable document ID.

## Scope (vertical slice: DB → domain → API → UI)

- **Migration**: new tables — `sale_returns` (header: id, sale_id, return_number/sequence, status, reason, created_by, created_at) + `sale_return_items` (sale_return_id, sale_item_id, batch reference, quantity returned) for partial-return line tracking; a separate `sale_voids` header table (or a `voided_at`/`voided_by`/`void_reason` column set on `sales` plus its own number sequence) for the void path since it's a distinct concept from returns. A new sequence counter table/column for the credit-note-style return/void document number, independent of the existing sales invoice sequence. Follow the existing migration style in `apps/local-server/src/infrastructure/database/migrations/` (next file is `018_...`).
- **Domain**: return/void logic in `packages/domain-core` (or wherever `sales.types.ts`/sale logic currently lives) — reverse-allocate returned quantity to the *original* batch(es) per line, using the batch number already stored on `sale_items`.
- **Repository/service**: `apps/local-server/src/infrastructure/database/repositories/sales.repository.ts` + a service in `apps/local-server/src/application/`, using `runInTransaction` for atomicity (return/void + compensating stock movement(s) + status change + document-number allocation must commit together, same discipline as the original sale commit).
- **Routes** (two, in `apps/local-server/src/routes/sales.routes.ts`):
  - `POST /v1/sales/:id/void` — full reversal, `status = 'VOID'`, no stock movement if stock was never decremented for that sale (confirm this holds — if stock is always decremented at sale time, void still needs a compensating movement).
  - `POST /v1/sales/:id/returns` — accepts `{ items: [{ saleItemId, quantity }] }`, partial-or-full, `SALE_RETURN` stock movements per original batch, own return-document number referencing the original invoice number.
- **Permission**: new permission codes `sales.void` and `sales.return`, added to `ALL_PERMISSIONS` and restricted to manager-level roles only in `apps/local-server/src/infrastructure/database/seed.ts` — do not reuse generic `sales.create`.
- **UI**: return/void action in the web POS (`apps/web/src`) — currently no UI entry point exists for this at all.
- **Docs**: update `docs/DATABASE.md`, `docs/API.md`, `docs/BUSINESS_RULES.md`, and the "Planned, not yet started" line item in `docs/IMPLEMENTATION_PLAN.md` once shipped.

## Acceptance criteria

- A completed sale can be returned, fully or partially (subset of `{saleItemId, quantity}`), by a permitted (`sales.return`) role, producing `SALE_RETURN` stock movement(s) that correctly increase `inventory_balances` for the **original batch(es)** the line items were sold from.
- A sale can be voided outright by a permitted (`sales.void`) role, setting `status = 'VOID'`.
- Both return and void get their own document number from a dedicated sequence, separate from and non-disruptive to the sales invoice sequence, while storing a reference back to the original sale's invoice number.
- Original sale record remains immutable (no `UPDATE`/`DELETE` on `sales`/`sale_items`); return and void are new, linked records.
- Both endpoints are permission-gated via dedicated codes (`sales.return`, `sales.void`), not generic `sales.create`.
- Return/void endpoints are idempotent under retry (matches the idempotency discipline used for sale creation — money/stock correctness under retry is a locked engineering contract per `docs/CODING_STANDARDS.md`).
- Concurrency-safe: a return running concurrently with another sale/return against the same batch doesn't corrupt `inventory_balances` (same class of guarantee as the existing sale-commit concurrency gate).
- Over-return is rejected: cannot return more quantity than was sold (net of any prior returns) on a given `saleItemId`.
- Test coverage mirrors `apps/local-server/src/sales.test.ts` conventions.
