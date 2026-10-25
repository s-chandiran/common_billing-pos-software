# Domain: Customer dues ("udhaar")

Status: **RESOLVED — all open questions answered by the customer on 2026-10-25. Ready for architecture/implementation planning; no code yet.**

Role answering: Business Analyst (Claude), per `D:\software-factory\plan.md` §6 template.

Reference: NodeDR POS (`D:\projects\nodedr-pos-master`) README documents this
exact pattern — a cash sale can finalize for less than the total when a
customer is attached; the shortfall becomes a running due, settled later via
a `CustomerDuePayment` history table. **README-level OBSERVED** (I read the
feature description, not the route/service implementation) — the rules below
are our own design for this app's schema, informed by that description, not
a line-for-line port.

## 1. Actor

- **Cashier** — at checkout, attaches a customer (existing `ensureCustomerRecord()` flow) and may accept a payment less than the total, creating or adding to that customer's due. OBSERVED existing customer-attach flow; NEW behavior is accepting a short payment.
- **Shop Super Admin / authorized staff** — records a payment against a customer's existing due from the Customers page. Mirrors NodeDR's "click the due amount to open a small form" pattern.
- **Customer** — the party who owes the shortfall; identified by phone (existing `customers.phone`, already the dedupe key in `ensureCustomerRecord()`).

## 2. Business goal

Let a pharmacy extend informal credit to known/regular customers at the till, instead of either (a) blocking the sale until full payment, or (b) having no record of what's owed. This is a common Indian retail/pharmacy pattern (medicine bought urgently, customer pays "later today" or "end of month").

## 3. Preconditions

- A customer record exists and is attached to the sale (existing `customers` table + `sales.customer_id`, already wired per `.claude/CLAUDE.md`'s Customers gotcha). A walk-in with no phone/customer cannot run a due — OBSERVED constraint carried over from NodeDR's own rule ("whenever a customer (with a phone number) is attached").
- **RESOLVED: opt-in per shop.** A new Shop Settings toggle (same style as the existing IMEI/strip-pricing feature flags) must be on before a cashier can short-pay a cash sale against a customer. Off by default — a shop that doesn't want to extend credit sees no change in behavior at all.

## 4. Inputs

- At checkout: **Amount received** (paise), which may be less than the sale total when a customer is attached. The shortfall = `total − amountReceived`.
- At due settlement (Customers page): **payment amount** (paise), capped at the customer's current due balance.

## 5. Business rules

- **R1 (RESOLVED): cash-only.** A due can only be created on a **pure cash** sale, not UPI/Card, and not the cash leg of a split cash+UPI/Card payment — matches NodeDR's own rule and keeps the shortfall calculation simple (`total − cash tendered`, no ambiguity about which tender the shortfall belongs to).
- **R2 (ASSUMED):** the shortfall is added to `customers.due_balance_paise` (new column) — a running total across every sale with an unpaid shortfall, not a per-sale record. Matches NodeDR's "running due balance."
- **R3 (ASSUMED):** a due payment is capped — cannot exceed the customer's current `due_balance_paise`. Matches NodeDR's rule exactly ("capped at their current balance").
- **R4 (ASSUMED):** every due payment is its own row in a new `customer_due_payments` table (amount, paid_at, recorded_by, optional note), not just a decrement of the running total — audit trail of who paid what and when, same reasoning NodeDR gives and consistent with this app's existing "stock moves only through one ledger function" philosophy (`.claude/CLAUDE.md`'s stock-movement gotcha) — don't let the running balance be the only source of truth.
- **R5 (RESOLVED): no credit limit.** Due is unlimited, at the cashier's discretion, matching NodeDR's own behavior — no due-limit field on the customer record. The POS still warns before checkout if the customer already has an outstanding due (R6), giving the cashier a chance to decline extending more credit case by case, which is the chosen substitute for a hard ceiling.
- **R6 (RESOLVED):** yes, the POS warns the cashier *before* checkout if the customer already has an outstanding due, and again if the current sale would increase it — matches NodeDR's behavior.

## 6. Workflow

