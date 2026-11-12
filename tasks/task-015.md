# Task 015 — Reorder (repeat purchase) + draft invoice-number hint

## Header block

- **Objective:** Banu Pharmacy asked for (A) extra items after billing and (B) repeat purchase found by customer or invoice number. Gap analysis showed A is already covered (cart editable until Charge; linked add-on bills after Charge, migration `067`). This task builds B: find a previous bill by invoice no./phone/name, preview its medicines at today's price/stock, load them into POS, and charge a new bill linked to the source by an audit row. Also adds the "Invoice no. assigned on Charge" hint in POS.
- **Trust zone:** AMBER — sales API surface and `createSaleAtomic()` (one extra shop-scoped read + audit row inside the existing transaction). No migration, no change to pricing/stock/payment logic.
- **Approval status:** approved — user approved the plan and `docs/domain/sale-reorder.md` (RO-1…RO-4 as proposed) on 2026-11-12. Decisions: no draft number reservation; audit-row link only; entry from Sales screen + bill detail.
- **Stage:** Implemented, built, tested and browser-verified (2026-11-12) — not reviewed.
- **Files changed:**
  - Backend: `packages/shared-validation/src/index.ts`, `packages/domain-core/src/sales/sales.types.ts`, `apps/local-server/src/infrastructure/database/repositories/sales.repository.ts`, `apps/local-server/src/application/sale-reorder.service.ts` (new), `apps/local-server/src/routes/sales.routes.ts`.
  - Web: `apps/web/src/api/pos-api.ts`, `apps/web/src/lib/reorder.ts` (new), `apps/web/src/lib/parked-bills.ts`, `apps/web/src/components/ReorderModal.tsx` (new), `apps/web/src/components/SaleDetailModal.tsx`, `apps/web/src/pages/SalesPage.tsx`, `apps/web/src/pages/PosPage.tsx`, `apps/web/src/App.tsx`.
  - Tests: `apps/local-server/src/sale-reorder.test.ts` (new), `apps/local-server/src/tenant-isolation.test.ts`, `apps/web/src/lib/reorder.test.ts` (new), `apps/web/src/lib/parked-bills.test.ts`.
  - Docs: `docs/domain/sale-reorder.md` (new), `docs/domain/OPEN_QUESTIONS.md`, `docs/API.md`, `docs/BUSINESS_RULES.md`, `docs/screens/sales.md`, `docs/screens/pos-checkout.md`, `.claude/CLAUDE.md`.
- **Git revision:** uncommitted (branch `claude/banu-pharmacy-extra-items-repeat-4dcd2b`).
- **Tests + evidence (2026-11-12):** `npm ci` (lock file unchanged); `npm run build` exit 0; `npm run typecheck` exit 0; `npm test` exit 0 (all workspaces; DB suites skipped without `DB_*`). DB-backed, against the local `retail-pos-db` scratch database `pos_test` (127.0.0.1:3311, `--no-file-parallelism`): `sale-reorder`, `sale-add-on`, `tenant-isolation`, `sales`, `sales-return`, `shift`, `reports`, `notifications`, `subscription-renewal` → 9 files, 133 tests passed. One fix during testing: `notifications.test.ts` counted the whole `notification_outbox` table but cleared it only in `afterEach`, so phone-carrying sales from earlier suites in the same run (including the new reorder phone-search test) failed its first test; it now also clears the table in `beforeAll`. Not run: the full DB suite (other files have fixed barcodes that 409 on a reused `pos_test`).

**Browser verification (2026-11-12):** ran the local API (dev, `pos_test`, port 3001) and web (Vite, port 5173) side by side in the built-in browser pane; signed in as seeded `admin`/`DEFAULT`. Sales screen shows the new **↻ Reorder** button; search by patient name ("Reorder Phone", from the test fixtures) returns matches; the preview correctly showed last-time qty 1, today's price ₹10.00, in-stock 191, ticked by default. "Load 1 item into POS" switched to POS Checkout, pre-filled the customer, showed the "Reorder of bill INV-20261112-139" banner and the "Invoice no. assigned on Charge" hint, with the line already in the cart. Registered this browser as a POS terminal (unrelated one-time step) and charged: new invoice **INV-20261112-149** issued, reorder banner cleared, cart emptied. Verified directly in `pos_test`: the new sale has `parent_sale_id = NULL` (reorder is an audit link, not a schema link) and a `SALE_REORDER_CREATED` audit row `{sourceSaleId, sourceInvoiceNumber: "INV-20261112-139"}`; the source bill is untouched (`status COMPLETED`, `total_paise 1000`, unchanged). `apps/web/.env.local` (temporary, gitignored) and the `api` entry added to `.claude/launch.json` were used for this; `.env.local` was removed afterward, `vite.config.ts` was never left modified, and the background API process was stopped at the end. Checked: the Sales-header **↻ Reorder** button (search-first path, no `saleId`). Not checked in the browser: opening Reorder from inside `SaleDetailModal` (opens straight on that bill's `saleId` — same preview component, different entry point) and printing/PDF of the reorder bill.
- **Review findings:** none yet — AMBER requires an `independent-reviewer` pass before merge.
- **Blockers:** RO-5 (per-day invoice numbering vs. Rule 46, and linked add-on treatment) is with the client's GST accountant; does not block this code.
- **Next action:** manual UI check (Sales → Reorder by phone and by invoice no. → Load into POS → Charge), then `independent-reviewer` pass (AMBER).

## Acceptance mapping (requirement doc §12)

| ID | Covered by |
|---|---|
| AT-01/02/03 | Existing POS cart (no change) + new hint |
| AT-04/05/13/17 | Existing add-on bills (`sale-add-on.test.ts`) |
| AT-06/07 | `?q=` phone match test; invoice-number search (existing) |
| AT-08/11 | `sale-reorder.test.ts` (new invoice, current price) |
| AT-09/10 | preview flags OUT_OF_STOCK (incl. expired-only via sellable qty); `addReorderLine` caps |
| AT-12 | GST resolved at Charge by the existing engine (not separately tested) |
| AT-14/15 | Existing atomic sale + FEFO locks (unchanged) |
| AT-16 | `tenant-isolation.test.ts` reorder preview + charge cases |
| AT-18 | Reorder is an ordinary sale in reports (unchanged) |
