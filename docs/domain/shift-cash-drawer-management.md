# Domain: Shift & cash-drawer management

Status: **RESOLVED — implemented.** Opening a shift stays optional. Expected cash includes in-window returns and voids (see §12).

Role answering: Business Analyst (Claude), per `D:\software-factory\plan.md` §6 template.

Reference: a competitor open-source POS, NodeDR POS (`D:\projects\nodedr-pos-master`), has `Shift`/`ShiftMovement` Prisma models and a `shifts.js` route file. **INFERRED only** — I read the model/route *names*, not their bodies, so the specifics below (what counts as a movement, reconciliation math) are proposals grounded in this app's own schema, not a port of NodeDR's actual logic.

## 1. Actor

- **Cashier** — opens a shift at the start of their counter time, records any cash-drawer movement during it (e.g. adding float, removing cash to the safe), and closes the shift at the end. OBSERVED pattern from how cashiers already operate POS Checkout (`sales.create` permission).
- **Shop Super Admin** — reviews/reconciles shifts, can force-close a shift left open (mirrors the existing `POST /v1/users/:id/force-logout` recovery pattern for stuck sessions). ASSUMED — no existing permission covers this; see Open Question 3.
- **Vendor-admin** — out of scope; shift data is shop-local like sales, not a vendor-portal concern. ASSUMED by analogy with every other shop-scoped entity.

## 2. Business goal

Give a pharmacy counter an auditable record of **how much cash should be in the drawer** at any point, separate from the existing sales/payments ledger: a cashier declares an opening cash float, the system tracks every cash sale/refund against that shift automatically (derived from existing `payments`/`sale_payments` rows, not re-entered), the cashier can log manual movements (cash added to drawer, cash removed to safe/bank), and at close-out the cashier counts the physical drawer and the system shows the expected-vs-counted variance. This closes a gap our current terminal/session model doesn't address: `terminals`/`sessions` governs *who is logged in on which device*, not *how much cash they're accountable for*.

## 3. Preconditions

- The cashier is logged in and has an active terminal (`requireTerminalId()` — existing). OBSERVED.
- No shift is already open for that terminal (one open shift per terminal at a time, see R1). **RESOLVED: per terminal**, not per user — matches `sales.terminal_id` as the join key (R5).
- `sales.create`/`sales.view` permission already governs POS access; shift actions ride on the same gate — see §10 (resolved).

## 4. Inputs

- **Open shift**: opening cash float (paise), entered by the cashier at shift start.
- **Shift movement** (during the shift): type (`CASH_IN` / `CASH_OUT`), amount (paise), a free-text reason (e.g. "change fund top-up", "cash deposited to bank").
- **Close shift**: counted cash amount (paise), entered by the cashier after physically counting the drawer; optional closing note.

## 5. Business rules

- **R1 (RESOLVED):** exactly one shift may be `OPEN` per terminal at a time. **Opening a shift is optional, not mandatory** — a sale is never blocked by the absence of an open shift; shift tracking is an audit/record-keeping layer bolted alongside checkout, not a gate on `POST /v1/sales`.
- **R2 (OBSERVED, derived from existing schema, not new input):** a shift's "expected cash" at any point = opening float + Σ(`CASH_IN` movements) − Σ(`CASH_OUT` movements) + Σ(cash-method `payments` rows for sales made on this terminal during the shift's open window) − Σ(cash refunds during the same window, once returns exist). This is a computed report, not a stored running total — recomputing from source rows avoids a second place that can drift from the sales ledger (same philosophy as `inventory_balances` vs `stock_movements` reconciliation already documented in `.claude/CLAUDE.md`).
- **R3 (RESOLVED):** variance (`counted − expected`) is recorded but never blocks closing the shift — a cashier can close short or over, same philosophy as "allow negative stock" elsewhere in this app: the system records reality, it doesn't gate the counter on it.
- **R4 (RESOLVED):** the shift summary shows **all payment methods** (cash, UPI, card), not cash-only — a fuller end-of-shift reconciliation report, reusing the payment-method-mix data Dashboard/Reports already compute. The cash figure alone still drives expected-vs-counted variance (R2); UPI/Card are shown read-only alongside it.
- **R5 (RESOLVED):** only the terminal's own sales count toward its shift — a sale's `terminal_id` (existing column, `sales.terminal_id`) is the join key. No new linkage needed. This is also why shift scope is per-terminal (R1), not per-user.

## 6. Workflow