1. Cashier attaches a customer at checkout (existing flow).
2. If the customer has an existing due, POS shows a warning banner with the current balance (R6).
3. Cashier finalizes a **cash** sale; if **Amount received** < total, the system computes the shortfall, adds it to `customers.due_balance_paise` inside the same sale-commit transaction (so stock decrement + due update + sale row all succeed or fail together — same atomicity pattern as `createSaleAtomic()`).
4. **RESOLVED:** the receipt shows amount due / running balance **only when nonzero** — a fully-paid cash sale's receipt is unchanged; a due line appears only when this sale left a shortfall or the customer already carries one.
5. Later, staff opens the Customers page, clicks the due amount for that customer, enters a payment (capped at current balance), which inserts a `customer_due_payments` row and decrements `customers.due_balance_paise` in one transaction.
6. **RESOLVED:** a Dues section is added to the existing `CustomerHistoryModal.tsx` (reusing the modal already opened from Sales rows/Dashboard Recent Sales), not a new separate screen.

## 7. State changes

No new entity *state machine* (a due is just a running balance + an append-only payment ledger, not a workflow with states). The sale itself keeps its existing `COMPLETED/CANCELLED/VOID` lifecycle unaffected — a due is a side effect of a completed cash sale, not a new sale status.

## 8. Related entities

- `customers` — add `due_balance_paise BIGINT NOT NULL DEFAULT 0 CHECK (due_balance_paise >= 0)`.
- New table `customer_due_payments`: `id, customer_id, shop_id, amount_paise, recorded_by (user_id), note, created_at`.
- `sales` / `payments` — unchanged schema; the shortfall is derived at commit time (`total_paise − Σ payments.amount_paise` for that sale when a customer is attached and payment method is cash). **RESOLVED: derived, no new column** — a sale that created/added to a due needs no explicit flag; `total_paise − amount received` is always sufficient.

## 9. Events

- **Sale committed short of total (customer attached, cash)** → `customers.due_balance_paise` incremented in the same transaction; `audit_logs` row (`CUSTOMER_DUE_INCREASED`), consistent with the existing single-writer-per-concern pattern this codebase already follows for stock (`recordStockMovement()`).
- **Due payment recorded** → `customer_due_payments` row inserted, `customers.due_balance_paise` decremented in one transaction; `audit_logs` row (`CUSTOMER_DUE_PAYMENT`).

## 10. Permissions

- Recording a due at checkout needs nothing beyond the existing `sales.create` (it's a checkout-time choice, not a separate privileged action). **RESOLVED:** settling a due from the Customers page reuses `customers.create` (the existing write permission on that page — per `.claude/CLAUDE.md`, there's no separate `customers.update` permission today) rather than minting a new, more tightly-gated permission.

## 11. Audit

Both increase and decrease of a due balance are audited (see §9) — this is money the shop is owed, so it needs the same audit rigor as a stock movement or a shop-settings change.

## 12. Exceptions

- **Customer attached but sale is UPI/Card** — no due path; amount received must equal total (existing validation, unchanged).
- **Due payment amount exceeds current balance** — rejected (R3), same shape as the existing "redeemable points capped at balance" rule NodeDR documents for its loyalty feature.
- **Customer soft-deleted while carrying a due** — **RESOLVED: deactivation is blocked while `due_balance_paise > 0`.** `customers.is_active = 0` is refused until the due is settled or written off, keeping the customer visible/collectible.

## 13. Reports

- New: a "Customers with dues" list/report (balance, last payment date) — natural extension of the existing Customers directory.
- **RESOLVED:** existing Dashboard/Sales cash-total figures gain a parallel "collected" figure alongside "billed" wherever cash totals appear, so a due-driven shortfall doesn't read as an unexplained discrepancy against today's numbers.

## 14. Open questions — all resolved

Mirrored (and marked resolved) in `docs/domain/OPEN_QUESTIONS.md`.

1. **Opt-in per shop** (new Shop Settings toggle, off by default).
2. **Cash-only** — not available on a split cash+UPI/Card payment.
3. **No credit ceiling** — unlimited at the cashier's discretion; POS warning before checkout substitutes for a hard limit.
4. Receipt shows amount due **only when nonzero**.
5. **Add a Dues section to the existing `CustomerHistoryModal.tsx`** — no new screen.
6. **Derived, no new column** — `total − Σpayments` is always sufficient.
7. **Reuse `customers.create`** — no tighter/new permission for due settlement.
8. **Blocked** — a customer with `due_balance_paise > 0` cannot be deactivated.
9. **Yes** — Dashboard/Sales reports show "collected" alongside "billed" wherever cash totals appear.