1. Cashier opens a shift at the terminal: enters opening float → row inserted, status `OPEN`, `opened_by`, `opened_at`.
2. Cashier scans/sells as normal (existing POS Checkout flow, unchanged) — sales accumulate, each tagged with the terminal that's already on an open shift; no new write path into `sales`/`payments` is needed.
3. Cashier optionally logs a `CASH_IN`/`CASH_OUT` movement any time during the shift (e.g. owner takes ₹2,000 to the bank mid-day).
4. At end of day/counter handover, cashier opens **Close shift**: system shows computed expected cash (R2); cashier enters counted cash; system records variance; status → `CLOSED`, `closed_by`, `closed_at`.
5. **RESOLVED:** a new dedicated **Shift** screen (reachable from POS Checkout) handles open/close/movement entry and history — not folded into existing Reports. A cashier sees only their own shift(s); the shop's SUPER_ADMIN additionally sees every terminal's full shift history for the shop (never across tenants — shop-scoped like every other screen, see §10).

## 7. State changes

New entity, new state machine: `OPEN → CLOSED`. No existing entity's lifecycle (sale/invoice status) changes.

## 8. Related entities

- New table `shifts`: `id, shop_id, terminal_id, opened_by (user_id), opened_at, opening_float_paise, status ('OPEN'|'CLOSED'), closed_by, closed_at, counted_cash_paise, closing_note`.
- New table `shift_movements`: `id, shift_id, type ('CASH_IN'|'CASH_OUT'), amount_paise, reason, created_by, created_at`.
- Existing `sales.terminal_id`, `payments` (method/amount) — read-only join, no schema change to either.
- Existing `terminals`, `users` — referenced, unchanged.

## 9. Events

- **Shift opened** → new `shifts` row, `audit_logs` entry (`SHIFT_OPENED`), following the existing `writeAuditLog()` single-writer pattern (`.claude/CLAUDE.md`'s audit-log gotcha).
- **Shift movement recorded** → new `shift_movements` row, `audit_logs` entry (`SHIFT_CASH_MOVEMENT`).
- **Shift closed** → `shifts` row updated, `audit_logs` entry (`SHIFT_CLOSED`) carrying expected/counted/variance in `metadata_json` for later audit, same pattern as other audit writers.

## 10. Permissions

- **RESOLVED:** reuse `sales.create` for a cashier's own shift actions (open/close/log movement on the terminal they're using) — no new permission needed for that. Add a new `shifts.view` permission (SUPER_ADMIN) for seeing every terminal's shift history across the shop. A cashier with only `sales.create` and no `shifts.view` can see their own current/past shifts but not other cashiers' or other terminals'. Admin force-close of a stuck-open shift also requires `shifts.view` (or a paired `shifts.manage` if force-close needs to be split out from read access — implementation detail, not re-raised as an open question).

## 11. Audit

Every shift open/close/movement is an `audit_logs` row (see §9) — this is the point of the feature (an auditable cash trail), so audit logging isn't optional here the way it is for some other features.

## 12. Exceptions

- **Cashier logs out or the session expires with a shift still open** — the shift stays `OPEN` until explicitly closed; nothing auto-closes it. **RESOLVED:** a SUPER_ADMIN (via `shifts.view`/force-close) can close a stuck-open shift, mirroring the existing `force-logout` recovery pattern.
- **Two cashiers share one terminal in the same day** (shift handover) — closing one shift and opening a new one on the same terminal is the expected flow; no overlap allowed (R1).
- **Refunds and voids during an open shift** — a void or a full return inside the window drops that sale out of the drawer (net zero). A partial return subtracts the cash share of `total_refund_paise` (`refund × cash paid / sale total`; a full refund of a pre-shift sale subtracts the cash tender exactly). A pure UPI/card refund subtracts nothing. A reversal timestamped after `closed_at` does not change that closed shift. `sale_returns` still has no refund-method column; the cash share is derived from the original sale's payments.

## 13. Reports

- New: Shift summary / reconciliation report (opening float, movements, expected vs counted cash, variance) — per shift and per terminal/date range.
- Existing Dashboard/GST Summary/Sales reports are unaffected — this is an additive report, not a change to existing ones.

## 14. Open questions — all resolved

Mirrored (and marked resolved) in `docs/domain/OPEN_QUESTIONS.md`.

1. **Per terminal**, not per user.
2. **Optional** — never blocks checkout.
3. **Reuse `sales.create`** for a cashier's own shift; new **`shifts.view`** for admin oversight (own-shift-only visibility for a plain cashier, all-terminals for SUPER_ADMIN); admin can force-close a stuck-open shift.
4. **All payment methods** shown on the shift summary (cash drives the drawer variance; UPI/Card shown read-only alongside).
5. **New dedicated Shift screen**, reachable from POS Checkout — not folded into Reports.
